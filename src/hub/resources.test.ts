import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionId } from "../protocol/ids.ts"
import type { IncidentFacts } from "../protocol/incident.ts"
import type { LinearIssueFacts } from "../protocol/linear.ts"
import type { Check, PullRequestFacts } from "../protocol/pull-request.ts"
import { ResourceFacts, ResourceRef } from "../protocol/resource.ts"
import { SessionFact, SessionOrigin } from "../protocol/session.ts"
import * as Delegation from "./delegation.ts"
import * as Index from "./index-store.ts"
import * as Resources from "./resources.ts"
import * as Tasks from "./tasks.ts"
import * as TestHub from "./test-hub.ts"
import { WakePolicy } from "./wake-policy.ts"
import * as Wakes from "./wakes.ts"

const run = <A, E>(program: Effect.Effect<A, E, TestHub.Services>, wake?: WakePolicy) =>
  Effect.runPromise(program.pipe(Effect.provide(TestHub.layer(wake))))

const ref = ResourceRef.cases.PullRequest.make({ owner: "o", repo: "r", number: 1 })
const session = SessionId.make("ses_1")

const facts = (over: Partial<PullRequestFacts> = {}): ResourceFacts =>
  ResourceFacts.cases.PullRequest.make({ facts: { ...pullRequest, ...over } })

const pullRequest: PullRequestFacts = {
  ref: { owner: "o", repo: "r", number: 1 },
  title: "A change",
  state: "open",
  draft: false,
  head: "aaaaaaaaaaaa",
  mergeCommit: null,
  mergeable: "mergeable",
  reviewDecision: null,
  queued: false,
  checks: [],
  threads: [],
  reviews: [],
  reviewComments: [],
  viewer: "me",
}

const check = (name: string, state: Check["state"]): Check => ({ name, state, required: true, review: false, summary: null })

/** A session the hub knows, with `title` as the title of its task, and a resource in its own system. */
const setUp = (title = "Speed up the build", published: ResourceFacts = facts()) =>
  Effect.gen(function* () {
    const tasks = yield* Tasks.Service
    const outside = yield* TestHub.Control

    yield* tasks.observe([
      SessionFact.cases.Opened.make({
        session,
        title,
        origin: SessionOrigin.cases.Root.make({}),
        running: false,
        subagents: [],
        questions: [],
      }),
    ])
    yield* outside.publish(published)

    return { tasks, outside, pullRequests: yield* Resources.Service, wakes: yield* Wakes.Service }
  })

test("a wake-up OpenCode refuses stays queued, and the next delivery sends it once", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests, wakes: messages, outside } = yield* setUp("Speed up the build", facts({ checks: [check("build", "pending")] }))
      yield* pullRequests.register(session, ref, "owns")

      yield* outside.refuseWakes(true)
      const observed = yield* pullRequests.observe(facts({ checks: [check("build", "failure")] }))
      expect(observed).toEqual({ changes: ["CiFinished"], woke: 0 })

      yield* outside.refuseWakes(false)
      expect(yield* messages.deliverPending).toBe(1)
      expect(yield* messages.deliverPending).toBe(0)

      const wakes = yield* outside.wakes
      expect(wakes.map((wake) => wake.session)).toEqual([session])
      expect(wakes[0]?.text).toContain("Ratchet: pull request o/r#1 changed.")
      expect(wakes[0]?.text).toContain("CI finished on aaaaaaa with failing required checks: build.")
      expect(wakes[0]?.text).toContain('It belongs to your task "Speed up the build".')
    }),
  ))

test("a task that waits on a pull request hears its merge and not its CI or reviews", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests } = yield* setUp("Speed up the build", facts({ checks: [check("build", "pending")] }))
      yield* pullRequests.register(session, ref, "waits_on")

      const noisy = yield* pullRequests.observe(
        facts({
          checks: [check("build", "failure")],
          reviews: [{ id: "r1", author: "reviewer", state: "changes_requested" }],
        }),
      )

      expect(noisy).toEqual({ changes: ["CiFinished", "ReviewSubmitted"], woke: 0 })
      expect(yield* pullRequests.observe(facts({ state: "merged" }))).toEqual({ changes: ["Merged"], woke: 1 })
    }),
  ))

test("a session the policy does not let Ratchet wake gets no wake-up, and is told so when it registers", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests, wakes: messages, outside } = yield* setUp()
      expect((yield* pullRequests.register(session, ref, "owns")).wakes).toBe(false)

      expect(yield* pullRequests.observe(facts({ state: "merged" }))).toEqual({ changes: ["Merged"], woke: 0 })
      expect(yield* messages.deliverPending).toBe(0)
      expect(yield* outside.wakes).toEqual([])
    }),
    WakePolicy.cases.Nobody.make({}),
  ))

test("reporting that a pull request waits on me puts its task in front of me, until it merges", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests, tasks, outside } = yield* setUp()
      yield* pullRequests.register(session, ref, "owns")
      expect((yield* tasks.current(session)).state).toBe("Idle")

      yield* pullRequests.setStatus(session, ref, "waiting-user", "Please merge.")
      expect((yield* tasks.current(session)).state).toBe("NeedsMe")

      // OpenCode refuses the wake-up, and the task still learns that the pull request ended.
      yield* outside.refuseWakes(true)
      yield* pullRequests.observe(facts({ state: "merged" }))
      expect((yield* tasks.current(session)).state).toBe("Idle")
    }),
  ))

test("a status for a pull request no task of the session follows is refused", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests } = yield* setUp()
      const refused = yield* Effect.flip(pullRequests.setStatus(session, ref, "ready", "Nothing left."))

      expect(refused._tag).toBe("NotRegistered")
    }),
  ))

test("a pull request GitHub does not have is refused and not followed", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests } = yield* setUp()
      const other = ResourceRef.cases.PullRequest.make({ owner: "o", repo: "r", number: 2 })
      const missing = yield* Effect.flip(pullRequests.register(session, other, "owns"))

      expect(missing._tag).toBe("ResourceNotFound")
      expect((yield* pullRequests.list(session)).resources).toEqual([])
      expect(yield* Effect.flatMap(Index.Service, (index) => index.resources("all"))).toEqual([])
    }),
  ))

test("a session that started another task still reports on the pull request of its earlier task", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests, tasks } = yield* setUp()
      const first = yield* pullRequests.register(session, ref, "owns")
      const started = yield* tasks.start(session, "Something else", "sibling")
      expect(started.task.id).not.toBe(first.task)

      expect((yield* pullRequests.setStatus(session, ref, "waiting-ci", "Checks run.")).task).toBe(first.task)
      // Registering again does not attach it to the new task as well.
      expect((yield* pullRequests.register(session, ref, "owns")).task).toBe(first.task)

      const following = yield* pullRequests.list(session)
      expect(following.task).toBe(started.task.id)
      expect(following.resources.map(({ task, status }) => ({ task, status }))).toEqual([
        { task: first.task, status: "waiting-ci" },
      ])
      // Someone still follows it and it can change, so it is read again.
      expect(yield* pullRequests.watched).toEqual([ref])
    }),
  ))

test("a wake-up for an earlier task says the session now works on another one", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests, tasks, outside } = yield* setUp("Speed up the build")
      yield* pullRequests.register(session, ref, "owns")
      yield* tasks.start(session, "Something else", "child")
      yield* pullRequests.observe(facts({ state: "merged" }))

      const [wake] = yield* outside.wakes
      expect(wake?.text).toContain('It belongs to "Speed up the build", a task you worked on before the one you work on now.')
    }),
  ))

const issueRef = ResourceRef.cases.LinearIssue.make({ identifier: "DX-1" })

const issue = (over: Partial<LinearIssueFacts> = {}): ResourceFacts =>
  ResourceFacts.cases.LinearIssue.make({
    facts: {
      ref: { identifier: "DX-1" },
      title: "Move the export",
      url: "https://linear.app/lovable/issue/DX-1",
      state: { name: "In Progress", type: "started" },
      assignee: { id: "u-me", name: "me" },
      comments: [],
      viewer: { id: "u-me", name: "me" },
      ...over,
    },
  })

test("a move on the board reaches the owner of a Linear issue without a turn, and another person's comment is screened", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, outside } = yield* setUp("Move the export", issue())
      yield* resources.register(session, issueRef, "owns")

      const quiet = yield* resources.observe(
        issue({ state: { name: "In Review", type: "started" }, comments: [{ id: "c1", author: "me" }] }),
      )

      expect(quiet).toEqual({ changes: ["StateChanged"], woke: 1 })

      const heard = yield* resources.observe(
        issue({
          state: { name: "In Review", type: "started" },
          comments: [
            { id: "c1", author: "me" },
            { id: "c2", author: "Jifeng" },
          ],
        }),
      )

      expect(heard).toEqual({ changes: ["Commented"], woke: 1 })
      const [moved, commented] = yield* outside.wakes
      expect([moved?.resume, moved?.screen]).toEqual([false, false])
      expect([commented?.resume, commented?.screen]).toEqual([true, true])
      expect(commented?.text).toContain("Ratchet: Linear issue DX-1 changed.")
      expect(commented?.text).toContain("- Jifeng commented.")
    }),
  ))

test("one task at most owns a Linear issue, and a second one may still wait on it", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, tasks } = yield* setUp("Move the export", issue())
      const other = SessionId.make("ses_2")

      yield* tasks.observe([
        SessionFact.cases.Opened.make({
          session: other,
          title: "Another",
          origin: SessionOrigin.cases.Root.make({}),
          running: false,
          subagents: [],
          questions: [],
        }),
      ])

      const owner = yield* resources.register(session, issueRef, "owns")
      const refused = yield* Effect.flip(resources.register(other, issueRef, "owns"))
      expect(refused).toBeInstanceOf(Resources.AlreadyOwned)
      expect(refused.message).toContain(owner.task)
      // The refused task follows nothing.
      expect((yield* resources.list(other)).resources).toEqual([])

      yield* resources.register(other, issueRef, "waits_on")
      const done = yield* resources.observe(issue({ state: { name: "Done", type: "completed" } }))
      expect(done).toEqual({ changes: ["Completed"], woke: 2 })
      expect((yield* resources.list(other)).resources).toMatchObject([{ label: "Linear issue DX-1", state: "Done", ended: "completed" }])
      // It has ended, so nothing reads it again.
      expect(yield* resources.watched).toEqual([])
    }),
  ))

const incidentRef = ResourceRef.cases.Incident.make({ number: 7 })

const incident = (over: Partial<IncidentFacts> = {}): ResourceFacts =>
  ResourceFacts.cases.Incident.make({
    facts: {
      ref: { number: 7 },
      name: "Checkout is down",
      url: "https://app.incident.io/lovable/incidents/7",
      status: { name: "Investigating", category: "live" },
      severity: "Major",
      ...over,
    },
  })

test("a task that waits on an incident hears only its end, and the board lists the incident with its status", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, outside } = yield* setUp("Ship after the incident", incident())
      yield* resources.register(session, incidentRef, "waits_on")
      expect(yield* resources.watched).toEqual([incidentRef])

      const worse = yield* resources.observe(incident({ severity: "Critical", status: { name: "Fixing", category: "live" } }))
      expect(worse).toEqual({ changes: ["StatusChanged", "SeverityChanged"], woke: 0 })

      const rows = yield* Effect.flatMap(Index.Service, (index) => index.resources("all"))
      expect(rows).toMatchObject([
        { key: "incident:7", kind: "incident", state: "Fixing", title: "Checkout is down", detail: { severity: "Critical" } },
      ])

      const over = yield* resources.observe(incident({ status: { name: "Closed", category: "closed" } }))
      expect(over).toEqual({ changes: ["Ended"], woke: 1 })
      expect((yield* outside.wakes)[0]?.text).toContain("Ratchet: incident INC-7 changed.\n- It is over: Closed.")
    }),
  ))

const commit = "ab12".repeat(10)
const buildsRef = ResourceRef.cases.CommitBuilds.make({ owner: "o", repo: "r", commit })

/** The builds of the commit, created `minutesAgo`: one in `bazel` in the state given, and one that passed. */
const builds = (state: string, minutesAgo = 1, failedJobs: ReadonlyArray<string> = []): ResourceFacts =>
  ResourceFacts.cases.CommitBuilds.make({
    facts: {
      ref: { owner: "o", repo: "r", commit },
      title: "Speed up the build (#12)",
      builds: ["bazel", "deploy"].map((pipeline) => ({
        id: `${pipeline}-1`,
        pipeline,
        number: 1,
        state: pipeline === "bazel" ? state : "passed",
        url: `https://buildkite.com/lovable/${pipeline}/builds/1`,
        commit,
        createdAt: Date.now() - minutesAgo * 60_000,
        failedJobs: pipeline === "bazel" ? failedJobs : [],
      })),
    },
  })

test("the owner of a commit's builds is woken when one fails, told what the commit is, and not woken when they settle", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, outside } = yield* setUp("Speed up the build", builds("running"))
      yield* resources.register(session, buildsRef, "owns")
      expect((yield* resources.list(session)).resources).toMatchObject([
        { label: "the builds of commit ab12ab12a", state: "1 running, 1 passed", ended: null },
      ])

      const failed = yield* resources.observe(builds("failed", 1, ["test"]))
      expect(failed).toEqual({ changes: ["BuildFailed"], woke: 1 })
      expect((yield* outside.wakes)[0]?.text).toContain(
        'Ratchet: the builds of commit ab12ab12a, "Speed up the build (#12)", changed.\n- Build bazel #1 failed in test: https://buildkite.com/lovable/bazel/builds/1',
      )

      const rows = yield* Effect.flatMap(Index.Service, (index) => index.resources("all"))
      expect(rows).toMatchObject([
        { kind: "commit_builds", state: "1 failed, 1 passed", title: "Speed up the build (#12)", detail: { failed: ["bazel"] } },
      ])

      // The same builds, read when the newest is a quarter of an hour old.
      const settled = yield* resources.observe(builds("failed", 16, ["test"]))
      expect(settled).toEqual({ changes: ["Settled"], woke: 0 })
      expect((yield* resources.list(session)).resources).toMatchObject([{ ended: "completed" }])
      expect(yield* resources.watched).toEqual([])
    }),
  ))

test("a build that failed days before the hub first read it wakes nobody", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, outside } = yield* setUp("Speed up the build", builds("running"))
      yield* resources.register(session, buildsRef, "owns")

      const old = yield* resources.observe(builds("failed", 3 * 24 * 60, ["test"]))
      expect(old).toEqual({ changes: ["Settled"], woke: 0 })
      expect(yield* outside.wakes).toEqual([])
    }),
  ))

test("the builds and the runs of a pull request's merge commit are followed by its owner once it merges, and by nobody who waits on it", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, outside, tasks } = yield* setUp()
      const waiting = SessionId.make("ses_2")

      yield* tasks.observe([
        SessionFact.cases.Opened.make({
          session: waiting,
          title: "Ship after the build is faster",
          origin: SessionOrigin.cases.Root.make({}),
          running: false,
          subagents: [],
          questions: [],
        }),
      ])
      yield* resources.register(session, ref, "owns")
      yield* resources.register(waiting, ref, "waits_on")
      yield* outside.publish(builds("running"))
      yield* outside.publish(runs("PLANNING"))

      yield* resources.observe(facts({ state: "merged", mergeCommit: commit }))
      expect((yield* resources.list(session)).resources).toMatchObject([
        { resource: "o/r#1", relation: "owns" },
        { resource: `builds:o/r@${commit}`, relation: "owns" },
        { resource: `runs:o/r@${commit}`, relation: "owns" },
      ])
      expect((yield* resources.list(waiting)).resources).toMatchObject([{ resource: "o/r#1" }])
      expect(yield* resources.watched).toEqual([buildsRef, runsRef])

      const failed = yield* resources.observe(builds("failed", 1, ["test"]))
      expect(failed).toEqual({ changes: ["BuildFailed"], woke: 1 })
      expect((yield* outside.wakes).map((wake) => [wake.session, wake.text.split("\n")[1]])).toEqual([
        [session, "- It merged."],
        [waiting, "- It merged."],
        [session, "- Build bazel #1 failed in test: https://buildkite.com/lovable/bazel/builds/1"],
      ])

      const unconfirmed = yield* resources.observe(runs("UNCONFIRMED"))
      expect(unconfirmed).toEqual({ changes: ["RunWaits"], woke: 1 })
    }),
  ))

test("a merge commit that started no build, and a pull request that was merged before anyone followed it, add nothing to follow", () =>
  run(
    Effect.gen(function* () {
      // The pull request is merged already when the session registers it, and its commit has builds.
      const { pullRequests: resources, outside } = yield* setUp("Speed up the build", facts({ state: "merged", mergeCommit: commit }))
      yield* outside.publish(builds("failed"))
      yield* resources.register(session, ref, "owns")
      expect((yield* resources.list(session)).resources).toMatchObject([{ resource: "o/r#1" }])

      // Another pull request merges while it is followed, in a repository without CI.
      const other = { owner: "o", repo: "other", number: 2 }
      const open = ResourceFacts.cases.PullRequest.make({ facts: { ...pullRequest, ref: other } })
      yield* outside.publish(open)
      yield* resources.register(session, ResourceRef.cases.PullRequest.make(other), "owns")

      const merged = yield* resources.observe(
        ResourceFacts.cases.PullRequest.make({ facts: { ...pullRequest, ref: other, state: "merged", mergeCommit: "cd34".repeat(10) } }),
      )

      expect(merged).toEqual({ changes: ["Merged"], woke: 1 })
      expect((yield* resources.list(session)).resources).toMatchObject([{ resource: "o/r#1" }, { resource: "o/other#2" }])
      expect(yield* resources.watched).toEqual([])
    }),
  ))

const runsRef = ResourceRef.cases.CommitRuns.make({ owner: "o", repo: "r", commit })

/** The runs of the commit: one on `iam` in the state given, and one on `dns` that finished. */
const runs = (state: string): ResourceFacts =>
  ResourceFacts.cases.CommitRuns.make({
    facts: {
      ref: { owner: "o", repo: "r", commit },
      title: "Give the role a binding (#12)",
      runs: ["dns", "iam"].map((stack) => ({
        id: `${stack}-1`,
        stack,
        state: stack === "iam" ? state : "FINISHED",
        needsApproval: false,
        url: `https://spacelift.test/stack/${stack}/run/${stack}-1`,
        commit,
        createdAt: Date.now() - 60_000,
        updatedAt: Date.now() - 60_000,
        delta: stack === "iam" ? { add: 2, change: 0, delete: 1 } : null,
      })),
    },
  })

test("the owner of a commit's runs is woken when one waits to be confirmed, and the board shows which stack waits", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests: resources, outside } = yield* setUp("Give the role a binding", runs("PLANNING"))
      yield* resources.register(session, runsRef, "owns")

      const waiting = yield* resources.observe(runs("UNCONFIRMED"))
      expect(waiting).toEqual({ changes: ["RunWaits"], woke: 1 })
      expect((yield* outside.wakes)[0]?.text).toContain(
        'Ratchet: the Spacelift runs of commit ab12ab12a, "Give the role a binding (#12)", changed.\n- The run on iam waits for someone to confirm it. Its plan adds 2, changes 0 and deletes 1. https://spacelift.test/stack/iam/run/iam-1',
      )

      expect((yield* resources.list(session)).resources).toMatchObject([
        { label: "the Spacelift runs of commit ab12ab12a", state: "1 waiting, 1 finished", ended: null },
      ])

      const rows = yield* Effect.flatMap(Index.Service, (index) => index.resources("all"))
      expect(rows).toMatchObject([{ kind: "commit_runs", detail: { waiting: ["iam"], failed: [] } }])
      expect(yield* resources.watched).toEqual([runsRef])
    }),
  ))

test("a pass of CI wakes a session that waits for it, and is screened for one that says it is at work", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests, outside } = yield* setUp("Speed up the build", facts({ checks: [check("build", "pending")] }))
      yield* pullRequests.register(session, ref, "owns")

      yield* pullRequests.setStatus(session, ref, "waiting-ci", "Waits for CI, then queues.")
      yield* pullRequests.observe(facts({ checks: [check("build", "success")] }))
      yield* pullRequests.setStatus(session, ref, "agent-working", "Fixing a test.")
      yield* pullRequests.observe(facts({ head: "bbbbbbbbbbbb", checks: [check("build", "pending")] }))
      yield* pullRequests.observe(facts({ head: "bbbbbbbbbbbb", checks: [check("build", "success")] }))

      const wakes = yield* outside.wakes

      expect(wakes.map((wake) => [wake.resume, wake.screen])).toEqual([
        [true, false],
        [true, true],
      ])
      expect(wakes[0]?.text).toContain('You last said of your work on it: waiting-ci, "Waits for CI, then queues."')
    }),
  ))

test("changes to several pull requests of a session in a burst reach it as one message, after they stop", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { pullRequests, wakes: messages, outside } = yield* setUp("Ship the stack", facts({ checks: [check("build", "pending")] }))
      const second = ResourceRef.cases.PullRequest.make({ owner: "o", repo: "r", number: 2 })

      const secondFacts = (over: Partial<PullRequestFacts>) =>
        ResourceFacts.cases.PullRequest.make({ facts: { ...pullRequest, ref: { owner: "o", repo: "r", number: 2 }, ...over } })

      yield* outside.publish(secondFacts({ checks: [check("build", "pending")] }))
      yield* pullRequests.register(session, ref, "owns")
      yield* pullRequests.register(session, second, "owns")

      expect((yield* pullRequests.observe(facts({ queued: true }))).woke).toBe(0)
      expect((yield* pullRequests.observe(secondFacts({ checks: [check("build", "failure")] }))).woke).toBe(0)
      expect(yield* outside.wakes).toEqual([])

      yield* Effect.sleep("300 millis")
      expect(yield* messages.deliverPending).toBe(2)

      const [one, ...rest] = yield* outside.wakes
      expect(rest).toEqual([])
      expect([one?.resume, one?.screen]).toEqual([true, false])
      expect(one?.text).toContain("Ratchet: 2 things you follow changed.")
      expect(one?.text).toContain("pull request o/r#1:\n- It entered the merge queue.")
      expect(one?.text).toContain("pull request o/r#2:\n- CI finished on aaaaaaa with failing required checks: build.")
    }).pipe(Effect.provide(TestHub.layer(undefined, { quiet: "200 millis", most: "1 minute" }))),
  ))

test("an ended resource is listed from what the task and the index hold, without waking its cell", () =>
  run(
    Effect.gen(function* () {
      const { pullRequests } = yield* setUp()
      yield* pullRequests.register(session, ref, "owns")
      yield* pullRequests.observe(facts({ state: "merged" }))

      const listed = yield* pullRequests.list(session)
      expect(listed.resources.map((row) => [row.resource, row.state, row.ended])).toEqual([["o/r#1", "Merged", "merged"]])
    }),
  ))

test("a worker's own pull request merging is a note for its orchestrator, without a turn", () =>
  run(
    Effect.gen(function* () {
      const tasks = yield* Tasks.Service
      const outside = yield* TestHub.Control
      const resources = yield* Resources.Service

      yield* tasks.observe([
        SessionFact.cases.Opened.make({
          session,
          title: "Split pkg/api",
          origin: SessionOrigin.cases.Root.make({}),
          running: false,
          subagents: [],
          questions: [],
        }),
      ])
      yield* outside.publish(facts())

      const worker = yield* Effect.flatMap(Delegation.Service, (delegation) =>
        delegation.delegate(session, "Billing routes", "Move the billing routes.", []),
      )

      yield* resources.register(worker.session, ref, "owns")
      yield* resources.observe(facts({ state: "merged" }))
      yield* Effect.flatMap(Wakes.Service, (wakes) => wakes.deliverPending)

      const told = (yield* outside.wakes).filter((wake) => wake.session === session)
      expect(told.map((wake) => wake.resume)).toEqual([false])
      expect(told[0]?.text).toContain("o/r#1 merged.")
    }),
  ))
