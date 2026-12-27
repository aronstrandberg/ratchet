import { Clock, Context, Effect, Layer, Option, Random, Schema } from "effect"
import { DecisionId } from "../protocol/decision.ts"
import { SessionId, TaskId } from "../protocol/ids.ts"
import { parseReference } from "../protocol/resource.ts"
import * as Briefs from "./briefs.ts"
import * as Cells from "./cells.ts"
import * as Index from "./index-store.ts"
import * as Resources from "./resources.ts"
import * as SessionControl from "./session-control.ts"
import { type BriefLink, Report, TaskEvent, isUnborn } from "./task.ts"
import * as Tasks from "./tasks.ts"

/** A worker as its orchestrator sees it. */
export const Worker = Schema.Struct({
  task: TaskId,
  title: Schema.String,
  /** The board's state: `NeedsMe`, `Working`, `Watching` or `Idle`. */
  state: Schema.String,
  sessions: Schema.Array(SessionId),
  /** What it last reported, or null when it has not reported. */
  report: Schema.NullOr(Report),
  /** The version of its brief, or null without one. */
  brief: Schema.NullOr(Schema.Number),
  /** What it follows, with what it said of its work on each. */
  follows: Schema.Array(
    Schema.Struct({
      resource: Schema.String,
      relation: Schema.String,
      status: Schema.String,
      note: Schema.String,
      ended: Schema.NullOr(Schema.String),
    }),
  ),
  /** Its decisions that have not closed, and whether each is still for you to answer. */
  decisions: Schema.Array(Schema.Struct({ id: DecisionId, question: Schema.String, forYou: Schema.Boolean })),
  /** When the task last changed, in milliseconds since the epoch. */
  changedAt: Schema.Number,
})

export type Worker = typeof Worker.Type

export const Workers = Schema.Struct({ task: TaskId, workers: Schema.Array(Worker) })

export type Workers = typeof Workers.Type

/** What a delegation made: the worker's task and its session. */
export const Delegated = Schema.Struct({ task: TaskId, session: SessionId, attached: Schema.Array(Schema.String) })

export type Delegated = typeof Delegated.Type

type Failure = Cells.CellUnavailable | Index.IndexError

/** Work an orchestrator hands to workers, each a child task with a brief and a session of its own. */
export interface Interface {
  /**
   * Makes a child task of the session's current task with the brief and links, starts a session for it with no
   * history in the same directory, and attaches the links Ratchet can follow to the child as context.
   */
  readonly delegate: (
    session: SessionId,
    title: string,
    text: string,
    links: ReadonlyArray<BriefLink>,
  ) => Effect.Effect<
    Delegated,
    Tasks.NoTask | Briefs.NotYourTask | Briefs.UnknownTask | SessionControl.SessionControlFailed | Failure
  >
  /** The workers of the session's current task, or of `task` when it names one the session worked on. */
  readonly workers: (
    session: SessionId,
    task: Option.Option<TaskId>,
  ) => Effect.Effect<Workers, Tasks.NoTask | Tasks.NotATaskOfSession | Failure>
}

export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Delegation") {}

const base62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

/**
 * A session ID in OpenCode's shape: `ses_`, 12 hex digits that sort the newest first, and 14 random characters.
 * The hub picks it, so the worker's session is bound to its task before OpenCode tells the hub it exists.
 */
const newSessionId = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis
  const inverted = ~(BigInt(now) * 0x1000n) & 0xff_ff_ff_ff_ff_ffn
  const random = yield* Effect.all(Array.from({ length: 14 }, () => Random.nextIntBetween(0, base62.length - 1)))

  return SessionId.make(`ses_${inverted.toString(16).padStart(12, "0")}${random.map((at) => base62[at]).join("")}`)
})

/** The first prompt of a worker's session: where to read its work, and how to talk to its orchestrator. */
const firstPrompt = (title: string, task: TaskId, above: string) =>
  [
    `You are a worker of the task "${above}". Your task is "${title}" (${task}).`,
    "Read your brief, with the briefs above it and the links to its context, with Ratchet's task_brief before you do anything else, and do the work it describes.",
    "Tell your orchestrator where you stand with task_report when that changes: needs-parent when you need direction, done or abandoned with a result when you finish. Ask for a choice with decision_raise: your orchestrator answers it. Your orchestrator may message you; answer it with task_message. Register the pull requests you open as usual.",
  ].join("\n\n")

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const tasks = yield* Tasks.Service
  const briefs = yield* Briefs.Service
  const resources = yield* Resources.Service
  const control = yield* SessionControl.Service
  const index = yield* Index.Service

  const delegate = Effect.fn("Delegation.delegate")(function* (
    session: SessionId,
    title: string,
    text: string,
    links: ReadonlyArray<BriefLink>,
  ) {
    const parent = yield* tasks.taskOf(session)
    const above = yield* cells.task(parent)
    const worker = yield* newSessionId
    const task = TaskId.make(`tsk_${worker.replace(/^ses_/, "")}`)

    // The task and the session's binding exist before the session does, so OpenCode's first word of it finds them.
    yield* cells.sendTask(task, TaskEvent.Created({ title, parent, session: worker }))
    yield* cells.bind(worker, task)
    yield* briefs.set(session, Option.some(task), text, links)

    const attached: Array<string> = []

    for (const link of links) {
      const ref = parseReference(link.target)

      if (Option.isNone(ref)) continue
      yield* resources.register(worker, ref.value, "context").pipe(
        Effect.tap((registered) => Effect.sync(() => attached.push(registered.resource))),
        Effect.catch((failure) => Effect.logWarning(`a worker's context ${link.target} is not attached`, failure)),
      )
    }

    yield* control.start(session, worker, title, firstPrompt(title, task, isUnborn(above) ? String(parent) : above.title))
    yield* control.recordTask(worker, task).pipe(
      Effect.catch((failure) => Effect.logWarning("the worker's metadata does not name its task yet", failure)),
    )

    return { task, session: worker, attached }
  })

  const workers = Effect.fn("Delegation.workers")(function* (session: SessionId, task: Option.Option<TaskId>) {
    const worked = yield* tasks.tasksOf(session)
    const current = yield* tasks.taskOf(session)
    const id = Option.isSome(task) ? task.value : current
    const above = yield* cells.task(current)

    // The workers of the task above are the tasks beside this one, which it may message.
    if (!worked.includes(id) && (isUnborn(above) || above.parent !== id)) {
      return yield* new Tasks.NotATaskOfSession({ session, task: id })
    }

    const found: Array<Worker> = []

    for (const child of yield* index.childrenOf(id)) {
      const state = yield* cells.task(child.id)

      // Tasks the session itself moved to are not workers: they have no brief and never reported.
      if (isUnborn(state) || (state.brief === null && state.report === null)) continue

      found.push({
        task: child.id,
        title: state.title,
        state: state._tag,
        sessions: state.sessions,
        report: state.report,
        brief: state.brief?.version ?? null,
        follows: state.attachments.map(({ resource, relation, status, note, ended }) => ({
          resource,
          relation,
          status,
          note,
          ended,
        })),
        decisions: state.decisions.map(({ id: decision, question, forParent }) => ({ id: decision, question, forYou: forParent })),
        changedAt: child.updatedAt,
      })
    }

    return { task: id, workers: found }
  })

  return Service.of({ delegate, workers })
})

/** The delegation, still in need of the cells, the tasks, the briefs, the resources and control over sessions. */
export const layerWithoutDependencies = Layer.effect(Service, make)
