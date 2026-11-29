import { Clock, Context, Duration, Effect, Layer, Result } from "effect"
import type { Card } from "../protocol/card.ts"
import type { SessionId, TaskId } from "../protocol/ids.ts"
import type { Wake } from "../protocol/wake.ts"
import * as Cells from "./cells.ts"
import { gather } from "./gather.ts"
import * as Index from "./index-store.ts"
import * as SessionControl from "./session-control.ts"
import { TaskEvent, isUnborn } from "./task.ts"
import * as WakePolicy from "./wake-policy.ts"

/** A message for a session, before it is queued. */
export interface Message {
  /**
   * The same for every attempt to send this message. OpenCode admits a message once by its ID, so the same
   * cause gives the same ID.
   */
  readonly id: string
  readonly session: SessionId
  readonly text: string
  /** What the message is about, for a client that draws it as a card. */
  readonly card?: Card
  /** Whether the message starts a turn. It does unless this says otherwise. */
  readonly resume?: boolean
  /** Whether a classifier decides if the message starts a turn. Only a message that would start one is screened. */
  readonly screen?: boolean
  /** Whether the message may wait to go out with other changes for the session as one message. */
  readonly gather?: boolean
  /**
   * When the message was queued, in milliseconds since the epoch: now unless given. A message sent again
   * after a failure gives the same time, so OpenCode knows it as the same message.
   */
  readonly at?: number
}

type Failure = Cells.CellUnavailable | Index.IndexError

/** Messages Ratchet puts into sessions: queued in the outbox of a task, and kept there until OpenCode has them. */
export interface Interface {
  /**
   * Queues a message on a task and delivers the task's outbox. It answers how many messages reached their
   * session. A session the wake policy leaves out gets no message.
   */
  readonly send: (task: TaskId, message: Message) => Effect.Effect<number, Failure>
  /** Delivers the messages a task holds, and answers how many reached their session. */
  readonly deliver: (task: TaskId) => Effect.Effect<number, Failure>
  /** Tries again to deliver every message that has not reached its session, and answers how many did. */
  readonly deliverPending: Effect.Effect<number, Failure>
  /** Whether the wake policy lets Ratchet put a message into the session. */
  readonly admits: (session: SessionId) => boolean
}

/**
 * How long messages that may be gathered wait. They go out together once none has come for `quiet`, or
 * when the oldest has waited `most`.
 */
export interface Config {
  readonly quiet: Duration.Input
  readonly most: Duration.Input
}

/** The hub's messages to sessions. */
export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Wakes") {}

/** Builds the messages on the cells, the index, control over sessions and the wake policy. */
export const make = (config: Config) => Effect.gen(function* () {
  const cells = yield* Cells.Service
  const index = yield* Index.Service
  const control = yield* SessionControl.Service
  const policy = yield* WakePolicy.Service

  /** Puts one message into its session, and lets the task go of the queued messages it stands for. */
  const put = Effect.fn("Wakes.put")(function* (task: TaskId, message: Wake, stands: ReadonlyArray<Wake>) {
    // A message that fails stays queued. It is sent again with the same ID, which OpenCode admits once.
    const sent = yield* Effect.result(control.wake(message))

    if (Result.isFailure(sent)) return 0

    for (const queued of stands) yield* cells.sendTask(task, TaskEvent.WakeDelivered({ id: queued.id }))

    return stands.length
  })

  const deliver = Effect.fn("Wakes.deliver")(function* (task: TaskId) {
    const state = yield* cells.task(task)

    if (isUnborn(state)) return 0
    const now = yield* Clock.currentTimeMillis
    let delivered = 0

    for (const queued of state.outbox.filter((wake) => !wake.gather)) delivered += yield* put(task, queued, [queued])

    for (const session of new Set(state.outbox.map((wake) => wake.session))) {
      const waiting = state.outbox.filter((wake) => wake.gather && wake.session === session)
      const [first, ...more] = waiting

      if (first === undefined) continue
      const newest = Math.max(...waiting.map((wake) => wake.queuedAt))
      const oldest = Math.min(...waiting.map((wake) => wake.queuedAt))

      // More may come for the session while its resources still change, up to the longest wait.
      if (newest > now - Duration.toMillis(config.quiet) && oldest > now - Duration.toMillis(config.most)) continue
      delivered += yield* put(task, more.length === 0 ? first : gather(first, ...more), waiting)
    }

    return delivered
  })

  const send = Effect.fn("Wakes.send")(function* (task: TaskId, message: Message) {
    if (!WakePolicy.allows(policy, message.session)) return 0
    const at = message.at ?? (yield* Clock.currentTimeMillis)
    yield* cells.sendTask(
      task,
      TaskEvent.WakeQueued({
        id: message.id,
        session: message.session,
        text: message.text,
        at,
        card: message.card ?? null,
        resume: message.resume ?? true,
        screen: message.screen ?? false,
        gather: message.gather ?? false,
      }),
    )

    return yield* deliver(task)
  })

  const deliverPending = Effect.gen(function* () {
    let woke = 0

    for (const task of yield* index.tasksWithUndelivered) woke += yield* deliver(task)

    return woke
  }).pipe(Effect.withSpan("Wakes.deliverPending"))

  return Service.of({ send, deliver, deliverPending, admits: (session) => WakePolicy.allows(policy, session) })
})

/** The messages, still in need of what they are built on. */
export const layerWithoutDependencies = (config: Config) => Layer.effect(Service, make(config))
