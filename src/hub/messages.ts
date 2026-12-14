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

/** How long after the user prompted a worker messages from its orchestrator are refused. */
export const userHold: Duration.Input = "1 hour"

/** Messages go only between a task and the task right above or below it. */
export class NotRelated extends Schema.TaggedError<NotRelated>()("NotRelated", { from: TaskId, to: TaskId }) {
  override get message(): string {
    return `${this.to} is neither the task above ${this.from} nor a task right below it`
  }
}

/** The user prompted the worker lately, so its orchestrator does not steer it. */
export class HeldForUser extends Schema.TaggedError<HeldForUser>()("HeldForUser", {
  task: TaskId,
  session: SessionId,
  at: Schema.Number,
}) {
  override get message(): string {
    return `Aron prompted ${this.session} of ${this.task} at ${new Date(this.at).toISOString()}, within the last hour, so messages to it are held: he is steering it himself`
  }
}

export const Sent = Schema.Struct({
  task: TaskId,
  /** How many of the task's sessions the message reached now. */
  reached: Schema.Number,
  /** Whether it started a turn there. A message past the guard on turns between tasks waits for the next one. */
  turn: Schema.Boolean,
})

export type Sent = typeof Sent.Type

type Failure = Cells.CellUnavailable | Index.IndexError

/** Short messages between an orchestrator and its workers. */
export interface Interface {
  readonly send: (
    session: SessionId,
    to: TaskId,
    text: string,
  ) => Effect.Effect<Sent, Tasks.NoTask | UnknownTask | NotRelated | HeldForUser | Failure>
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

    if (!down && sender.parent !== to) return yield* new NotRelated({ from, to })
    const at = yield* Clock.currentTimeMillis

    if (down) {
      for (const worker of target.sessions) {
        const prompted = yield* guard.lastPrompt([worker])

        if (prompted !== null && prompted > at - Duration.toMillis(Duration.fromInputUnsafe(userHold))) {
          return yield* new HeldForUser({ task: to, session: worker, at: prompted })
        }
      }
    }

    const turn = yield* guard.claim(to, at)

    const role = down ? "your orchestrator" : "your worker"

    const body = [
      `Ratchet: a message from ${role}, task "${sender.title}" (${from}, session ${session}):`,
      "",
      text.trim(),
      "",
      `Answer with task_message to ${from}${down ? ", or tell where you stand with task_report" : ""}.`,
      ...(turn ? [] : ["(Held to the next turn: tasks have woken each other often lately.)"]),
    ].join("\n")

    let reached = 0

    for (const reader of target.sessions) {
      reached += yield* wakes.send(to, { id: `message:${from}:${at}:${reader}`, session: reader, text: body, resume: turn, at })
    }

    return { task: to, reached, turn }
  })

  return Service.of({ send })
})

/** The messages, still in need of the cells, the tasks, the wake-ups and the guard. */
export const layerWithoutDependencies = Layer.effect(Service, make)
