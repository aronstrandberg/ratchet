import { McpServer } from "effect/ai"
import orchestrateTasks from "./skills/orchestrate-tasks/SKILL.md?raw"

/** The skills the server serves over the MCP Skills extension: each file is a resource, listed with its digest. */
export const skills = McpServer.skill({
  uri: "skill://ratchet/orchestrate-tasks/SKILL.md",
  files: { "SKILL.md": orchestrateTasks },
})
