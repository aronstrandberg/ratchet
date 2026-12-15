import { Context, Effect, Layer, Schema } from "effect"
import { type SessionId, TaskId } from "../protocol/ids.ts"
import type { QuestionReply } from "../protocol/session.ts"
import { UnknownTask } from "./briefs.ts"
import * as Cells from "./cells.ts"
import type * as Index from "./index-store.ts"
import * as SessionControl from "./session-control.ts"
import { type OpenQuestion, TaskEvent, isUnborn } from "./task.ts"
import * as Tasks from "./tasks.ts"

/** The task is not right below one this session works on. */
export class NotYourWorker extends Schema.TaggedError<NotYourWorker>()("NotYourWorker", { task: TaskId }) {
  override get message(): string {
    return `${this.task} is not a worker of a task this session works on`
  }
}

/** The worker waits on no such question, or it is the user's to answer. */
export class UnknownQuestion extends Schema.TaggedError<UnknownQuestion>()("UnknownQuestion", {
  task: TaskId,
  question: Schema.String,
}) {
  override get message(): string {
    return `${this.task}'s sessions wait on no question ${this.question} for you: it was answered, or handed to the user`
  }
}

type Failure = Cells.CellUnavailable | Index.IndexError

/** The questions a worker's sessions wait on, as its orchestrator answers them. */
export interface Interface {
  /** The question as OpenCode holds it, in JSON: a form's fields or a permission's request. */
  readonly view: (
    session: SessionId,
    task: TaskId,
    question: string,
  ) => Effect.Effect<string, Tasks.NoTask | UnknownTask | NotYourWorker | UnknownQuestion | SessionControl.SessionControlFailed | Failure>
  readonly answer: (
    session: SessionId,
    task: TaskId,
    question: string,
    reply: QuestionReply,
  ) => Effect.Effect<void, Tasks.NoTask | UnknownTask | NotYourWorker | UnknownQuestion | SessionControl.SessionControlFailed | Failure>
  /** Leaves the question to the user: the worker's task then shows that it needs them. */
  readonly escalate: (
    session: SessionId,
    task: TaskId,
    question: string,
  ) => Effect.Effect<void, Tasks.NoTask | UnknownTask | NotYourWorker | UnknownQuestion | Failure>
}

export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Questions") {}

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const tasks = yield* Tasks.Service
  const control = yield* SessionControl.Service

  /** The question of a worker of the session's tasks that its orchestrator answers. */
  const find = Effect.fnUntraced(function* (session: SessionId, task: TaskId, id: string) {
    const worked = yield* tasks.tasksOf(session)
    const state = yield* cells.task(task)

    if (isUnborn(state)) return yield* new UnknownTask({ task })

    if (state.parent === null || !worked.includes(state.parent)) return yield* new NotYourWorker({ task })
    const question: OpenQuestion | undefined = state.questions.find((held) => held.id === id && held.forParent)

    return question ?? (yield* new UnknownQuestion({ task, question: id }))
  })

  const view = Effect.fn("Questions.view")(function* (session: SessionId, task: TaskId, id: string) {
    const question = yield* find(session, task, id)

    return yield* control.viewQuestion(question.session, question)
  })

  const answer = Effect.fn("Questions.answer")(function* (
    session: SessionId,
    task: TaskId,
    id: string,
    reply: QuestionReply,
  ) {
    const question = yield* find(session, task, id)

    yield* control.answerQuestion(question.session, question, reply)
  })

  const escalate = Effect.fn("Questions.escalate")(function* (session: SessionId, task: TaskId, id: string) {
    yield* find(session, task, id)
    yield* cells.sendTask(task, TaskEvent.QuestionEscalated({ id }))
  })

  return Service.of({ view, answer, escalate })
})

/** The questions, still in need of the cells, the tasks and control over sessions. */
export const layerWithoutDependencies = Layer.effect(Service, make)
