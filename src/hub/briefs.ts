import { Context, Effect, Layer, Option, Schema } from "effect"
import { type SessionId, TaskId } from "../protocol/ids.ts"
import * as Cells from "./cells.ts"
import type * as Index from "./index-store.ts"
import { Brief, BriefLink, type LiveTask, TaskEvent, isUnborn } from "./task.ts"
import * as Tasks from "./tasks.ts"
import * as Wakes from "./wakes.ts"

/** One brief on the way from the root task down to a task, with the task it belongs to. */
export const BriefView = Schema.Struct({
  task: TaskId,
  title: Schema.String,
  brief: Schema.NullOr(Brief),
})

export type BriefView = typeof BriefView.Type

/** The briefs a session reads for a task: the root task's first, the task's own last. */
export const BriefChain = Schema.Struct({ briefs: Schema.Array(BriefView) })

export type BriefChain = typeof BriefChain.Type

/** A session wrote a brief of a task that is neither one it worked on nor a child of one. */
export class NotYourTask extends Schema.TaggedError<NotYourTask>()("NotYourTask", { task: TaskId }) {
  override get message(): string {
    return `${this.task} is neither a task this session worked on nor a child of one, so its brief is not this session's to write`
  }
}

/** No task has this ID. */
export class UnknownTask extends Schema.TaggedError<UnknownTask>()("UnknownTask", { task: TaskId }) {
  override get message(): string {
    return `there is no task ${this.task}`
  }
}

type Failure = Cells.CellUnavailable | Index.IndexError

/** The longest way up the task tree that is followed, so a cycle in stored parents cannot loop. */
const depth = 16

/** What tasks are for, written once and read by every session below. */
export interface Interface {
  /**
   * Writes a task's brief, the session's current task unless `task` names another. A session writes the briefs of
   * the tasks it worked on and of their children. A child's sessions hear that their brief changed, without a turn.
   */
  readonly set: (
    session: SessionId,
    task: Option.Option<TaskId>,
    text: string,
    links: ReadonlyArray<BriefLink>,
  ) => Effect.Effect<BriefView, Tasks.NoTask | NotYourTask | UnknownTask | Failure>
  /** The briefs from the root task down to a task, the session's current task unless `task` names another. */
  readonly read: (
    session: SessionId,
    task: Option.Option<TaskId>,
  ) => Effect.Effect<BriefChain, Tasks.NoTask | UnknownTask | Cells.CellUnavailable>
}

/** The briefs of tasks. */
export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Briefs") {}

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const tasks = yield* Tasks.Service
  const wakes = yield* Wakes.Service

  const live = (task: TaskId): Effect.Effect<LiveTask, UnknownTask | Cells.CellUnavailable> =>
    Effect.flatMap(cells.task(task), (state) => (isUnborn(state) ? Effect.fail(new UnknownTask({ task })) : Effect.succeed(state)))

  const target = (session: SessionId, task: Option.Option<TaskId>) =>
    Option.match(task, { onNone: () => tasks.taskOf(session), onSome: Effect.succeed })

  const read = Effect.fn("Briefs.read")(function* (session: SessionId, task: Option.Option<TaskId>) {
    const chain: Array<BriefView> = []
    let next: TaskId | null = yield* target(session, task)

    while (next !== null && chain.length < depth) {
      const state: LiveTask = yield* live(next)

      chain.unshift({ task: next, title: state.title, brief: state.brief })
      next = state.parent
    }

    return { briefs: chain }
  })

  const set = Effect.fn("Briefs.set")(function* (
    session: SessionId,
    task: Option.Option<TaskId>,
    text: string,
    links: ReadonlyArray<BriefLink>,
  ) {
    const id = yield* target(session, task)
    const before = yield* live(id)
    const worked = yield* tasks.tasksOf(session)
    const own = worked.includes(id)

    if (!own && (before.parent === null || !worked.includes(before.parent))) return yield* new NotYourTask({ task: id })

    const after = yield* cells.sendTask(id, TaskEvent.BriefSet({ text, links, session }))

    if (isUnborn(after) || after.brief === null) return yield* new UnknownTask({ task: id })

    const version = after.brief.version

    // The writer knows what it wrote; the task's other sessions hear of it, and read it when they next work.
    for (const reader of after.sessions.filter((other) => other !== session)) {
      yield* wakes.send(id, {
        id: `brief:${id}:${version}:${reader}`,
        session: reader,
        text: `Ratchet: the brief of your task "${after.title}" changed to version ${version}. Read it with task_brief before you go on.`,
        resume: false,
      })
    }

    return { task: id, title: after.title, brief: after.brief }
  })

  return Service.of({ set, read })
})

/** The briefs, still in need of the cells, the tasks and the messages to sessions. */
export const layerWithoutDependencies = Layer.effect(Service, make)
