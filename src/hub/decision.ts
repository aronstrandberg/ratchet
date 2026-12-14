import { Effect, Schema } from "effect"
import { Event, Machine, State } from "effect-machine"
import { toEntity } from "effect-machine/cluster"
import { DecisionSpec, Ending } from "../protocol/decision.ts"
import { SessionId, TaskId } from "../protocol/ids.ts"

const raised = {
  spec: DecisionSpec,
  task: TaskId,
  /** The session that raised it, and that an answer wakes. */
  session: SessionId,
  /** When it was raised, in milliseconds since the epoch. */
  raisedAt: Schema.Number,
  /**
   * The task whose sessions answer it: an orchestrator's, for a decision a worker raised. Null for the user, who
   * answers in the inbox, the coordinator's session or the asking session.
   */
  addressee: Schema.NullOr(TaskId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
}

/**
 * What the hub holds about a decision. Its question and options are never edited: a session that wants to ask
 * something else raises a new decision that supersedes this one. An orchestrator that hands it up adds its note
 * to the brief.
 */
/** How long an orchestrator's note on an escalated decision may be. The brief keeps room for it. */
export const escalationNoteLength = 1_500

export const DecisionState = State({
  Unraised: {},
  Open: raised,
  Closed: { ...raised, ending: Ending, closedAt: Schema.Number },
})

/** A decision's state, in any of its tags. */
export type DecisionState = typeof DecisionState.Type

/** What can happen to a decision. */
export const DecisionEvent = Event({
  Raised: {
    spec: DecisionSpec,
    task: TaskId,
    session: SessionId,
    at: Schema.Number,
    addressee: Schema.NullOr(TaskId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  },
  /** The task that answered for it handed it up: to the task above it, or to the user when `to` is null. */
  Escalated: { to: Schema.NullOr(TaskId), from: TaskId, note: Schema.String },
  Closed: { ending: Ending, at: Schema.Number },
})

/** How a decision's state follows from what happens to it. A decision is raised once and closed once. */
export const decisionMachine = Machine.make({
  state: DecisionState,
  event: DecisionEvent,
  initial: DecisionState.Unraised,
})
  .on(DecisionState.Unraised, DecisionEvent.Raised, ({ event }) =>
    DecisionState.Open({
      spec: event.spec,
      task: event.task,
      session: event.session,
      raisedAt: event.at,
      addressee: event.addressee,
    }),
  )
  .on(DecisionState.Open, DecisionEvent.Escalated, ({ state, event }) => {
    const note = event.note.slice(0, escalationNoteLength)
    const added = `\n\n**From the orchestrator (${event.from}):** ${note}`
    const room = 4000 - added.length

    return DecisionState.Open({
      ...state,
      addressee: event.to,
      spec: { ...state.spec, brief: `${state.spec.brief.slice(0, room)}${added}` },
    })
  })
  .on(DecisionState.Open, DecisionEvent.Closed, ({ state, event }) =>
    DecisionState.Closed({ ...state, ending: event.ending, closedAt: event.at }),
  )

/** A decision as a cell: one per decision ID. */
export const DecisionEntity = toEntity(decisionMachine, { type: "Decision" })

/** Whether a decision is open. */
export const isOpen = DecisionState.$is("Open")

/** Whether no session has raised a decision with this ID. */
export const isUnraised = DecisionState.$is("Unraised")
