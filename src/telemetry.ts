import { waitUntil } from "cloudflare:workers"
import { Layer, Option } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"
import type { Tracing } from "./config.ts"

/**
 * Sends a request to the collector without waiting for its answer, and answers at once that it was accepted.
 *
 * workerd ties every pending promise to the request or alarm that made it, and drops it when that ends. An
 * exporter that awaited its own requests would keep waiting on one that will never answer, and after a few the
 * exporter stops for good. `waitUntil` keeps the request going after its caller is done.
 */
const detachedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  waitUntil(
    fetch(input, init).then(
      (response) => response.body?.cancel(),
      () => undefined,
    ),
  )

  return Promise.resolve(new Response(null, { status: 202 }))
}

/**
 * Exports spans over OTLP/HTTP to the collector, under `serviceName`. Without a collector nothing is exported.
 *
 * Each span is exported when it ends, from the request or object that ended it. A batch would wake the
 * exporter's waiting fiber from whichever request pushed into it, and workerd refuses to resume one request's
 * work from another. A span the collector refuses is lost.
 */
export const layer = (tracing: Tracing, serviceName: string): Layer.Layer<never> =>
  Option.match(tracing, {
    onNone: () => Layer.empty,
    onSome: ({ url }) =>
      OtlpTracer.layer({ url: `${url}/v1/traces`, resource: { serviceName }, maxBatchSize: 1 }).pipe(
        Layer.provide(OtlpSerialization.layerJson),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, Object.assign(detachedFetch, { preconnect: fetch.preconnect }))),
      ),
  })
