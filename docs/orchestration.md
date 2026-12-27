# Orchestration

How a session hands work to other sessions and follows it through Ratchet, in
place of long prompts and a timer that wakes the orchestrator to read its
workers. Agreed on 14 December 2026.

Sessions learn the workflow from the `orchestrate-tasks` skill
(`src/hub/skills/orchestrate-tasks/SKILL.md`), which the hub serves over the MCP
Skills extension. A change to the tools below changes that skill too.

## The tree

A worker's task is a child of its orchestrator's task. The link is the task tree
Ratchet already keeps. A worker starts in a fresh session by default, with no
history: forking gave each worker the orchestrator's whole context.

## Briefs

A brief is Markdown on a task, with links to its context: pull requests, Linear
issues, reports, files. A session reads every brief from the root task down to
its own with `task_brief`, so shared background is written once, in the brief of
the task above. `task_brief_set` writes the brief of the session's task or of a
child task, and raises its version; the task's other sessions are told without a
turn. Standing instructions go in the orchestrator's own brief, not in a prompt.

## Reports

A worker tells the task above where its task stands with `task_report`:
`working`, `waiting`, `blocked`, `needs-parent`, `done` or `abandoned`, a
one-sentence note and, at the end, a result of at most 2,000 characters. The
orchestrator's sessions are woken by `needs-parent`, `done` and `abandoned`, get
a note without a turn for `blocked`, and hear nothing of `working` and
`waiting`. A report's message has the shape of a resource's, so reports from
several workers in one burst reach the orchestrator as one message.

A worker that goes quiet wakes the orchestrator too: a task with a brief or a
report, idle and unchanged for 10 minutes, whose last report says `working` or
that never reported. The orchestrator hears it once for each quiet spell; the
worker's next run or report starts a new one. The hub checks every time it
delivers pending messages, which the gateway asks for every few seconds.

## Decisions up the tree

A decision goes to the task above the one that raised it, when that task's
sessions are others than the asker's: a fork, a delegated worker or a worker of
a worker. A session that only moved to a new task below its old one asks the
user, as before. The task above gets the decision's card with a turn; the
decision stays out of the inbox and does not put the asking task in `NeedsMe`.
Its sessions answer with `decision_answer`, which wakes the asker, or hand it up
with `decision_escalate` and a note, added to the brief. Each hand-up goes one
task higher. At the top it reaches the user: the inbox lists it, a coordinator
seated with `inbox_watch` hears of it, and the asking task waits on the user.

The user is not tied to one session. A decision may be answered by the task it
was raised or handed to, or by any task above that one, so the user answers in
whichever session of the tree they are talking to: one session per topic works
as well as a single coordinator.

## Delegating

`task_delegate({ title, brief, links })` makes a child task with the brief,
picks the worker's session ID in OpenCode's shape and binds it to the child
before the session exists, attaches the links Ratchet can follow (pull requests,
Linear issues) to the child as context, and starts the session with no history
in the orchestrator's directory. Its first prompt is a few lines: read the brief
with `task_brief`, report with `task_report`, ask with `decision_raise`.
`task_children` lists each worker with its state, last report, brief version,
what it follows, its open decisions and when it last changed.

## Messages

`task_message({ task, text })` sends at most 1,000 characters to the task right
above the sender's, right below it, or beside it under the same parent, and
reaches every session of it: a running one reads it in its turn, an idle one is
woken. A message comes from the session's current task: a session that moved to
a side task with `task_start` returns to the task it left with `task_switch`
before it messages as that task. Siblings find each other with `task_children`
on their orchestrator's task. The worker's first prompt is a message from
Ratchet, not a user prompt, so it does not count as the user's.

A message to a worker the user prompted within the last hour still goes: the
worker is told the user's instructions win where they disagree, and the
orchestrator's result says when the user prompted it. Messages and reports that
ask for a turn pass a guard on the receiving task: at most 5 such turns in 10
minutes, and 20 since the user last prompted the task or any task above it. Past
the guard they arrive without a turn, and the agent reads them with its next
one.

## Questions up the tree

A form or a permission request in a worker's session goes to the orchestrator,
the same way its decisions do: it does not put the worker's task in `NeedsMe` or
show in the user's inbox, and the orchestrator's sessions are woken once for it,
through the guard. The orchestrator reads it with `question_view` and answers it
with `question_answer`, which Ratchet carries to OpenCode, or leaves it to the
user with `question_escalate`, after which the worker's task needs the user and
the inbox lists the question.

## Ended work

When a resource a worker owns ends (its pull request merges or closes, its issue
is finished or cancelled), the orchestrator's sessions get a note without a
turn, gathered with whatever else reaches them.
