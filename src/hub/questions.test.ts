import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionId } from "../protocol/ids.ts"
import { QuestionReply, SessionFact, SessionOrigin } from "../protocol/session.ts"
import * as Delegation from "./delegation.ts"
import * as Index from "./index-store.ts"
import * as Questions from "./questions.ts"
import * as Reports from "./reports.ts"
import * as Tasks from "./tasks.ts"
import * as TestHub from "./test-hub.ts"

const run = <A, E>(program: Effect.Effect<A, E, TestHub.Services>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHub.layer())))

const orchestrator = SessionId.make("ses_orch")

const question = { id: "per_1", kind: "permission" as const, title: "Run kubectl apply" }

/** An orchestrator with one delegated worker that waits on a permission request. */
const setUp = Effect.gen(function* () {
  const tasks = yield* Tasks.Service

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

  const worker = yield* Effect.flatMap(Delegation.Service, (delegation) =>
    delegation.delegate(orchestrator, "Billing routes", "Move the billing routes.", []),
  )

  yield* tasks.observe([SessionFact.cases.Asked.make({ of: worker.session, question })])

  return { tasks, worker, outside: yield* TestHub.Control, questions: yield* Questions.Service }
})

test("a worker's question goes to its orchestrator once, stays off the user's board, and the orchestrator answers it", () =>
  run(
    Effect.gen(function* () {
      const { tasks, worker, outside, questions } = yield* setUp
      const reports = yield* Reports.Service

      expect((yield* tasks.current(worker.session)).state).not.toBe("NeedsMe")
      expect((yield* Effect.flatMap(Index.Service, (index) => index.inbox)).questions).toEqual([])

      expect(yield* reports.relayQuestions(worker.task)).toBe(1)
      expect(yield* reports.relayQuestions(worker.task)).toBe(0)
      const told = (yield* outside.wakes).filter((wake) => wake.session === orchestrator)
      expect(told).toHaveLength(1)
      expect(told[0]?.text).toContain("question_answer")

      expect(yield* questions.view(orchestrator, worker.task, "per_1")).toContain("kubectl")
      const reply = QuestionReply.cases.Permission.make({ decision: "once", message: null })
      yield* questions.answer(orchestrator, worker.task, "per_1", reply)
      expect(yield* outside.replies).toEqual([{ session: worker.session, question: "per_1", reply }])

      const refused = yield* Effect.flip(questions.answer(worker.session, worker.task, "per_1", reply))
      expect(refused._tag).toBe("NotYourWorker")
    }),
  ))

test("an orchestrator hands a worker's question to the user, who then sees it", () =>
  run(
    Effect.gen(function* () {
      const { tasks, worker, questions } = yield* setUp

      yield* questions.escalate(orchestrator, worker.task, "per_1")

      expect((yield* tasks.current(worker.session)).state).toBe("NeedsMe")
      const inbox = yield* Effect.flatMap(Index.Service, (index) => index.inbox)
      expect(inbox.questions.map((held) => held.id)).toEqual(["per_1"])
      const again = yield* Effect.flip(questions.escalate(orchestrator, worker.task, "per_1"))
      expect(again._tag).toBe("UnknownQuestion")
    }),
  ))
