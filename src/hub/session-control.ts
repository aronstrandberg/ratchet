import { Context, type Effect, Schema } from "effect"
import { causeText } from "../failure.ts"
import type { SessionId, TaskId } from "../protocol/ids.ts"
import type { Question, QuestionReply } from "../protocol/session.ts"
import type { Wake } from "../protocol/wake.ts"

/** OpenCode did not carry out what the hub asked of a session. */
export class SessionControlFailed extends Schema.TaggedError<SessionControlFailed>()("SessionControlFailed", {
  operation: Schema.Literals(["record task", "fork", "start", "wake", "read prompts", "read question", "answer question"]),
  session: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `OpenCode did not ${this.operation} for ${this.session}: ${causeText(this.cause)}`
  }
}

/** What the hub asks OpenCode to do to a session. The gateway carries it out. */
export interface Interface {
  /** Writes the task a session works on into the session's own metadata. */
  readonly recordTask: (session: SessionId, task: TaskId) => Effect.Effect<void, SessionControlFailed>
  /** Forks a session into a new one with the same history, names the fork and prompts it. */
  readonly fork: (session: SessionId, title: string, prompt: string) => Effect.Effect<SessionId, SessionControlFailed>
  /**
   * Starts a new session with the given ID in the directory of `from`, with no history, names it and prompts it.
   * Starting the same ID again starts nothing new.
   */
  readonly start: (from: SessionId, id: SessionId, title: string, prompt: string) => Effect.Effect<void, SessionControlFailed>
  /** A question the session waits on, as OpenCode holds it, in JSON: a form's fields, or a permission's request. */
  readonly viewQuestion: (session: SessionId, question: Question) => Effect.Effect<string, SessionControlFailed>
  /** Answers a question the session waits on. */
  readonly answerQuestion: (
    session: SessionId,
    question: Question,
    reply: QuestionReply,
  ) => Effect.Effect<void, SessionControlFailed>
  /** When the user last prompted the session, in milliseconds since the epoch, or null if never. */
  readonly lastPrompt: (session: SessionId) => Effect.Effect<number | null, SessionControlFailed>
  /** Puts a wake-up into its session. Sending the same wake-up again adds nothing. */
  readonly wake: (wake: Wake) => Effect.Effect<void, SessionControlFailed>
}

/** The hub's control over OpenCode sessions. */
export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/SessionControl") {}
