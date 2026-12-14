import { expect, test } from "bun:test"
import { Effect, Option } from "effect"
import { SessionId } from "../protocol/ids.ts"
import { SessionFact, SessionOrigin } from "../protocol/session.ts"
import * as Briefs from "./briefs.ts"
import * as Delegation from "./delegation.ts"
import * as Reports from "./reports.ts"
import * as Tasks from "./tasks.ts"
import * as TestHub from "./test-hub.ts"

const run = <A, E>(program: Effect.Effect<A, E, TestHub.Services>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHub.layer())))

const orchestrator = SessionId.make("ses_orch")

test("a delegated worker gets a task below the orchestrator's, its brief, a fresh session and a short first prompt", () =>
  run(
    Effect.gen(function* () {
      const tasks = yield* Tasks.Service
      const delegation = yield* Delegation.Service
      const outside = yield* TestHub.Control

      yield* tasks.observe([
        SessionFact.cases.Opened.make({
          session: orchestrator,
          title: "Split pkg/api",
          origin: SessionOrigin.cases.Root.make({}),
          running: false,
          subagents: [],
          questions: [],
        }),
      ])
      const root = yield* tasks.taskOf(orchestrator)

      const made = yield* delegation.delegate(orchestrator, "Billing routes", "Move the billing routes.", [
        { target: "https://lovreport.lovable.app/r/x", why: "the plan" },
      ])

      expect(made.session).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
      expect(yield* tasks.taskOf(made.session)).toBe(made.task)
      const [started] = yield* outside.started
      expect(started).toMatchObject({ from: orchestrator, id: made.session, title: "Billing routes" })
      expect(started?.prompt).toContain("task_brief")
      expect(started?.prompt.length).toBeLessThan(1_000)

      // OpenCode's first word of the session finds it bound, and makes no task of its own.
      yield* tasks.observe([
        SessionFact.cases.Opened.make({
          session: made.session,
          title: "Billing routes",
          origin: SessionOrigin.cases.Root.make({}),
          running: true,
          subagents: [],
          questions: [],
        }),
      ])
      expect(yield* tasks.taskOf(made.session)).toBe(made.task)

      const chain = yield* Effect.flatMap(Briefs.Service, (briefs) => briefs.read(made.session, Option.none()))
      expect(chain.briefs.map((view) => view.task)).toEqual([root, made.task])

      yield* Effect.flatMap(Reports.Service, (reports) => reports.report(made.session, "working", "Started.", null))
      const listed = yield* delegation.workers(orchestrator, Option.none())
      expect(listed.workers).toMatchObject([{ task: made.task, title: "Billing routes", report: { state: "working" }, brief: 1 }])
    }),
  ))
