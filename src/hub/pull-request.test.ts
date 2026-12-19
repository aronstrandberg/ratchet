import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Machine } from "effect-machine"
import { SessionId, TaskId } from "../protocol/ids.ts"
import type { Check, PullRequestFacts } from "../protocol/pull-request.ts"
import { PullRequestEvent, PullRequestState, changes, describe, pullRequestMachine, repeats } from "./pull-request.ts"

const facts = (over: Partial<PullRequestFacts> = {}): PullRequestFacts => ({
  ref: { owner: "o", repo: "r", number: 1 },
  title: "A change",
  state: "open",
  draft: false,
  head: "aaa",
  mergeCommit: null,
  mergeable: "mergeable",
  reviewDecision: null,
  queued: false,
  checks: [],
  threads: [],
  reviews: [],
  reviewComments: [],
  viewer: "me",
  ...over,
})

const check = (name: string, state: Check["state"], required = true, review = false, summary: string | null = null): Check => ({
  name,
  state,
  required,
  review,
  summary,
})

/** The changes each observation produces, in order, starting from a pull request nobody has seen. */
const observe = (...observations: ReadonlyArray<PullRequestFacts>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      let state: PullRequestState = PullRequestState.Unseen({ subscribers: [] })
      const all: Array<ReadonlyArray<string>> = []

      for (const observation of observations) {
        const next: PullRequestState = yield* Machine.replay(pullRequestMachine, [PullRequestEvent.Observed({ facts: observation })], { from: state })
        all.push(changes(state, next).map((change) => change._tag))
        state = next
      }

      return all
    }),
  )

/** Every line told for the observations, in order. */
const toldEach = (...observations: ReadonlyArray<PullRequestFacts>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      let state: PullRequestState = PullRequestState.Unseen({ subscribers: [] })
      const told: Array<string> = []

      for (const observation of observations) {
        const next: PullRequestState = yield* Machine.replay(pullRequestMachine, [PullRequestEvent.Observed({ facts: observation })], { from: state })
        told.push(...changes(state, next).map(describe))
        state = next
      }

      return told
    }),
  )

test("CI on one head reports its first failure and its end, and nothing in between", async () => {
  const seen = await observe(
    facts({ checks: [check("a", "pending"), check("b", "pending"), check("c", "pending")] }),
    facts({ checks: [check("a", "failure"), check("b", "pending"), check("c", "pending")] }),
    facts({ checks: [check("a", "failure"), check("b", "failure"), check("c", "pending")] }),
    facts({ checks: [check("a", "failure"), check("b", "failure"), check("c", "success")] }),
    facts({ checks: [check("a", "failure"), check("b", "failure"), check("c", "success")] }),
  )

  expect(seen).toEqual([[], ["CiFailing"], [], ["CiFinished"], []])
})

test("an optional check that fails or stays pending does not hold or fail CI", async () => {
  const seen = await observe(
    facts({ checks: [check("required", "pending"), check("optional", "pending", false)] }),
    facts({ checks: [check("required", "success"), check("optional", "failure", false)] }),
  )

  expect(seen).toEqual([[], ["CiFinished"]])
})

test("an optional check that outlasts CI is named when CI ends, and told again when it ends", async () => {
  const checks = (optional: Check["state"]) => [check("required", "success"), check("optional", optional, false)]

  const seen = await observe(
    facts({ checks: [check("required", "pending"), check("optional", "pending", false)] }),
    facts({ checks: checks("pending") }),
    facts({ checks: checks("pending") }),
    facts({ checks: checks("failure") }),
  )

  expect(seen).toEqual([[], ["CiFinished"], [], ["ChecksSettled"]])

  expect(await toldEach(
    facts({ checks: [check("required", "pending"), check("optional", "pending", false)] }),
    facts({ checks: checks("pending") }),
    facts({ checks: checks("failure") }),
  )).toEqual([
    "CI passed on aaa. Checks it does not require still run: optional.",
    "The checks CI does not require ended on aaa, and these failed: optional.",
  ])
})

test("CI's end on a head says when no code review started on it, once an earlier head had one", async () => {
  const told = await toldEach(
    facts({ head: "aaa", checks: [check("ci", "pending")] }),
    facts({ head: "aaa", checks: [check("ci", "success")] }),
    facts({ head: "aaa", checks: [check("ci", "success"), check("Claude Code Review", "success", false, true)] }),
    facts({ head: "bbb", checks: [check("ci", "pending")] }),
    facts({ head: "bbb", checks: [check("ci", "success")] }),
  )

  expect(told).toEqual([
    "CI passed on aaa.",
    "Code review finished on aaa: Claude Code Review passed.",
    "The head moved to bbb.",
    "CI passed on bbb. No code review has started on this head, though one ran on an earlier head.",
  ])
})

test("a push starts CI over, so the new head can report a failure again", async () => {
  const seen = await observe(
    facts({ head: "aaa", checks: [check("a", "failure")] }),
    facts({ head: "bbb", checks: [check("a", "pending")] }),
    facts({ head: "bbb", checks: [check("a", "failure")] }),
  )

  expect(seen).toEqual([[], ["HeadMoved"], ["CiFinished"]])
})

test("a head with no checks does not report that CI passed, and reports it once its checks end", async () => {
  const seen = await observe(
    facts({ head: "aaa" }),
    facts({ head: "bbb" }),
    facts({ head: "bbb", checks: [check("a", "pending")] }),
    facts({ head: "bbb", checks: [check("a", "success")] }),
  )

  expect(seen).toEqual([[], ["HeadMoved"], [], ["CiFinished"]])
})

test("my own review and thread are not changes, and another person's are", async () => {
  const seen = await observe(
    facts(),
    facts({
      reviews: [
        { id: "r1", author: "me", state: "commented" },
        { id: "r2", author: "reviewer", state: "changes_requested" },
      ],
      threads: [
        { id: "t1", resolved: false, author: "me", lastAuthor: "me" },
        { id: "t2", resolved: false, author: "reviewer", lastAuthor: "reviewer" },
      ],
    }),
  )

  expect(seen).toEqual([[], ["ReviewSubmitted", "ThreadOpened"]])
})

test("leaving the merge queue without merging is reported, and merging is reported once", async () => {
  const seen = await observe(
    facts(),
    facts({ queued: true }),
    facts({ queued: false }),
    facts({ queued: true }),
    facts({ state: "merged" }),
    facts({ state: "merged" }),
  )

  expect(seen).toEqual([[], ["Queued"], ["Dequeued"], ["Queued"], ["Merged"], []])
})

test("a read that repeats the one before is recognised, and a read that differs in one check is not", async () => {
  const seen = facts({ checks: [check("a", "pending")], reviews: [{ id: "r1", author: "reviewer", state: "approved" }] })

  const state = await Effect.runPromise(
    Machine.replay(pullRequestMachine, [
      PullRequestEvent.Attached({
        subscriber: { task: TaskId.make("tsk_1"), session: SessionId.make("ses_1"), relation: "owns" },
      }),
      PullRequestEvent.Observed({ facts: seen }),
    ]),
  )

  // The same read again, as a fresh value and not the same object.
  expect(repeats(state, facts({ checks: [check("a", "pending")], reviews: [{ id: "r1", author: "reviewer", state: "approved" }] }))).toBe(true)
  expect(repeats(state, { ...seen, checks: [check("a", "success")] })).toBe(false)
  expect(repeats(PullRequestState.Unseen({ subscribers: [] }), seen)).toBe(false)
})

test("a check that runs again on the same head reports nothing, unless it changes how CI ended", async () => {
  const seen = await observe(
    facts({ checks: [check("a", "pending"), check("b", "pending")] }),
    facts({ checks: [check("a", "success"), check("b", "success")] }),
    facts({ checks: [check("a", "success"), check("b", "pending")] }),
    facts({ checks: [check("a", "success"), check("b", "success")] }),
    facts({ checks: [check("a", "success"), check("b", "pending")] }),
    facts({ checks: [check("a", "success"), check("b", "failure")] }),
  )

  expect(seen).toEqual([[], ["CiFinished"], [], [], [], ["CiFinished"]])
})

test("a head's code review is told once, when its last review check ends, however often a review runs again", async () => {
  const ci = check("ci", "success")
  const claude = (state: Check["state"]) => check("Claude Code Review", state, false, true)
  const bugbot = (state: Check["state"]) => check("Cursor Bugbot", state, false, true)

  const seen = await observe(
    facts({ checks: [ci, claude("pending"), bugbot("pending")] }),
    facts({ checks: [ci, claude("success"), bugbot("pending")] }),
    facts({ checks: [ci, claude("success"), bugbot("success")] }),
    facts({ checks: [ci, claude("pending"), bugbot("success")] }),
    facts({ checks: [ci, claude("success"), bugbot("success")] }),
    facts({ head: "bbb", checks: [ci, claude("success"), bugbot("failure")] }),
  )

  expect(seen).toEqual([[], [], ["CodeReviewFinished"], [], [], ["HeadMoved", "CiFinished", "CodeReviewFinished"]])
})

test("a conflict is told once while GitHub recomputes mergeability between reads", async () => {
  const seen = await observe(
    facts({ mergeable: "mergeable" }),
    facts({ mergeable: "conflicting" }),
    facts({ mergeable: "unknown" }),
    facts({ mergeable: "conflicting" }),
    facts({ mergeable: "unknown" }),
    facts({ mergeable: "conflicting" }),
  )

  expect(seen).toEqual([[], ["Conflicting"], [], [], [], []])
})

test("a failed check is told with what it says of itself, quoted", async () => {
  const told = await Effect.runPromise(
    Effect.gen(function* () {
      const first: PullRequestState = yield* Machine.replay(pullRequestMachine, [PullRequestEvent.Observed({ facts: facts({ checks: [check("ci", "pending")] }) })], {
        from: PullRequestState.Unseen({ subscribers: [] }),
      })

      const failed = facts({ checks: [check("ci", "failure", true, false, "2 of 6 lanes failed: `bazel`, js-checks"), check("lint", "failure")] })
      const next: PullRequestState = yield* Machine.replay(pullRequestMachine, [PullRequestEvent.Observed({ facts: failed })], { from: first })

      return changes(first, next).map(describe)
    }),
  )

  expect(told).toEqual(["CI finished on aaa with failing required checks: ci (`2 of 6 lanes failed: 'bazel', js-checks`), lint."])
})

test("a review tool's comment is told once, whoever posted it", async () => {
  const dragonfly = { id: "c1", author: "me", kind: "Dragonfly review" }
  const seen = await observe(facts(), facts({ reviewComments: [dragonfly] }), facts({ reviewComments: [dragonfly] }))

  expect(seen).toEqual([[], ["ReviewCommentPosted"], []])
})

test("a review tool's comments are not told when the stored state predates them", async () => {
  const comment = { id: "c1", author: "me", kind: "Dragonfly review" }

  const told = await Effect.runPromise(
    Effect.gen(function* () {
      const seen: PullRequestState = yield* Machine.replay(pullRequestMachine, [PullRequestEvent.Observed({ facts: facts() })], {
        from: PullRequestState.Unseen({ subscribers: [] }),
      })

      const stored = PullRequestState.$is("Open")(seen) ? PullRequestState.Open({ ...seen, reviewComments: null }) : seen

      const next: PullRequestState = yield* Machine.replay(pullRequestMachine, [PullRequestEvent.Observed({ facts: facts({ reviewComments: [comment] }) })], {
        from: stored,
      })

      return changes(stored, next)
    }),
  )

  expect(told).toEqual([])
})
