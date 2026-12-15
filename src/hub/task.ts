import { Effect, Schema } from "effect"
import { Event, Machine, State } from "effect-machine"
import { toEntity } from "effect-machine/cluster"
import { DecisionId } from "../protocol/decision.ts"
import { SessionId, TaskId } from "../protocol/ids.ts"
import { Outcome, Relation, ResourceKey, WorkStatus } from "../protocol/resource.ts"
import { Question } from "../protocol/session.ts"
import { Card } from "../protocol/card.ts"
import { Wake } from "../protocol/wake.ts"

/** A running subagent. `watching` marks one that monitors something and does no work on the task. */
const Subagent = Schema.Struct({
  session: SessionId,
  /** The main session it works for. */
  of: SessionId,
  kind: Schema.Literals(["working", "watching"]),
})

const OpenQuestion = Schema.Struct({
  ...Question.fields,
  session: SessionId,
  /** Whether the task above answers it, since the task works for an orchestrator, so it does not put the task in `NeedsMe`. */
  forParent: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  /** Whether the task above has been told of it. */
  told: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
})

export type OpenQuestion = typeof OpenQuestion.Type

/**
 * A resource the task follows, with what the attaching session last said about its work on it.
 *
 * Once the resource has ended, `status` is history: it no longer says who has to act.
 */
const Attachment = Schema.Struct({
  resource: ResourceKey,
  relation: Relation,
  session: SessionId,
  status: WorkStatus,
  note: Schema.String,
  ended: Schema.NullOr(Outcome).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})

/** A decision of the task that has not closed. */
const OpenDecision = Schema.Struct({
  id: DecisionId,
  question: Schema.String,
  /** Whether the session waits for the answer. Otherwise it acts on the recommended option meanwhile. */
  waits: Schema.Boolean,
  /** Whether an orchestrator answers it, not the user, so it does not put the task in `NeedsMe`. */
  forParent: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
})

/** A pointer from a brief to its context: a pull request, an issue, a report or a file, and why it matters. */
export const BriefLink = Schema.Struct({
  target: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
  why: Schema.String.pipe(Schema.check(Schema.isMaxLength(300))),
})

export type BriefLink = typeof BriefLink.Type

/**
 * What a task is for, written for the session that does it: the background and the goal, as prose, with links to
 * its context. A child task's sessions read every brief from the root task down to their own.
 */
export const Brief = Schema.Struct({
  text: Schema.String.pipe(Schema.check(Schema.isMaxLength(16_000))),
  links: Schema.Array(BriefLink).pipe(Schema.check(Schema.isMaxLength(40))),
  /** Counts from 1, and rises with each change, so a session can tell it has read the latest. */
  version: Schema.Number,
})

export type Brief = typeof Brief.Type

/**
 * Where a worker's task stands, as its session reports it to the task above. `needs-parent` asks the
 * orchestrator for direction; `done` and `abandoned` end the work.
 */
export const ReportState = Schema.Literals(["working", "waiting", "blocked", "needs-parent", "done", "abandoned"])

export type ReportState = typeof ReportState.Type

/** What a task's session last reported, with when. `result` is a short summary, given with `done` or `abandoned`. */
export const Report = Schema.Struct({
  state: ReportState,
  note: Schema.String.pipe(Schema.check(Schema.isMaxLength(500))),
  result: Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(2_000)))),
  session: SessionId,
  at: Schema.Number,
})

export type Report = typeof Report.Type

/** How many of the latest turns from other tasks a task keeps, for the guard against loops between tasks. */
export const treeTurnsKept = 20

/** A resource a task follows, as the task holds it. */
export type Attachment = typeof Attachment.Type

const details = {
  title: Schema.String,
  parent: Schema.NullOr(TaskId),
  sessions: Schema.Array(SessionId),
  /** The main sessions that run now. */
  running: Schema.Array(SessionId),
  subagents: Schema.Array(Subagent),
  questions: Schema.Array(OpenQuestion),
  attachments: Schema.Array(Attachment),
  /** Messages for the task's sessions that have not reached them yet. */
  outbox: Schema.Array(Wake),
  decisions: Schema.Array(OpenDecision).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  brief: Schema.NullOr(Brief).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  report: Schema.NullOr(Report).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /**
   * When the task above was told that this task went quiet, or null since its session last ran or reported. The
   * task above hears it once for each time the task goes quiet.
   */
  stallTold: Schema.NullOr(Schema.Number).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** When messages and reports from other tasks last started a turn here, the latest `treeTurnsKept`. */
  treeTurns: Schema.Array(Schema.Number).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
}

type Details = Schema.Struct.Type<typeof details>

/**
 * A task's state. The tag is what the board shows, and `settle` derives it from the details:
 * an open question, or a decision the session waits on, beats running work, and work beats a subagent that
 * only watches.
 */
export const TaskState = State({
  Unborn: {},
  NeedsMe: details,
  Working: details,
  Watching: details,
  Idle: details,
})

/** A task's state, in any of its tags. */
export type TaskState = typeof TaskState.Type

/** A task that exists, in any of its board states. */
export type LiveTask = Exclude<TaskState, { _tag: "Unborn" }>

/** Whether a task has not been created yet: no event has reached its cell. */
export const isUnborn = TaskState.$is("Unborn")

/** The task a main session starts when the hub first sees it. It is named after the session. */
export const firstTaskOf = (session: SessionId): TaskId => TaskId.make(`tsk_${session.replace(/^ses_/, "")}`)

/** What a subagent is for: `working` on the task, or `watching` something without working on it. */
export const SubagentKind = Schema.Literals(["working", "watching"])

export type SubagentKind = typeof SubagentKind.Type

/** What can happen to a task. */
export const TaskEvent = Event({
  Created: {
    title: Schema.String,
    parent: Schema.NullOr(TaskId),
    session: SessionId,
  },
  /** Everything observable about one main session at once. Replaces what the task holds for it. */
  Observed: {
    session: SessionId,
    running: Schema.Boolean,
    subagents: Schema.Array(SessionId),
    questions: Schema.Array(Question),
    toParent: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  },
  SessionStarted: { session: SessionId },
  SessionIdle: { session: SessionId },
  Renamed: { title: Schema.String },
  SubagentStarted: { of: SessionId, session: SessionId },
  SubagentStopped: { session: SessionId },
  /** The owning session says what a subagent is for. */
  SubagentDeclared: { session: SessionId, kind: SubagentKind },
  /** `toParent` says the task answers to the task above, so the question goes there first. */
  QuestionAsked: {
    session: SessionId,
    question: Question,
    toParent: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  },
  QuestionAnswered: { id: Schema.String },
  Attached: { resource: ResourceKey, relation: Relation, session: SessionId },
  Detached: { resource: ResourceKey },
  /** The attaching session says where its work on a resource stands. */
  StatusSet: { resource: ResourceKey, status: WorkStatus, note: Schema.String },
  ResourceEnded: { resource: ResourceKey, outcome: Outcome },
  WakeQueued: {
    id: Schema.String,
    session: SessionId,
    text: Schema.String,
    /** When it was queued, in milliseconds since the epoch. */
    at: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
    card: Schema.NullOr(Card).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
    resume: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    screen: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    gather: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  },
  WakeDelivered: { id: Schema.String },
  DecisionOpened: OpenDecision.fields,
  /**
   * A decision closed. `wake` is the message that brings the answer to the session that asked, or null when
   * there is none: queued here, in the same step, so a decision never leaves the task without it.
   */
  DecisionClosed: { id: DecisionId, wake: Schema.NullOr(Wake) },
  /** A session wrote the task's brief anew. The version follows from the brief before. */
  BriefSet: { text: Brief.fields.text, links: Brief.fields.links, session: SessionId },
  /** A session of the task reported where it stands to the task above. */
  Reported: Report.fields,
  /** The task above was told of a question in this task's sessions. */
  QuestionTold: { id: Schema.String },
  /** The task above handed a question of this task's sessions to the user. */
  QuestionEscalated: { id: Schema.String },
  /** The task above was told that this task went quiet. */
  StallTold: { at: Schema.Number },
  /** A message or report from another task started a turn in this task's sessions. */
  TreeTurn: { at: Schema.Number },
})

const open = [TaskState.NeedsMe, TaskState.Working, TaskState.Watching, TaskState.Idle] as const

const detailsOf = (state: Details): Details => ({
  title: state.title,
  parent: state.parent,
  sessions: state.sessions,
  running: state.running,
  subagents: state.subagents,
  questions: state.questions,
  attachments: state.attachments,
  outbox: state.outbox,
  decisions: state.decisions,
  brief: state.brief,
  report: state.report,
  stallTold: state.stallTold,
  treeTurns: state.treeTurns,
})

/**
 * Whether a task answers to the task above it, so its questions and decisions go there before the user: it has a
 * task above, and that task's sessions are others than its own. A session that started a new task below its old
 * one answers to the user, as it did before.
 */
export const answersToParent = (child: Details, parent: Details | null) =>
  child.parent !== null && parent !== null && !child.sessions.some((session) => parent.sessions.includes(session))

/** A question as the task holds it. One it holds already keeps who answers it and whether that one was told. */
const opened = (details: Details, question: Question, session: SessionId, toParent: boolean): OpenQuestion => {
  const known = details.questions.find((q) => q.id === question.id)

  return { ...question, session, forParent: known?.forParent ?? toParent, told: known?.told ?? false }
}

const settle = (details: Details) => {
  const waitsOnMe = details.attachments.some(
    (attachment) => attachment.ended === null && attachment.status === "waiting-user",
  )

  const decided = details.decisions.some((decision) => decision.waits && !decision.forParent)

  const asked = details.questions.some((question) => !question.forParent)

  if (asked || waitsOnMe || decided) return TaskState.NeedsMe(details)

  if (details.running.length > 0 || details.subagents.some((s) => s.kind === "working")) {
    return TaskState.Working(details)
  }

  if (details.subagents.length > 0) return TaskState.Watching(details)

  return TaskState.Idle(details)
}

const without = <A>(items: ReadonlyArray<A>, drop: (item: A) => boolean) => items.filter((item) => !drop(item))

/** How a task's state follows from what happens to it. */
export const taskMachine = Machine.make({
  state: TaskState,
  event: TaskEvent,
  initial: TaskState.Unborn,
})
  .on(TaskState.Unborn, TaskEvent.Created, ({ event }) =>
    TaskState.Idle({
      title: event.title,
      parent: event.parent,
      sessions: [event.session],
      running: [],
      subagents: [],
      questions: [],
      attachments: [],
      outbox: [],
      decisions: [],
      brief: null,
      report: null,
      stallTold: null,
      treeTurns: [],
    }),
  )
  .on(open, TaskEvent.Observed, ({ state, event }) => {
    const kinds = new Map(state.subagents.map((s) => [s.session, s.kind]))

    return settle({
      ...detailsOf(state),
      stallTold: event.running ? null : state.stallTold,
      running: [...without(state.running, (s) => s === event.session), ...(event.running ? [event.session] : [])],
      subagents: [
        ...without(state.subagents, (s) => s.of === event.session),
        // A subagent that still runs keeps the kind its session declared.
        ...event.subagents.map((session) => ({ session, of: event.session, kind: kinds.get(session) ?? "working" })),
      ],
      questions: [
        ...without(state.questions, (q) => q.session === event.session),
        ...event.questions.map((question) => opened(state, question, event.session, event.toParent)),
      ],
    })
  })
  .on(open, TaskEvent.SessionStarted, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      stallTold: null,
      running: [...without(state.running, (s) => s === event.session), event.session],
    }),
  )
  .on(open, TaskEvent.SessionIdle, ({ state, event }) =>
    settle({ ...detailsOf(state), running: without(state.running, (s) => s === event.session) }),
  )
  .on(open, TaskEvent.Renamed, ({ state, event }) => settle({ ...detailsOf(state), title: event.title }))
  .on(open, TaskEvent.SubagentStarted, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      subagents: [
        ...without(state.subagents, (s) => s.session === event.session),
        { session: event.session, of: event.of, kind: "working" },
      ],
    }),
  )
  .on(open, TaskEvent.SubagentStopped, ({ state, event }) =>
    settle({ ...detailsOf(state), subagents: without(state.subagents, (s) => s.session === event.session) }),
  )
  .on(open, TaskEvent.SubagentDeclared, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      subagents: state.subagents.map((s) => (s.session === event.session ? { ...s, kind: event.kind } : s)),
    }),
  )
  .on(open, TaskEvent.QuestionAsked, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      questions: [
        ...without(state.questions, (q) => q.id === event.question.id),
        opened(state, event.question, event.session, event.toParent),
      ],
    }),
  )
  .on(open, TaskEvent.QuestionTold, ({ state, event }) =>
    settle({ ...detailsOf(state), questions: state.questions.map((q) => (q.id === event.id ? { ...q, told: true } : q)) }),
  )
  .on(open, TaskEvent.QuestionEscalated, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      questions: state.questions.map((q) => (q.id === event.id ? { ...q, forParent: false } : q)),
    }),
  )
  .on(open, TaskEvent.QuestionAnswered, ({ state, event }) =>
    settle({ ...detailsOf(state), questions: without(state.questions, (q) => q.id === event.id) }),
  )
  .on(open, TaskEvent.Attached, ({ state, event }) => {
    const known = state.attachments.find((a) => a.resource === event.resource)

    return settle({
      ...detailsOf(state),
      attachments: [
        ...without(state.attachments, (a) => a.resource === event.resource),
        // Attaching again keeps what the session reported about its work.
        {
          resource: event.resource,
          relation: event.relation,
          session: event.session,
          status: known?.status ?? "unassigned",
          note: known?.note ?? "",
          ended: null,
        },
      ],
    })
  })
  .on(open, TaskEvent.Detached, ({ state, event }) =>
    settle({ ...detailsOf(state), attachments: without(state.attachments, (a) => a.resource === event.resource) }),
  )
  .on(open, TaskEvent.StatusSet, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      attachments: state.attachments.map((a) =>
        a.resource === event.resource ? { ...a, status: event.status, note: event.note } : a,
      ),
    }),
  )
  .on(open, TaskEvent.ResourceEnded, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      attachments: state.attachments.map((a) => (a.resource === event.resource ? { ...a, ended: event.outcome } : a)),
    }),
  )
  .on(open, TaskEvent.WakeQueued, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      outbox: [
        ...without(state.outbox, (w) => w.id === event.id),
        {
          id: event.id,
          session: event.session,
          text: event.text,
          queuedAt: event.at,
          card: event.card,
          resume: event.resume,
          screen: event.screen,
          gather: event.gather,
        },
      ],
    }),
  )
  .on(open, TaskEvent.WakeDelivered, ({ state, event }) =>
    settle({ ...detailsOf(state), outbox: without(state.outbox, (w) => w.id === event.id) }),
  )
  .on(open, TaskEvent.DecisionOpened, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      decisions: [
        ...without(state.decisions, (d) => d.id === event.id),
        { id: event.id, question: event.question, waits: event.waits, forParent: event.forParent },
      ],
    }),
  )
  .on(open, TaskEvent.DecisionClosed, ({ state, event }) => {
    // A decision closes once: sent again, the event queues no second message.
    if (!state.decisions.some((d) => d.id === event.id)) return state

    return settle({
      ...detailsOf(state),
      decisions: without(state.decisions, (d) => d.id === event.id),
      outbox: event.wake === null ? state.outbox : [...without(state.outbox, (w) => w.id === event.wake?.id), event.wake],
    })
  })

  .on(open, TaskEvent.BriefSet, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      brief: { text: event.text, links: event.links, version: (state.brief?.version ?? 0) + 1 },
    }),
  )

  .on(open, TaskEvent.Reported, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      report: { state: event.state, note: event.note, result: event.result, session: event.session, at: event.at },
      stallTold: null,
    }),
  )

  .on(open, TaskEvent.StallTold, ({ state, event }) => settle({ ...detailsOf(state), stallTold: event.at }))
  .on(open, TaskEvent.TreeTurn, ({ state, event }) =>
    settle({
      ...detailsOf(state),
      treeTurns: [...state.treeTurns, event.at].slice(-treeTurnsKept),
    }),
  )

/** A task as a cell: one per task ID. */
export const TaskEntity = toEntity(taskMachine, { type: "Task" })
