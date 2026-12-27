import { expect, test } from "bun:test"
import { Clock, Effect, Option } from "effect"
import { SessionId, TaskId } from "../protocol/ids.ts"
import { SessionFact, SessionOrigin } from "../protocol/session.ts"
import * as Delegation from "./delegation.ts"
import * as Messages from "./messages.ts"
import * as Tasks from "./tasks.ts"
import * as TestHub from "./test-hub.ts"
import * as TreeTurns from "./tree-turns.ts"

const run = <A, E>(program: Effect.Effect<A, E, TestHub.Services>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHub.layer())))

const orchestrator = SessionId.make("ses_orch")

/** An orchestrator's task with one delegated worker. */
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

  return {
    parent: yield* tasks.taskOf(orchestrator),
    worker,
    messages: yield* Messages.Service,
    outside: yield* TestHub.Control,
  }
})

test("an orchestrator and its worker message each other, and no one else", () =>
  run(
    Effect.gen(function* () {
      const { parent, worker, messages, outside } = yield* setUp

      const down = yield* messages.send(orchestrator, worker.task, "Do the invoices first.")

      expect(down).toEqual({ task: worker.task, reached: 1, turn: true, userPromptedAt: null })
      const toWorker = (yield* outside.wakes).at(-1)
      expect(toWorker?.session).toBe(worker.session)
      expect(toWorker?.resume).toBe(true)
      expect(toWorker?.text).toContain("Do the invoices first.")
      expect(toWorker?.text).toContain("your orchestrator")

      yield* messages.send(worker.session, parent, "Invoices need a schema change; fine?")
      expect((yield* outside.wakes).at(-1)?.session).toBe(orchestrator)

      const stranger = yield* Effect.flip(messages.send(worker.session, TaskId.make("tsk_elsewhere"), "hello"))
      expect(stranger._tag).toBe("UnknownTask")
    }),
  ))

test("a message to a worker the user prompted within the hour still goes, and both sides hear they are steering it too", () =>
  run(
    Effect.gen(function* () {
      const { worker, messages, outside } = yield* setUp
      const now = yield* Clock.currentTimeMillis

      yield* outside.prompted(worker.session, now - 10 * 60_000)
      const recent = yield* messages.send(orchestrator, worker.task, "Do the invoices first.")
      expect(recent).toMatchObject({ turn: true, userPromptedAt: now - 10 * 60_000 })
      expect((yield* outside.wakes).at(-1)?.text).toContain("follow theirs")

      yield* outside.prompted(worker.session, now - 2 * 60 * 60_000)
      const later = yield* messages.send(orchestrator, worker.task, "Do the invoices first.")
      expect(later.userPromptedAt).toBeNull()
      expect((yield* outside.wakes).at(-1)?.text).not.toContain("follow theirs")
    }),
  ))

test("messages past the guard on turns between tasks arrive without starting a turn", () =>
  run(
    Effect.gen(function* () {
      const { worker, messages, outside } = yield* setUp
      const turns: Array<boolean> = []

      for (let sent = 0; sent <= TreeTurns.recentLimit; sent++) {
        turns.push((yield* messages.send(orchestrator, worker.task, `Step ${sent}.`)).turn)
      }

      expect(turns).toEqual([...Array.from({ length: TreeTurns.recentLimit }, () => true), false])
      const last = (yield* outside.wakes).at(-1)
      expect(last?.resume).toBe(false)
      expect(last?.text).toContain("Held to the next turn")
    }),
  ))

test("two workers of one orchestrator message each other, and see each other in their orchestrator's workers", () =>
  run(
    Effect.gen(function* () {
      const { parent, worker, messages, outside } = yield* setUp
      const delegation = yield* Delegation.Service
      const other = yield* delegation.delegate(orchestrator, "Invoice routes", "Move the invoice routes.", [])

      const sent = yield* messages.send(worker.session, other.task, "I moved the shared middleware; rebase onto it.")

      expect(sent).toMatchObject({ task: other.task, reached: 1, turn: true })
      const toOther = (yield* outside.wakes).at(-1)
      expect(toOther?.session).toBe(other.session)
      expect(toOther?.text).toContain("a task beside yours")

      const beside = yield* delegation.workers(worker.session, Option.some(parent))
      expect(beside.workers.map((found) => found.task)).toEqual(expect.arrayContaining([worker.task, other.task]))
    }),
  ))

test("a session that moved to a side task messages its worker as the task above it after switching back to it", () =>
  run(
    Effect.gen(function* () {
      const { parent, worker, messages, outside } = yield* setUp
      const tasks = yield* Tasks.Service
      const side = yield* tasks.start(orchestrator, "Faster profile reads", "child")

      yield* messages.send(orchestrator, worker.task, "From the side task.")
      expect((yield* outside.wakes).at(-1)?.text).toContain("a task beside yours")

      const back = yield* tasks.switchTo(orchestrator, parent)
      expect({ task: back.task.id, left: back.left }).toEqual({ task: parent, left: side.task.id })
      expect(yield* tasks.taskOf(orchestrator)).toBe(parent)

      yield* messages.send(orchestrator, worker.task, "Do the invoices first.")
      const toWorker = (yield* outside.wakes).at(-1)
      expect(toWorker?.text).toContain("your orchestrator")
      expect(toWorker?.text).toContain(`task_message to ${parent}`)

      const elsewhere = yield* Effect.flip(tasks.switchTo(orchestrator, worker.task))
      expect(elsewhere._tag).toBe("NotATaskOfSession")
    }),
  ))
