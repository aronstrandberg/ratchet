import { expect, test } from "bun:test"
import { Effect } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { skills } from "./skills.ts"

test("the orchestration skill registers, so its frontmatter and name pass the Skills extension's rules", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* McpTest.makeClient(skills, { protocols: [McpProtocol.v2026_07_28] })
        const read = yield* client.readResource({ uri: "skill://ratchet/orchestrate-tasks/SKILL.md" })

        expect(JSON.stringify(read.contents)).toContain("name: orchestrate-tasks")
      }),
    ),
  ))
