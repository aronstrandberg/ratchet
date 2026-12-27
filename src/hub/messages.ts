import { Clock, Context, Duration, Effect, Layer, Schema } from "effect"
import { SessionId, TaskId } from "../protocol/ids.ts"
import { UnknownTask } from "./briefs.ts"
import * as Cells from "./cells.ts"
import * as Index from "./index-store.ts"
import { isUnborn } from "./task.ts"
import * as Tasks from "./tasks.ts"
import * as TreeTurns from "./tree-turns.ts"
import * as Wakes from "./wakes.ts"

/** The longest message between tasks, in characters. */
export const messageLength = 1_000

/** How long after the user prompted a worker a message from its orchestrator says so. */
export const userHold: Duration.Input = "1 hour"

/** Messages go only between a task and the task right above it, right below it, or beside it under the same parent. */
export class NotRelated extends Schema.TaggedError<NotRelated>()("NotRelated", { from: TaskId, to: TaskId }) {
  override get message(): string {
    return `${this.to} is not the task above ${this.from}, a task right below it, or a task beside it under the same parent`
  }
}

export const Sent = Schema.Struct({
  task: TaskId,
  /** How many of the task's sessions the message reached now. */
  reached: Schema.Number,
  /** Whether it started a turn there. A message past the guard on turns between tasks waits for the next one. */
  turn: Schema.Boolean,
  /** When the user last prompted the worker, if within the last hour: they may be steering it too. Null otherwise. */
  userPromptedAt: Schema.NullOr(Schema.Number),
})

export type Sent = typeof Sent.Type

type Failure = Cells.CellUnavailable | Index.IndexError

/** Short messages between an orchestrator and its workers, and between workers of one orchestrator. */
export interface Interface {
  readonly send: (
    session: SessionId,
    to: TaskId,
    text: string,
  ) => Effect.Effect<Sent, Tasks.NoTask | UnknownTask | NotRelated | Failure>
}

export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Messages") {}

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const tasks = yield* Tasks.Service
  const wakes = yield* Wakes.Service
  const guard = yield* TreeTurns.Service

  const send = Effect.fn("Messages.send")(function* (session: SessionId, to: TaskId, text: string) {
    const from = yield* tasks.taskOf(session)
    const sender = yield* cells.task(from)
    const target = yield* cells.task(to)

    if (isUnborn(target)) return yield* new UnknownTask({ task: to })

    if (isUnborn(sender)) return yield* new Tasks.NoTask({ session })
    const down = target.parent === from
    const up = sender.parent === to
    const beside = to !== from && sender.parent !== null && target.parent === sender.parent

    if (!down && !up && !beside) return yield* new NotRelated({ from, to })
    const at = yield* Clock.currentTimeMillis

    const prompted = down ? yield* guard.lastPrompt(target.sessions) : null

    const userPromptedAt =
      prompted !== null && prompted > at - Duration.toMillis(Duration.fromInputUnsafe(userHold)) ? prompted : null

    const turn = yield* guard.claim(to, at)

    const role = down ? "your orchestrator" : up ? "your worker" : "a task beside yours, under the same orchestrator"

    const body = [
      `Ratchet: a message from ${role}, task "${sender.title}" (${from}, session ${session}):`,
      "",
      text.trim(),
      "",
      `Answer with task_message to ${from}${down ? ", or tell where you stand with task_report" : ""}.`,
      ...(userPromptedAt === null
        ? []
        : ["The user prompted you within the last hour too. Where their instructions and this message disagree, follow theirs and tell your orchestrator."]),
      ...(turn ? [] : ["(Held to the next turn: tasks have woken each other often lately.)"]),
    ].join("\n")

    let reached = 0

    for (const reader of target.sessions) {
      reached += yield* wakes.send(to, { id: `message:${from}:${at}:${reader}`, session: reader, text: body, resume: turn, at })
    }

    return { task: to, reached, turn, userPromptedAt }
  })

  return Service.of({ send })
})

/** The messages, still in need of the cells, the tasks, the wake-ups and the guard. */
export const layerWithoutDependencies = Layer.effect(Service, make)
