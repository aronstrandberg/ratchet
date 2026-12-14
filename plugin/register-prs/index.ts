// Registers each pull request an agent opens with a shell command (`gh pr create`, a POST to the pulls API, a stack
// tool's submit) with Ratchet, as the session that ran the command, so Ratchet follows it without the agent calling
// pr_register. Registering twice keeps the status the session reported, so an agent that registers too changes nothing.

import { Option, Schema } from "effect"
import { type CreatedPullRequest, createdPullRequests } from "./core.ts"

const ratchet = process.env.RATCHET_URL ?? "http://127.0.0.1:9876"

/** How often a registration is tried while Ratchet does not know the session yet, and how long it waits between. */
const attempts = 4
const pause = 10_000

/** A finished shell call, as the after hook gives it. Any other call does not decode. */
const ShellCall = Schema.Struct({
  tool: Schema.Literal("shell"),
  sessionID: Schema.String,
  status: Schema.Literal("completed"),
  input: Schema.Struct({ command: Schema.String }),
  result: Schema.Struct({ output: Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), output: Schema.String }) }),
})

const decodeShellCall = Schema.decodeUnknownOption(ShellCall)

/** What OpenCode's after hook passes for every tool call; the shell calls are decoded from it. */
interface ToolCallEvent {
  readonly tool: string
}

/** Calls pr_register as the session, the way OpenCode calls Ratchet's tools. Answers the problem, or null. */
const register = async (sessionID: string, pr: CreatedPullRequest): Promise<string | null> => {
  const response = await fetch(`${ratchet}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "pr_register",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "pr_register",
        arguments: pr,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "register-prs", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
          "ai.opencode/sessionID": sessionID,
        },
      },
    }),
    signal: AbortSignal.timeout(60_000),
  })

  const text = await response.text()

  if (!response.ok) return `Ratchet answered ${response.status}`

  return /"isError":\s*true/.test(text) ? text.slice(0, 300) : null
}

const follow = async (sessionID: string, pr: CreatedPullRequest) => {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const problem = await register(sessionID, pr).catch((error: Error) => error.message)

    if (problem === null) return

    // A session Ratchet has not seen yet is learned within seconds; anything else will not change by waiting.
    if (!problem.includes("no task for session") || attempt === attempts) {
      console.warn(`register-prs: ${pr.owner}/${pr.repo}#${pr.number} for ${sessionID}: ${problem}`)

      return
    }

    await new Promise((resolve) => setTimeout(resolve, pause))
  }
}

export default {
  id: "ratchet-register-prs",
  async setup(ctx: { tool: { hook(name: "execute.after", callback: (event: ToolCallEvent) => void): Promise<void> } }) {
    await ctx.tool.hook("execute.after", (event) => {
      const call = decodeShellCall(event)

      if (Option.isNone(call)) return

      const { sessionID, input, result } = call.value

      // Off the tool call's path: the result never waits on Ratchet.
      for (const pr of createdPullRequests(input.command, result.output.exitCode, result.output.output)) void follow(sessionID, pr)
    })
  },
}
