import { DurableObject } from "cloudflare:workers"
import type { Env } from "../env.ts"
import * as Mcp from "./mcp.ts"

/**
 * Holds the MCP server that every session's client talks to.
 *
 * The server outlives each request, and requests wait on what earlier ones started. A Worker cancels such a wait as
 * hung once the request that started the work has ended; a Durable Object's requests may share it.
 */
export class McpHost extends DurableObject<Env> {
  private readonly serve = Mcp.handler(this.env)

  override fetch(request: Request): Promise<Response> {
    return this.serve(request)
  }
}
