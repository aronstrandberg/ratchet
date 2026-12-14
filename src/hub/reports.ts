import { Clock, Context, Effect, Layer, Schema } from "effect"
import type { SessionId, TaskId } from "../protocol/ids.ts"
import * as Cells from "./cells.ts"
import type * as Index from "./index-store.ts"
import { Report, type ReportState, TaskEvent, isUnborn } from "./task.ts"
import * as Tasks from "./tasks.ts"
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

/** One line of a wake-up holds no line break, so the parts of a result become one line. */
const oneLine = (text: string) => text.replaceAll(/\s*\n\s*/g, " / ").trim()

/** Where workers stand, as they report it to the task above them. */
export interface Interface {
  readonly report: (
    session: SessionId,
    state: ReportState,
    note: string,
    result: string | null,
  ) => Effect.Effect<Reported, Tasks.NoTask | Failure>
}

/** The reports of tasks to the tasks above them. */
export class Service extends Context.Service<Service, Interface>()("@ratchet/hub/Reports") {}

export const make = Effect.gen(function* () {
  const cells = yield* Cells.Service
  const tasks = yield* Tasks.Service
  const wakes = yield* Wakes.Service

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
    const parent: TaskId | null = after.parent
    const level = levelOf(state)

    if (parent === null) return { task, report: kept, heard: false }

    const above = yield* cells.task(parent)

    if (isUnborn(above) || level === null) return { task, report: kept, heard: !isUnborn(above) }

    // The text has the shape of a resource's wake-up, so a burst of reports from several workers is one message.
    const text = [
      `Ratchet: worker task "${after.title}" (${task}, session ${session}) changed.`,
      `- It ${said[state]}: ${oneLine(note)}`,
      ...(result === null ? [] : [`- Result: ${oneLine(result)}`]),
      `It belongs to your task "${above.title}".`,
      "This is an automatic notification, not a message from Aron. task_children and task_brief say more.",
    ].join("\n")

    for (const reader of above.sessions) {
      yield* wakes.send(parent, {
        id: `report:${task}:${at}:${reader}`,
        session: reader,
        text,
        resume: level === "act",
        gather: true,
        at,
      })
    }

    return { task, report: kept, heard: true }
  })

  return Service.of({ report })
})

/** The reports, still in need of the cells, the tasks and the messages to sessions. */
export const layerWithoutDependencies = Layer.effect(Service, make)
