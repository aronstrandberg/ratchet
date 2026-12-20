import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import type { Settings } from "./src/config.ts"

/** A setting as a plain variable. An empty one counts as unset. */
const setting = (name: keyof Settings) => Config.String(name).pipe(Config.withDefault(""))

/** A setting that holds a secret, bound as secret text. */
const secret = (name: keyof Settings) => Config.Redacted(name).pipe(Config.withDefault(Redacted.make("")))

const settings = {
  OPENCODE_URL: setting("OPENCODE_URL"),
  OPENCODE_PASSWORD: secret("OPENCODE_PASSWORD"),
  WAKE_SCREEN_MODEL: setting("WAKE_SCREEN_MODEL"),
  CODE_REVIEW_CHECKS: setting("CODE_REVIEW_CHECKS"),
  APPROVAL_CHECKS: setting("APPROVAL_CHECKS"),
  REVIEW_COMMENTS: setting("REVIEW_COMMENTS"),
  GITHUB_TOKEN: secret("GITHUB_TOKEN"),
  LINEAR_MCP_URL: setting("LINEAR_MCP_URL"),
  INCIDENT_IO_MCP_URL: setting("INCIDENT_IO_MCP_URL"),
  BUILDKITE_MCP_URL: setting("BUILDKITE_MCP_URL"),
  BUILDKITE_ORGANIZATION: setting("BUILDKITE_ORGANIZATION"),
  SPACELIFT_URL: setting("SPACELIFT_URL"),
  WEBHOOK_PROXY_URL: setting("WEBHOOK_PROXY_URL"),
  WEBHOOK_PROXY_REPOS: setting("WEBHOOK_PROXY_REPOS"),
  WAKE_SESSIONS: setting("WAKE_SESSIONS"),
  // The local collector of the VM. An empty value turns tracing off.
  OTLP_URL: Config.String("OTLP_URL").pipe(Config.withDefault("http://127.0.0.1:14318")),
} satisfies Record<keyof Settings, Config.Config<string | Redacted.Redacted<string>>>

export default Alchemy.Stack(
  "Ratchet",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const port = yield* Config.Port("RATCHET_PORT").pipe(Config.withDefault(9876))

    const ratchet = yield* Cloudflare.Worker("Ratchet", {
      name: "ratchet",
      main: "./src/index.ts",
      compatibility: { date: "2026-08-30" },
      env: {
        ...settings,
        CLUSTER_ENTITY: Cloudflare.DurableObject("ClusterEntity"),
        CLUSTER_WORKFLOW: Cloudflare.DurableObject("ClusterWorkflow"),
        CLUSTER_QUEUE: Cloudflare.DurableObject("ClusterDurableQueue"),
        CLUSTER_SINGLETON: Cloudflare.DurableObject("ClusterSingleton"),
        OPENCODE_STREAM: Cloudflare.DurableObject("OpenCodeStream"),
        GITHUB_POLLER: Cloudflare.DurableObject("GitHubPoller"),
        SIGN_IN: Cloudflare.DurableObject("SignIn"),
        WEBHOOK_STREAM: Cloudflare.DurableObject("WebhookStream"),
        MCP_HOST: Cloudflare.DurableObject("McpHost"),
        HUB: Cloudflare.WorkerEntrypoint("Hub"),
        GATEWAY: Cloudflare.WorkerEntrypoint("Gateway"),
        INDEX: Cloudflare.D1.Database("Index"),
      },
      dev: { port },
    })

    return { url: ratchet.url }
  }),
)
