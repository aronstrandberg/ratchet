import { expect, test } from "bun:test"
import { Effect, Option } from "effect"
import { SessionId } from "../protocol/ids.ts"
import { SessionFact, SessionOrigin } from "../protocol/session.ts"
import * as Briefs from "./briefs.ts"
import * as Tasks from "./tasks.ts"
import * as TestHub from "./test-hub.ts"

const run = <A, E>(program: Effect.Effect<A, E, TestHub.Services>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHub.layer())))

const orchestrator = SessionId.make("ses_orch")
const worker = SessionId.make("ses_work")
const stranger = SessionId.make("ses_other")

const opened = (session: SessionId, title: string, origin: SessionOrigin = SessionOrigin.cases.Root.make({})) =>
  SessionFact.cases.Opened.make({ session, title, origin, running: false, subagents: [], questions: [] })

test("a worker reads the briefs from the root task down to its own, and hears without a turn when its brief changes", () =>
  run(
    Effect.gen(function* () {
      const tasks = yield* Tasks.Service
      const briefs = yield* Briefs.Service
      const outside = yield* TestHub.Control

      yield* tasks.observe([opened(orchestrator, "Split pkg/api"), opened(worker, "Billing routes", SessionOrigin.cases.Fork.make({ of: orchestrator }))])
      const root = yield* tasks.taskOf(orchestrator)
      const child = yield* tasks.taskOf(worker)

      yield* briefs.set(orchestrator, Option.none(), "Route lists live next to their handlers.", [{ target: "DX-2073", why: "the ticket" }])
      const written = yield* briefs.set(orchestrator, Option.some(child), "Move the billing routes.", [])

      expect(written.brief?.version).toBe(1)
      expect((yield* outside.wakes).map((wake) => [wake.session, wake.resume])).toEqual([[worker, false]])

      const chain = yield* briefs.read(worker, Option.none())

      expect(chain.briefs.map((view) => [view.task, view.brief?.text])).toEqual([
        [root, "Route lists live next to their handlers."],
        [child, "Move the billing routes."],
      ])
    }),
  ))

test("a session cannot write the brief of a task that is neither its own nor a child of one", () =>
  run(
    Effect.gen(function* () {
      const tasks = yield* Tasks.Service
      const briefs = yield* Briefs.Service

      yield* tasks.observe([opened(orchestrator, "Split pkg/api"), opened(stranger, "Something else")])
      const root = yield* tasks.taskOf(orchestrator)
      const refused = yield* Effect.flip(briefs.set(stranger, Option.some(root), "Mine now.", []))

      expect(refused._tag).toBe("NotYourTask")
    }),
  ))
