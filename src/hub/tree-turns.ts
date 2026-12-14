import { Context, Duration, Effect, Layer } from "effect"
import type { SessionId, TaskId } from "../protocol/ids.ts"
import * as Cells from "./cells.ts"
import type * as Index from "./index-store.ts"
import * as SessionControl from "./session-control.ts"
import { TaskEvent, isUnborn, treeTurnsKept } from "./task.ts"

/** How many turns messages and reports from other tasks may start in a task's sessions within `recentWindow`. */
export const recentLimit = 5

/** How far back `recentLimit` counts. */
export const recentWindow: Duration.Input = "10 minutes"

/** How many turns messages and reports from other tasks may start in a task since the user last prompted the tree. */
export const sincePromptLimit = treeTurnsKept

/** The longest way up the task tree that is followed, so a cycle in stored parents cannot loop. */
const deepest = 16

type Failure = Cells.CellUnavailable | Index.IndexError

/**
 * The guard against tasks keeping each other busy: messages and reports between tasks start a turn only while
 * the receiving task has had few such turns lately, and few since the user last prompted it or a task above it.
 */
export interface Interface {
  /** Whether a message from another task may start a turn in the task's sessions now. When it may, it is counted. */
  readonly claim: (task: TaskId, at: number) => Effect.Effect<boolean, Failure>
  /** When the user last prompted one of these sessions, or null if never or OpenCode cannot say. */
  readonly lastPrompt: (sessions: ReadonlyArray<SessionId>) => Effect.Effect<number | null>
}

export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/TreeTurns") {}

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const control = yield* SessionControl.Service

  const lastPrompt = Effect.fnUntraced(function* (sessions: ReadonlyArray<SessionId>) {
    let latest: number | null = null

    for (const session of sessions) {
      const at = yield* control.lastPrompt(session).pipe(
        Effect.catch((failure) => Effect.as(Effect.logWarning("the user's last prompt is unknown", failure), null)),
      )

      if (at !== null && (latest === null || at > latest)) latest = at
    }

    return latest
  })

  /** The user's last prompt to the task or to any task above it: attention anywhere above counts. */
  const promptedAbove = Effect.fnUntraced(function* (task: TaskId) {
    let latest: number | null = null
    let at: TaskId | null = task

    for (let step = 0; at !== null && step < deepest; step++) {
      const current: TaskId = at
      const state = yield* cells.task(current)

      if (isUnborn(state)) break
      const prompted = yield* lastPrompt(state.sessions)

      if (prompted !== null && (latest === null || prompted > latest)) latest = prompted
      at = state.parent
    }

    return latest
  })

  const claim = Effect.fn("TreeTurns.claim")(function* (task: TaskId, at: number) {
    const state = yield* cells.task(task)

    if (isUnborn(state)) return false
    const since = at - Duration.toMillis(Duration.fromInputUnsafe(recentWindow))

    if (state.treeTurns.filter((turn) => turn > since).length >= recentLimit) return false
    const prompted = yield* promptedAbove(task)
    const afterPrompt = state.treeTurns.filter((turn) => prompted === null || turn > prompted)

    if (afterPrompt.length >= sincePromptLimit) return false
    yield* cells.sendTask(task, TaskEvent.TreeTurn({ at }))

    return true
  })

  return Service.of({ claim, lastPrompt })
})

/** The guard, still in need of the cells and control over sessions. */
export const layerWithoutDependencies = Layer.effect(Service, make)
