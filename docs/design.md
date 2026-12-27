# Ratchet design

A tree of tasks, each tied to its OpenCode sessions, with every external
resource a task touches attached to it. Tasks and resources are cells: typed
actors with a state machine, a durable inbox and an outbox. Ratchet wakes the
session or person who acts next.

The wider plan it belongs to (the coordinator session, the Desktop panel, the
backlog) is in `agent-setup/README.md` in `dotfiles-lovable`.

The first iteration runs: the session tree is mirrored into tasks. See
[Built so far](#built-so-far).

## Decided

| Topic | Decision |
| --- | --- |
| Build or reuse | Build our own, in this private repo |
| Programming model | Cloudflare Workers and Durable Objects, from the start |
| Where it runs | Local on the dev VM. Nothing on shared Lovable infra for now |
| Language | TypeScript with Effect v4. Every record is a tagged union |
| Logic | State machines with `effect-machine` |
| Unit of work | A task. Tasks form a tree. Tasks and sessions are many to many, a session works on one task at a time, and forking a session forks the task by default |
| Runtime mode | workerd through `alchemy dev`, with its local SQLite state. celld until 7 December 2026, `wrangler dev` until 8 December |
| GitHub credential | A fine-grained token to start |
| External systems | Reached only as APIs, in and out of the gateway worker, OpenCode included. No `gh`, `lov` or other local CLI. The hub worker does no outbound I/O |
| Telemetry | OpenTelemetry traces for everything, OpenCode's included, through a collector that is local and ours alone, stored in a local ClickHouse |
| How we build | One thing, iterated. No separate spikes |

## Architecture

```mermaid
flowchart LR
  subgraph out[External APIs]
    OC[OpenCode server]
    GH[GitHub API]
    WP[Webhook proxy stream]
    LN[Linear API]
    MC[Slack, incident.io]
  end
  subgraph workerd[workerd on the VM]
    subgraph hub[hub worker]
      API[fetch: MCP tools, panel RPC]
      T[Task cells]
      R[Resource cells]
      D[Decision cells]
      O[Orchestrator cell]
    end
    subgraph gw[gateway worker]
      AD[Provider adapters: read, watch, write]
      PX[MCP proxy for sessions]
    end
    IX[(Index: D1)]
  end
  COL[Local OTel collector] --> CH[(Local ClickHouse)]
  OC -- session events --> AD
  WP -- frames --> AD
  AD -- facts --> T
  AD -- facts --> R
  R -- changes --> T
  T -- wake, fork, metadata --> AD
  R -- read, watch --> AD
  AD --> OC
  AD --> GH
  AD -.-> LN
  AD -.-> MC
  T --> IX
  R --> IX
  OC -- tool calls --> API
  API --> T
  OC -. tool calls .-> PX
  hub --> COL
  gw --> COL
  OC --> COL
```

Dashed parts come later. Every external system is reached through the gateway,
OpenCode and GitHub included. Sessions call the hub as an MCP server on
loopback. OpenCode sends the session ID with every tool call, so a tool never
takes a session or task ID from the model.

## Tasks

| Field | Type | Rule |
| --- | --- | --- |
| Parent | Task, or none for a root | One parent. The tree has no cycles |
| Sessions | Zero or more OpenCode sessions | A session can work on several tasks over its life, on one at a time. A task without a session is a group, such as a project |
| Linear | Project, issue, or none | One to one. A Linear entity belongs to at most one task |
| Attachments | Set of resource and relation | Relation is `Owns`, `WaitsOn` or `Context` |
| State | `NeedsMe`, `Working`, `Watching`, `Idle`, later `Done` and `Archived` | One machine per task. The tag is what the board shows |

```mermaid
flowchart TD
  P[Buildbarn reliability<br/>Linear project, no session]
  A[Fix runner memory thrash<br/>DX-1766, sessions A1 and A2]
  B[Storage roller traces<br/>no ticket, session B forked from A1]
  C[Side quests<br/>no Linear, no session]
  E[Oxfmt table width<br/>no ticket, session E]
  P --> A --> B
  C --> E
```

**Fork.** OpenCode's fork copies a session's history up to a message into a new
session, which records the session it came from and the fork point in its `fork`
field. By default the task forks with it: the forked session gets a new task, a
child of the task that owns the original session. A fork I make in the desktop
app and a fork the hub makes through the API produce the same event and the same
result. The hub writes the task ID into the session's metadata, so the mapping
is stored on both sides.

**Current task.** A session has one current task. What it does is recorded
against that task: a PR it registers, a decision it raises, a resource it
attaches. When a session starts on something else, its current task changes and
the hub records the span of messages each task covered. So a session that did
three things holds three tasks, and each task knows which part of the session
was its own.

**Toward one task per session.** A session holding several tasks is the case to
shrink. A session changes its current task with a tool. It also has a tool to
fork, and instructions to fork when a significant task can be done separately.
The orchestrator forks too, on its own: when a session's current task changes,
it can fork the session at that message, so the new task continues in a session
of its own. A wake-up names the task it belongs to. When it arrives for a task
that is not the session's current one, that is a second point to fork.

**Correcting a link.** The automatic links are sometimes wrong: a fork made to
try another approach to the same task gets a new task by default, or a session
is filed under the wrong project. Changing a session's current task, or which
task a span belongs to, fixes that.

Compaction keeps the same session and changes nothing here.

**Linear.** A project maps to a group task, an issue to a task, a sub-issue to a
child task. A fork starts with no Linear entity. Creating one stays a proposal,
as decided for all new issues.

**Subagent sessions** are the ones with a `parentID`. They never start a task. A
running subagent is recorded on the task of the main session it works for,
however deep it nests, with a kind: `working`, or `watching` for one that
monitors something and does no work on the task. The hub sees a subagent start
and stop. Only the owning session knows what it is for, so the session declares
the kind with a tool. Long implementation work is meant to happen in main
sessions that the orchestrator manages, so subagents get this lighter record and
no task of their own.

**What the state says.** The tag is derived from the task's details, in this
order: an open question form or permission request makes it `NeedsMe`, a running
main session or a working subagent makes it `Working`, a subagent that only
watches makes it `Watching`, and otherwise it is `Idle`. A question wins over
running work, so a task whose subagent runs while the main agent waits on me
reads `NeedsMe`.

## Resources

Every external thing is a resource cell, keyed by a canonical reference. The
cell holds the latest known facts, the tasks attached to it and their relation,
and for an exclusive kind its one owner. Attaching subscribes the task to the
resource's changes.

| Kind | Key | Facts arrive by | Read by | Exclusive |
| --- | --- | --- | --- | --- |
| Pull request | repo and number | Webhook proxy frame, then a read | Gateway | No |
| Linear issue | its identifier, such as DX-1550 | Polling | Gateway | One task owns it; others may wait on it |
| Slack thread or DM | channel and timestamp | Polling | Gateway | No |
| incident.io incident | the number of its reference | Polling | Gateway | No |
| Other link | URL | Nothing | Nothing | No |

Uniqueness needs no lock: the resource cell handles one message at a time, so it
refuses a second owner itself.

## From GitHub frames to wake-ups

One push to a PR in the monorepo produces about a hundred frames: each of some
46 checks starts and finishes, bots post and edit comments, and the session's
own replies appear under my login. A wake-up costs a model turn, so most of this
must not wake anything. Three layers reduce it, and none is a free-form filter.

| Layer | Turns | Into | How |
| --- | --- | --- | --- |
| GitHub adapter | Frames | Facts: a snapshot of head, checks, reviews and threads | A read after a frame, with a short debounce. No judgement. A frame for a passed check needs no read |
| PR resource cell | Fact snapshots | Typed changes | A state machine. CI per head goes `Absent` (no check has reported), `Running`, `Failing`, `Finished`, so it emits at most two changes per head: the first failure and the end |
| Subscription | Changes | Wake-ups | A change that a task can act on becomes a message in the task's outbox, naming the task. The hub hands it to the gateway, which admits it to the session as a synthetic message, and the message leaves the outbox once OpenCode has it. Each wake-up has one message ID, derived from its queue time and a hash, so a retry adds no second message. `WAKE_SESSIONS` limits which sessions are woken |

| Change | Wakes an owner | Note |
| --- | --- | --- |
| First required check fails on a head | Yes | Later failures on the same head wait for the end |
| CI ends on a head | Yes | With the checks that failed, the checks it does not require that still run or failed, and whether no code review started on a head after an earlier one had one |
| The checks CI does not require end after CI did | Yes | Only when the end of CI named them as still running |
| A person submits a review or opens a thread | Yes | |
| A bot opens a thread with a finding | Yes | |
| A thread is resolved | No | Sent with the next wake-up |
| Bot boilerplate, an edited bot summary, a comment a newer one replaced | No | Sent with the next wake-up, or dropped |
| The session's own reply | No | Posted under my login, recognised by its footer |
| My own comment | Yes | It is how I steer a session from GitHub |
| Merge conflict, removed from the merge queue | Yes | |
| Merged or closed | Yes | Also wakes tasks that wait on it |

The CI rows are mechanical and cover most frames. The comment rows are
heuristics about authors and text. `lov pr watch` has tuned such rules in Go
(`go/cli/internal/commands/pr` in the monorepo), which can't be imported here.
Start with the CI machine and a short list of bot authors, measure wake-ups per
PR from the traces, and add a comment rule when the traces show its noise.

## Cells

| Cell | One per | Machine | Wakes on |
| --- | --- | --- | --- |
| Task | Task | Lifecycle above | Session events, changes to attached resources, answers |
| Resource | External thing | Per kind, such as `Open(head, ci, review)`, `Merged`, `Closed` | Frames, its polling alarm, attach and detach |
| Decision | Question raised | `Open`, `Answered`, `Relayed`, `Stood`, `Superseded`, `Withdrawn`. Proposed in [reports-and-decisions.md](reports-and-decisions.md) | My answer, the task's end |
| Orchestrator | Me | `Quiet`, `HasWork` | Stalls, tasks to group, defaults that fired |

The index is a read model in D1, written from cell events. The panel and the
orchestrator query it. No query fans out over cells.

## APIs in and out

| System | In | Out | Credential |
| --- | --- | --- | --- |
| OpenCode | Event stream | HTTP API on loopback: wake a session, fork, set metadata | The local service's credential |
| GitHub | Webhook proxy stream | REST and GraphQL | A token from the settings. GitHub's sign-in takes no client that registers itself, so OAuth there needs an app of its own |
| Webhook proxy | Its stream | OAuth at `lovable.dev/oauth`, then `watch_events` or the direct stream URL | One OAuth grant with a refresh token |
| Linear, incident.io, Buildkite | Polling | Their MCP servers over HTTP | An OAuth sign-in each, renewed by the gateway |
| Spacelift | Polling | Its GraphQL API | An OAuth sign-in, renewed by the gateway |
| Slack | Polling | Its MCP server over HTTP | OAuth |

The proxy accepts a bearer token whose audience names the app, which an OAuth
token for its MCP resource does. Read from its source, not tested.

## The gateway

A second worker that holds every outside connection and credential. It has one
adapter per provider, and each adapter offers the same three operations: read a
resource, watch a set of resources, and write. Whether an adapter calls a REST
API, a GraphQL API or the provider's MCP server is private to it. The hub knows
typed references and facts, holds no credential and makes no outbound call, so
it can be tested against a fake gateway.

Watching differs per provider only inside the adapter: the OpenCode adapter
holds its event stream, the GitHub adapter holds the webhook proxy stream and
reads after a frame, and the others poll. An adapter that holds a stream is a
Durable Object in the gateway, with an alarm that reconnects it.

The one inbound path that skips the gateway is a session calling the hub's own
MCP tools.

Later the gateway can also be the MCP proxy sessions use for these providers.
That would let the hub attach a resource when a session first touches it and
apply policy to writes. It also makes the gateway a single point of failure for
session tools, so that step waits until the gateway has run for a while.

## Runtime

- `@effect/platform-cloudflare` has a Wrangler path: a worker re-exports four
  Durable Object classes, binds them by class name, and Effect Cluster entities
  then run one per object. Ratchet uses it, with the bindings in
  `alchemy.run.ts`. Marked experimental, added in 4.1.3.
- `effect-machine/cluster` turns a machine into an entity with typed `send`,
  `ask` and `watch`, and journals each event.
- The same package has a persisted queue and a workflow engine on Durable
  Objects, for the outbox and for timers.
- Ratchet runs in workerd under `alchemy dev`, which keeps one SQLite file for
  each Durable Object in `.alchemy/local`, and D1 in a SQLite file beside them.
  Alchemy declares the classes through Cloudflare's `exports` map, so there is
  no migration list to keep. Its state is on disk (`localState`) and no resource
  is created in a Cloudflare account. Ratchet ran on celld until 7 December
  2026. celld's local store kept every write's history: it reached 3.3 GB and
  190,112 history files for about 3,000 objects, a cell read took 30 to 75
  seconds, a restart took minutes, and a cell could not be deleted.
  workerd keeps no history beside an object's file.
- D1 comes from Alchemy's local runtime, not from workerd itself.
- `@opencode/plugin` pins `effect` 4.1.0 and the cells need 4.1.4 or later. The
  Desktop panel's plugin calls the hub over HTTP and shares only schemas.

## Telemetry

One OpenTelemetry Collector on the VM, started by Nix, receiving OTLP on
loopback from two senders: the cells (`effect/observability`) and OpenCode (the
standard `OTEL_EXPORTER_OTLP_*` variables, which its binary references;
undocumented and untested). Cluster envelopes carry trace and span IDs, so one
trace follows an event across cells. The collector writes to a ClickHouse on the
VM, so a session can query traces with SQL.

## First iteration

Mirror the session tree. The gateway's OpenCode adapter holds the event stream
and sends session facts to the hub. The hub makes a task for each session and a
child task for each fork, tracks `Active` and `Waiting` from execution events,
writes the task ID into session metadata, survives a restart, answers one query
that returns the tree, and traces all of it to the local collector. This touches
the runtime, both workers and the binding between them, the cluster classes,
`effect-machine`, an outbound stream, OpenCode's API and telemetry, and no other
provider. The second iteration adds the GitHub adapter.

## Built so far

| Piece | State |
| --- | --- |
| Task and session cells | Each is an `effect-machine` machine run as an Effect Cluster entity, one Durable Object each, in workerd |
| Task state | `NeedsMe`, `Working`, `Watching` or `Idle`, from running sessions, running subagents, and open forms and permission requests |
| Cell persistence | `src/hub/persistence.ts` keeps each machine's journal in its own object's SQLite, and folds it into a snapshot past 50 events on a wake or 200 on an append |
| Gateway OpenCode adapter | One Durable Object holds the event stream, subscribed to lifecycle, form and permission events only. An alarm reconnects it after a restart. Each connect starts with a snapshot of all sessions |
| Session tree | A task per root session, a child task per fork |
| Session metadata | The gateway writes `ratchet.task` into each session's metadata, once, least recently updated first |
| Index | D1 table written after each task change. `GET /tree` returns the forest |
| Session tools | The hub serves MCP at `/mcp` with Effect's `McpServer`, request-scoped, over the 2026-07-28 protocol. Task tools: `task_current`, `task_start`, `task_switch`, `task_fork`, `subagent_declare`. Pull request tools: `pr_register`, `pr_set_status`, `pr_list`, `pr_unregister`. A tool takes the calling session from the request metadata OpenCode sends |
| Pull requests | A session attaches a pull request to its task with a relation: `owns`, `waits_on` or `context`. A `PullRequest` cell holds what GitHub last said and which tasks follow it. `src/hub/pull-request.ts` turns two observations into typed changes, with CI reporting at most its first failure and its end per head. A pull request stays with its task when the session starts another one: a session remembers its earlier tasks, and the `pr_*` tools look through all of them |
| GitHub adapter | `src/gateway/github.ts` reads a pull request in one GraphQL call, with a classic token. A Durable Object reads every followed, open pull request once a minute. A check run that GitHub Actions cancelled (a newer push or a duplicate event superseded it) counts as pending, not failed. The checks that wait for approvals (`APPROVAL_CHECKS`, the merge gates by default) are left out of CI: an approval is told as a review. A failed check carries its own one-line summary, such as which Buildkite lanes failed, quoted in the wake-up. A review tool that posts its review as a comment, such as Dragonfly, is recognised by the Markdown heading the comment opens with (`REVIEW_COMMENTS`), and its owner acts on it |
| Webhook proxy stream | The gateway listens to the webhook proxy for the watched pull requests of `lovablelabs/lovable`, with the token of its sign-in. `src/gateway/webhook-proxy.ts` is one connection, as typed frames. `src/gateway/live-reads.ts` holds a stream per 20 pull requests, opens it again at once when the proxy ends it, opens it again when the watched pull requests change, and takes it up after the last frame it heard. A frame has its pull request read from GitHub five seconds later. A check that passed has it read 45 seconds later, because it matters only when it is the last one. A gap has every pull request of the stream read. The minute's reading goes on for everything the proxy does not cover, and reads a covered pull request every third minute: a commit status names no pull request, and a frame can be missed. `GET /gateway/webhooks` says which pull requests are covered and what stops the listening |
| Wake-ups | A change that a task can act on becomes a message in the task's outbox. The hub hands it to the gateway, which admits it to the session as a synthetic message, and the message leaves the outbox once OpenCode has it. `WAKE_SESSIONS` limits which sessions are woken, and is empty by default |
| Work status | `pr_set_status` records what a session says about its work on a pull request. `waiting-user` turns the task to `NeedsMe`, until the pull request merges or closes: an attachment records how its resource ended, and its status no longer counts after that |
| Checks | oxlint with the vendored anti-slop rules, rumdl, `tsc` and the tests, run by lefthook before each commit. The standards are the skills in `.agents/skills` |
| Structure | Each half is domain modules, application services, ports and adapters, wired as Effect layers at its composition roots. Failures are tagged errors, IDs are branded types, and secrets are redacted values. `AGENTS.md` has the table of which file is which |
| Deploy | The service runs from its own checkout. `scripts/deploy.sh` moves it to `origin/main` after the checks pass |
| Sign-ins | The gateway signs in to a system with OAuth, as an MCP client does: it asks the system where its sign-in server is, registers itself there as a client, and sends me to a browser once. `src/gateway/grant.ts` is the grant, and one Durable Object per system holds it and renews its token, so a refresh token that the system honours once is never used twice. The systems are the webhook proxy, Linear and incident.io. `GET /gateway/sign-ins` says where each stands |
| Linear issues and incidents | A task follows a Linear issue or an incident.io incident the way it follows a pull request: a cell per resource, an observation read by the gateway once a minute, typed changes, wake-ups by relation. `resource_register` takes an address or a short name. The gateway reads both through their MCP servers, signed in as me, and holds no key for either. Until someone signs in, reads of that kind fail and nothing else does. Read against stand-ins only so far: the real servers need the sign-ins |
| Builds of a commit | A fourth kind of resource: the Buildkite builds that carry a merge commit on its branch, under `builds:owner/repo@hash`. `main` gets several commits in one push and only the last is built, and a pipeline skips a build while a newer one waits. So `src/gateway/commit-builds.ts` asks GitHub for the commits that followed the merge commit, walks them oldest first, and takes for each pipeline the first build that was not skipped or canceled. The pipelines are those that the push which brought the commit started. Builds on a schedule and the merge queue's are left out. The cell compares two observations pipeline by pipeline, reports a pipeline's first failed job and a pass after a failure, and settles once every build has been over for a quarter of an hour, or after a day. When a pull request merges while a task follows it, the hub has every task that owns it follow the builds of its merge commit, so the session that merged a change hears when a build that carries it fails. A commit that no build carries adds nothing |
| Build by address | `GET /builds?url=<address>` reads one Buildkite build through the gateway's Buildkite sign-in for use by clients that render build details. It accepts only the configured organization and adds failed step keys or names for a failing or failed build. It stores nothing and starts no polling |
| Runs of a commit | A fifth kind of resource: the Spacelift runs that carry a merge commit, under `runs:owner/repo@hash`. A push starts a run on every stack it touches, for the push's last commit, so the runs at a commit hold other people's changes. The stacks that planned the pull request before it merged are the ones its change touches: `src/gateway/commit-runs.ts` asks GitHub for the pull request's commits and Spacelift for the stacks with a proposed run of one of them, and takes for each the first tracked run that was not skipped, on the merge commit or a later one. `src/gateway/spacelift.ts` calls Spacelift's GraphQL API with an OAuth sign-in of the `graphql:read` scope. The cell reports a run that waits for someone to confirm it or for an approval, a run that failed or was discarded, and its finishing after that. The runs settle a quarter of an hour after the last of them ended, or after a week |
| Decisions and the inbox | A session asks me to choose with `decision_raise`: two to four options, a recommended one, and whether it can be undone. A `Decision` cell holds it until I answer it, the session withdraws it, or a newer one supersedes it. A choice that can be undone does not stop the session; one that cannot puts the task in `NeedsMe`. I answer in the session that asked, or in the coordinator's session, which `inbox_watch` seats and which hears of every decision through a message that starts no turn and carries the decision as a card. `GET /inbox` lists what waits on me as JSON, and `POST /decisions/<id>/answer` answers. An answer other than the option the session already acts on is a wake-up in the task's outbox. `src/hub/wakes.ts` queues and delivers every wake-up. See [reports-and-decisions.md](reports-and-decisions.md) |
| Which wake-ups start a turn | An agent writes text in every turn, so a session stays quiet only when no turn starts. Each change asks `act`, `screen` or `note` of a session (`src/hub/attention.ts`): a failure, a conflict, the end of every code review check on a head (Claude Code Review and Cursor Bugbot, `CODE_REVIEW_CHECKS`), a code review with comments or a request for changes, a new review thread, a merge, passed checks for a session not at work on the pull request, or an unexpected end acts; passed checks for a session at work, approvals and Linear comments are screened, with what the session last said in `pr_set_status`; a resolved thread, a move on the board or a queue entry is noted. `src/gateway/wake-gate.ts` delivers a note, and a screened wake-up to a session in a turn, into the session's queue without a turn. A screened wake-up starts a turn only when OpenCode's decision model (`opencode/jev-1.13-free`, `POST /api/experimental/generate/decisions`) reads the session's last 14 messages and finds the change at least 50% likely to need action and under 50% likely to be known. A model that cannot answer lets the turn start. On a replay of 197 of the 2,242 wake-ups of the week to 23 November, the screen let 72 start a turn |
| Alert feeds | A sixth kind of resource: the alerts incident.io receives, for every team (`alerts:all`) or one team (`alerts:team=devex`). The gateway reads the last two hours of alerts through incident.io's MCP server once a minute, and keeps one team's by the alert's `Team` attribute, which names a team or gives its ID. The cell remembers a day of alerts. An owner acts on an alert that starts firing and notes one that resolves; the first read, and an alert first seen resolved, report nothing. In the week to 26 November incident.io received 3,117 alerts, 59 of them DevEx's. An alert older than two hours is not seen to resolve |
| Gathered wake-ups | Changes to resources reach a session as one message once none has come for 30 seconds, or after two minutes at most, sent within 10 seconds of that, grouped by resource (`src/hub/gather.ts`). A stack that enters the merge queue and leaves it is one message, where it was one per pull request: a session working on a 92-PR stack got 1,590 messages in three days, 1,538 of them in bursts. An answer to a decision is sent at once |
| Briefs | A task holds a brief: Markdown and links to its context, versioned. `task_brief` reads the briefs from the root task down, `task_brief_set` writes the session's own or a child's. `task_report` tells the task above where a worker's task stands, and wakes the orchestrator for a question or an end. See [orchestration.md](orchestration.md) |
| Tracing | Spans over OTLP to the local collector when `OTLP_URL` is set. The collector and ClickHouse are user services in `dotfiles-lovable/nix/ratchet.nix` |

Differences from the design above, found while building:

- The hub and the gateway are two entrypoints of one Worker, bound to each other
  with service bindings.
- A trace does not cross cells yet. Spans inside an entity's Durable Object
  start a new trace, and so does the hub when the gateway calls it. The trace
  context has to be passed along by hand.
- A fork starts in the directory of the session it came from. The tool's
  instructions tell the caller to have the fork make its own worktree.
- A session that changes task does not record which messages belonged to which
  task. OpenCode sends the session ID with a tool call, not the message.
- Archived and deleted sessions are not handled. Their tasks stay.
- A cell's snapshot is the only record of the events folded into it, because
  folding deletes them. So a state or an event that gains a field gives it a
  decoding default, and `src/hub/stored-state.test.ts` holds one stored shape
  for each such field. Keeping the whole journal would lift this limit.
- A second Ratchet against the same OpenCode service would write to the same
  sessions. `scripts/scratch.sh` runs a scratch Ratchet against a stand-in for
  OpenCode instead, so a change is tried end to end before the running service
  gets it.
- One pull request that could not be read stopped the reading of all the others.
  Each is now read on its own, and one that GitHub does not have is refused when
  a session registers it.
- No `ghprs` registration existed on this machine when the `pr_*` tools replaced
  those tools, so nothing was imported.
- The poller reads each pull request in full, one after the other: every minute,
  or every third minute for one the webhook proxy covers. That is 60 or 20
  GraphQL calls an hour for each pull request, against a limit of 5,000 points
  an hour.
- A frame names the event and not the check, so the gateway cannot tell the last
  passed check from the others. A pull request whose checks are passing is read
  every 45 seconds at most.
- GitHub answers the first read of a pull request with mergeability `unknown`.
  The gateway reads once more after two seconds.
- The first observation of a pull request reports no changes. A session that
  registers a pull request whose CI already failed has to read that itself, with
  `pr_list`.
- A build created, or a run last changed, more than a day before the hub reads
  it reports no failure. The hub did not read it while it followed it, so the
  failure is history.
- The index is written by the code that applies a fact, after the cell answers.
  A failed write leaves a stale row until the task changes again.
- A snapshot of 146 sessions takes about 40 seconds on a clean start, because
  each cell write waits for the local store. Later snapshots send only what
  changed.
- OpenCode's port changes when its service restarts. `scripts/dev-vars.sh`
  rewrites `.env` from the service's registration file, and a systemd path unit
  runs it when that file changes.

## Open

1. Whether a fine-grained token can read everything the adapter needs on
   `lovablelabs/lovable`: checks, review threads and the merge queue.
