import { WorkerEntrypoint } from "cloudflare:workers"
import { Effect, Option, Schema } from "effect"
import type { Env } from "../env.ts"
import { forBinding } from "../failure.ts"
import { Answer, DecisionId } from "../protocol/decision.ts"
import { ResourceFacts, ResourceRef } from "../protocol/resource.ts"
import type { SessionId } from "../protocol/ids.ts"
import { Binding, SessionFact } from "../protocol/session.ts"
import { type Services, runtime } from "./cluster.ts"
import * as Decisions from "./decisions.ts"
import * as Reports from "./reports.ts"
import * as Index from "./index-store.ts"
import * as Resources from "./resources.ts"
import * as Tasks from "./tasks.ts"
import * as Wakes from "./wakes.ts"

const decodeFacts = Schema.decodeEffect(Schema.Array(SessionFact))

/** The session a fact says waits on a question, if it says so. */
const askingSession = SessionFact.match({
  Opened: (fact): ReadonlyArray<SessionId> => (fact.questions.length > 0 ? [fact.session] : []),
  Asked: (fact) => [fact.of],
  Started: () => [],
  Idle: () => [],
  Renamed: () => [],
  SubagentStarted: () => [],
  SubagentStopped: () => [],
  Answered: () => [],
})

const encodeBindings = Schema.encodeEffect(Schema.Array(Binding))
const decodeObservation = Schema.decodeEffect(ResourceFacts)
const encodeRefs = Schema.encodeEffect(Schema.Array(ResourceRef))
const decodeAnswer = Schema.decodeUnknownEffect(Schema.Struct({ id: DecisionId, answer: Answer, note: Schema.String }))

/**
 * The hub as the gateway and the Worker's routes call it.
 *
 * Each method parses what it is given, runs one operation of the hub and answers in plain values. A failure
 * rejects the call with its message.
 */
export class Hub extends WorkerEntrypoint<Env> {
  #run<A, E>(operation: Effect.Effect<A, E, Services>): Promise<A> {
    return runtime(this.env)
      .then((hub) => hub.runPromise(operation))
      .catch((cause: unknown) => Promise.reject(forBinding(cause)))
  }

  /** Applies facts about sessions in order, and returns the task of each main session the facts opened. */
  async sessionFacts(
    facts: ReadonlyArray<typeof SessionFact.Encoded>,
  ): Promise<ReadonlyArray<typeof Binding.Encoded>> {
    return this.#run(
      Effect.gen(function* () {
        const tasks = yield* Tasks.Service
        const reports = yield* Reports.Service
        const decoded = yield* decodeFacts(facts)
        const bindings = yield* tasks.observe(decoded)

        // A worker's question goes to its orchestrator.
        for (const session of new Set(decoded.flatMap(askingSession))) {
          const task = yield* Effect.option(tasks.taskOf(session))

          if (Option.isSome(task)) yield* reports.relayQuestions(task.value)
        }

        return yield* encodeBindings(bindings)
      }).pipe(Effect.withSpan("Hub.sessionFacts", { attributes: { "ratchet.facts": facts.length } })),
    )
  }

  /** Applies an observation of a resource and delivers the wake-ups it leads to. */
  async resourceFacts(observed: typeof ResourceFacts.Encoded): Promise<Resources.Observed> {
    return this.#run(
      Effect.gen(function* () {
        const resources = yield* Resources.Service

        return yield* resources.observe(yield* decodeObservation(observed))
      }).pipe(Effect.withSpan("Hub.resourceFacts")),
    )
  }

  /** Tries again to deliver every wake-up that has not reached its session. */
  async deliverWakes(): Promise<number> {
    // Telling the orchestrators about quiet workers queues messages, which go out with the rest.
    return this.#run(
      Effect.andThen(
        Effect.flatMap(Reports.Service, (reports) => reports.checkQuiet(Reports.quietFor)),
        Effect.flatMap(Wakes.Service, (wakes) => wakes.deliverPending),
      ),
    )
  }

  /** The resources worth reading again: someone follows them and they have not ended. */
  async watchedResources(): Promise<ReadonlyArray<typeof ResourceRef.Encoded>> {
    return this.#run(Effect.flatMap(Effect.flatMap(Resources.Service, (resources) => resources.watched), encodeRefs))
  }

  /** Every resource the hub knows, the latest change first. */
  async resources(): Promise<ReadonlyArray<Index.ResourceRow>> {
    return this.#run(Effect.flatMap(Index.Service, (index) => index.resources("all")))
  }

  /** What waits on me, and what was decided without me. */
  async inbox(): Promise<Index.Inbox> {
    return this.#run(Effect.flatMap(Index.Service, (index) => index.inbox))
  }

  /** Answers an open decision, as I gave the answer in the inbox. */
  async answer(input: { readonly id: string; readonly answer: typeof Answer.Encoded; readonly note: string }): Promise<void> {
    return this.#run(
      Effect.gen(function* () {
        const { id, answer, note } = yield* decodeAnswer(input)

        yield* (yield* Decisions.Service).answer(id, answer, note, "inbox")
      }).pipe(Effect.withSpan("Hub.answer")),
    )
  }

  /** Every task as a forest. */
  async tree(): Promise<ReadonlyArray<Index.TaskNode>> {
    return this.#run(Effect.flatMap(Index.Service, (index) => index.tree))
  }
}
