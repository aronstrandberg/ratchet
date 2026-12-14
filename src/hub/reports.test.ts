import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionId } from "../protocol/ids.ts"
import { SessionFact, SessionOrigin } from "../protocol/session.ts"
import * as Reports from "./reports.ts"
import * as Tasks from "./tasks.ts"
import * as TestHub from "./test-hub.ts"
import * as Wakes from "./wakes.ts"

const run = <A, E>(program: Effect.Effect<A, E, TestHub.Services>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHub.layer())))

const orchestrator = SessionId.make("ses_orch")
const worker = SessionId.make("ses_work")

const opened = (session: SessionId, title: string, origin: SessionOrigin = SessionOrigin.cases.Root.make({})) =>
  SessionFact.cases.Opened.make({ session, title, origin, running: false, subagents: [], questions: [] })

test("a worker's progress wakes nobody, a block is a note, and its end wakes the orchestrator with the result", () =>
  run(
    Effect.gen(function* () {
      const tasks = yield* Tasks.Service
      const reports = yield* Reports.Service
      const outside = yield* TestHub.Control

      yield* tasks.observe([
        opened(orchestrator, "Split pkg/api"),
        opened(worker, "Billing routes", SessionOrigin.cases.Fork.make({ of: orchestrator })),
      ])

      yield* reports.report(worker, "working", "Moving the invoice routes.", null)
      yield* reports.report(worker, "blocked", "Waiting for #204397 to merge.", null)
      yield* reports.report(worker, "done", "All billing routes moved.", "PRs #1 and #2 merged.\nNothing left.")
      yield* Effect.flatMap(Wakes.Service, (wakes) => wakes.deliverPending)

      const woken = yield* outside.wakes

      expect(woken.map((wake) => [wake.session, wake.resume])).toEqual([
        [orchestrator, false],
        [orchestrator, true],
      ])
      expect(woken[0]?.text).toContain("- It is blocked: Waiting for #204397 to merge.")
      expect(woken[1]?.text).toContain("- It is done: All billing routes moved.")
      expect(woken[1]?.text).toContain("- Result: PRs #1 and #2 merged. / Nothing left.")
    }),
  ))

test("a task with no task above it keeps its report and tells nobody", () =>
  run(
    Effect.gen(function* () {
      const tasks = yield* Tasks.Service
      const reports = yield* Reports.Service

      yield* tasks.observe([opened(orchestrator, "Split pkg/api")])

      expect(yield* reports.report(orchestrator, "done", "Finished.", null)).toMatchObject({ heard: false, report: { state: "done" } })
    }),
  ))
