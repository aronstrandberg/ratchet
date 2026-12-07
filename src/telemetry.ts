import { Layer, Option } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"
import type { Tracing } from "./config.ts"

/**
 * Exports spans over OTLP/HTTP to the collector, under `serviceName`. Without a collector nothing is exported.
 *
 * Each span is exported when it ends, from the request or object that ended it. A batch would wake the
 * exporter's waiting fiber from whichever request pushed into it, and workerd refuses to resume one request's
 * work from another.
 */
export const layer = (tracing: Tracing, serviceName: string): Layer.Layer<never> =>
  Option.match(tracing, {
    onNone: () => Layer.empty,
    onSome: ({ url }) =>
      OtlpTracer.layer({ url: `${url}/v1/traces`, resource: { serviceName }, maxBatchSize: 1 }).pipe(
        Layer.provide(OtlpSerialization.layerJson),
        Layer.provide(FetchHttpClient.layer),
      ),
  })
