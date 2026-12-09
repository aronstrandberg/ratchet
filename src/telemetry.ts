import { waitUntil } from "cloudflare:workers"
import { Effect, Layer, Match, Option } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"
import type { Tracing } from "./config.ts"

/**
 * The exporter's own HTTP client: it sends a request to the collector without waiting for its answer, and
 * answers at once that it was accepted.
 *
 * workerd ties every pending promise to the request or alarm that made it, and drops it when that ends. An
 * exporter that awaited its own requests would keep waiting on one that will never answer, and after a few the
 * exporter stops for good. `waitUntil` keeps the request going after its caller is done.
 *
 * Only the exporter gets this client. Every other connection keeps its own and reads its answers.
 */
const detached = HttpClient.make((request, url) =>
  Effect.sync(() => {
    // The OTLP serialization encodes every batch as bytes.
    const body = Match.value(request.body).pipe(
      Match.tag("Uint8Array", (bytes) => bytes.body),
      Match.orElse(() => null),
    )

    waitUntil(
      fetch(url, { method: request.method, headers: request.headers, body }).then(
        (response) => response.body?.cancel(),
        () => undefined,
      ),
    )

    return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }))
  }),
)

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
        Layer.provide(Layer.succeed(HttpClient.HttpClient, detached)),
      ),
  })
