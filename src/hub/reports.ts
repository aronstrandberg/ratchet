import { Clock, Context, Duration, Effect, Layer, Schema } from "effect"
import type { SessionId, TaskId } from "../protocol/ids.ts"
import * as Cells from "./cells.ts"
import * as Index from "./index-store.ts"
import { type LiveTask, Report, type ReportState, TaskEvent, isUnborn } from "./task.ts"
import * as Tasks from "./tasks.ts"
import * as TreeTurns from "./tree-turns.ts"
import * as Wakes from "./wakes.ts"

/** What a report did: the task it is on, and how many of the orchestrator's sessions it reached. */
export const Reported = Schema.Struct({
  task: Schema.String,
  report: Report,
  /** Whether the task has a task above it to hear the report. */
  heard: Schema.Boolean,
})

export type Reported = typeof Reported.Type

type Failure = Cells.CellUnavailable | Index.IndexError

/**
 * What a report asks of the orchestrator: a turn for a question and an end, a note for a block, nothing for
 * progress, which the board shows.
 */
const levelOf = (state: ReportState): "act" | "note" | null => {
  switch (state) {
    case "needs-parent":
    case "done":
    case "abandoned":
      return "act"
    case "blocked":
      return "note"
    case "working":
    case "waiting":
      return null
  }
}

const said: Record<ReportState, string> = {
  working: "is working",
  waiting: "waits on CI, reviews or the merge queue",
  blocked: "is blocked",
  "needs-parent": "asks you for direction",
  done: "is done",
  abandoned: "gave up",
}

/** How long a worker's task may be idle, while it last said it works, before the task above hears it went quiet. */
export const quietFor: Duration.Input = "10 minutes"

/**
 * Whether a quiet task counts as a worker that stopped: it takes part in orchestration (it has a brief or has
 * reported), its last report leaves the next step to it, and the task above has not heard of this quiet spell.
 */
const stalled = (task: LiveTask) =>
  task.stallTold === null &&
  (task.brief !== null || task.report !== null) &&
  (task.report === null || task.report.state === "working")

/** One line of a wake-up holds no line break, so the parts of a result become one line. */
export const oneLine = (text: string) => text.replaceAll(/\s*\n\s*/g, " / ").trim()

/** A line about a worker's task for the sessions of the task above, in a resource's shape so a burst gathers. */
export const aboveText = (task: TaskId, child: LiveTask, aboveTitle: string, line: string, result: string | null) =>
  [
    `Ratchet: worker task "${child.title}" (${task}, session ${child.sessions.join(", ")}) changed.`,
    `- ${line}`,
    ...(result === null ? [] : [`- Result: ${oneLine(result)}`]),
    `It belongs to your task "${aboveTitle}".`,
    "This is an automatic notification, not a message from the user. task_children and task_brief say more.",
  ].join("\n")

/** Where workers stand, as they report it to the task above them. */
export interface Interface {
  readonly report: (
    session: SessionId,
    state: ReportState,
    note: string,
    result: string | null,
  ) => Effect.Effect<Reported, Tasks.NoTask | Failure>
  /**
   * Tells the task above each worker whose task has been idle for `quiet` while it last said it works, once each
   * time it goes quiet. Answers how many it told.
   */
  readonly checkQuiet: (quiet: Duration.Input) => Effect.Effect<number, Failure>
  /**
   * Tells the task above of each question in the task's sessions that it answers and has not heard of: a form or
   * a permission request the worker waits on. Answers how many it told.
   */
  readonly relayQuestions: (task: TaskId) => Effect.Effect<number, Failure>
}

/** The reports of tasks to the tasks above them. */
export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Reports") {}

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const tasks = yield* Tasks.Service
  const wakes = yield* Wakes.Service
  const index = yield* Index.Service
  const guard = yield* TreeTurns.Service

  /** Sends one line about a worker's task to every session of the task above, in a resource's shape. */
  const tellAbove = Effect.fnUntraced(function* (
    task: TaskId,
    child: LiveTask,
    line: string,
    result: string | null,
    resume: boolean,
    id: string,
    at: number,
  ) {
    const parent = child.parent

    if (parent === null) return false

    const above = yield* cells.task(parent)

    if (isUnborn(above)) return false
    // Past the guard on turns between tasks, the orchestrator reads it with its next turn.
    const turn = resume && (yield* guard.claim(parent, at))

    const text = aboveText(task, child, above.title, line, result)

    for (const reader of above.sessions) {
      yield* wakes.send(parent, { id: `${id}:${reader}`, session: reader, text, resume: turn, gather: true, at })
    }

    return true
  })

  const report = Effect.fn("Reports.report")(function* (
    session: SessionId,
    state: ReportState,
    note: string,
    result: string | null,
  ) {
    const task = yield* tasks.taskOf(session)
    const at = yield* Clock.currentTimeMillis
    const after = yield* cells.sendTask(task, TaskEvent.Reported({ state, note, result, session, at }))

    if (isUnborn(after) || after.report === null) return yield* Effect.die(new Error(`task ${task} took no report`))

    const kept = after.report
    const level = levelOf(state)

    if (after.parent === null) return { task, report: kept, heard: false }

    if (level === null) return { task, report: kept, heard: true }

    const heard = yield* tellAbove(task, after, `It ${said[state]}: ${oneLine(note)}`, result, level === "act", `report:${task}:${at}`, at)

    return { task, report: kept, heard }
  })

  const checkQuiet = Effect.fn("Reports.checkQuiet")(function* (quiet: Duration.Input) {
    const now = yield* Clock.currentTimeMillis
    let told = 0

    for (const task of yield* index.quietChildren(now - Duration.toMillis(Duration.fromInputUnsafe(quiet)))) {
      const child = yield* cells.task(task)

      if (isUnborn(child) || !stalled(child)) continue

      const marked = yield* cells.sendTask(task, TaskEvent.StallTold({ at: now }))

      if (isUnborn(marked)) continue

      const line = `It has been quiet for over ${Duration.format(Duration.fromInputUnsafe(quiet))} without saying it waits, is blocked or is done.`

      if (yield* tellAbove(task, marked, line, null, true, `quiet:${task}:${now}`, now)) told++
    }

    return told
  })

  const relayQuestions = Effect.fn("Reports.relayQuestions")(function* (task: TaskId) {
    const now = yield* Clock.currentTimeMillis
    const state = yield* cells.task(task)
    let told = 0

    if (isUnborn(state)) return told

    for (const question of state.questions) {
      if (!question.forParent || question.told) continue
      const marked = yield* cells.sendTask(task, TaskEvent.QuestionTold({ id: question.id }))

      if (isUnborn(marked)) continue
      const what = question.kind === "form" ? "a question" : "a permission request"
      const line = `It waits on your answer to ${what} in session ${question.session}: "${oneLine(question.title)}" (${question.id}). Read it with question_view, answer it with question_answer, or hand it to the user with question_escalate.`

      if (yield* tellAbove(task, marked, line, null, true, `question:${task}:${question.id}`, now)) told++
    }

    return told
  })

  return Service.of({ report, checkQuiet, relayQuestions })
})

/** The reports, still in need of the cells, the tasks and the messages to sessions. */
export const layerWithoutDependencies = Layer.effect(Service, make)
