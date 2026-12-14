# Orchestration

How a session hands work to other sessions and follows it through Ratchet, in
place of long prompts and a timer that wakes the orchestrator to read its
workers. Agreed with Aron on 14 December 2026.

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

## Decisions up the tree

A decision raised on a worker's task, one with a brief or a report and a task
above it, goes to the orchestrator instead of the user: its sessions get the
decision's card with a turn, and it stays out of the inbox and does not put the
worker's task in `NeedsMe`. The orchestrator answers with `decision_answer`,
which wakes the worker with the answer, or hands it up with `decision_escalate`
and a note of what it knows, added to the brief. It goes to the task above the
orchestrator when that one orchestrates too, otherwise to the user, whose
coordinator hears of it and whose inbox lists it; the worker's task then waits
on the user.

## Still to build

1. Reports from worker to orchestrator: `task_report` with `working`, `waiting`,
   `blocked`, `needs-parent`, `done` or `abandoned`, a one-line note and, at the
   end, a short result. The orchestrator is woken by `needs-parent`, `done` and
   `abandoned`, gets a note for `blocked`, and nothing for the rest.
2. Wakes without a report: a worker idle for 10 minutes whose last report says
   `working` wakes the orchestrator; a worker's question or permission request,
   and its pull request merging or closing, are notes. Everything a parent hears
   is gathered into one message per burst.
3. Decisions go up the tree. A worker's `decision_raise` goes to its
   orchestrator, who answers it or escalates it to Aron with the context it
   adds. Aron answers in the orchestrator's session or the inbox, and talks to a
   worker only to dig into detail.
4. Messages from orchestrator to worker: `task_message`, at most about 1 KB,
   steering a running worker and waking an idle one. A parent and its children
   only. At most 5 turns from messages and reports in 10 minutes, and 20 since
   Aron's last prompt; past that they arrive as notes. Messages to a worker Aron
   prompted in the last hour are held, and the orchestrator is told why.
5. `task_delegate({ title, brief, links })`: a child task with its brief, whose
   links Ratchet can follow attached as context, and a fresh session that starts
   by reading it.
6. `task_children`: each worker's state, last report, pull requests, open
   decisions and idle time.
