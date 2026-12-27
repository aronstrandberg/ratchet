---
name: orchestrate-tasks
description: Split work across sessions with Ratchet and follow it, as an orchestrator or as a worker. Use when you hand work to other sessions, when you were started as a worker of another task, or when a message, report, decision or question from a task above, below or beside yours reaches you.
---

# Orchestrate tasks with Ratchet

Ratchet keeps the task tree. A worker's task is a child of its orchestrator's
task, and each worker runs in a fresh session with no history. Everything below
goes through Ratchet's tools, never through reading another session.

## As an orchestrator

1. Write what every worker shares in your own brief with `task_brief_set`: goal,
   constraints, who decides what, standing instructions. Workers read every
   brief from the root down, so write shared background once.
2. Hand off a separate piece of work with
   `task_delegate({ title, brief, links })`. The brief says what done looks
   like, what the worker may decide alone, and what it must ask. Links are the
   pull requests, Linear issues, reports and files it needs. Change a brief
   later with `task_brief_set` on the child: its sessions are told.
3. End your turn. Ratchet wakes you when a worker reports `needs-parent`, `done`
   or `abandoned`, raises a decision, waits on a question, or goes quiet for 10
   minutes. Do not poll or sleep.
4. Read workers with `task_children`: state, last report, brief version, what
   each follows, open decisions. Do not read their sessions.
5. Steer with `task_message` (at most 1,000 characters; link to anything
   longer). When the user prompted the worker recently, the result says so:
   their instructions win.
6. A decision a worker raises comes to you. Answer it with `decision_answer`
   when your brief or the user's standing instructions settle it. Otherwise hand
   it up with `decision_escalate` and a note; at the top it reaches the user.
7. A form or permission request in a worker's session comes to you too. Read it
   with `question_view`, answer with `question_answer`, or leave it to the user
   with `question_escalate`.

## As a worker

1. Read your brief with `task_brief` before anything else, and do what it
   describes.
2. Report with `task_report` when your state changes: `working`, `waiting`,
   `blocked`, `needs-parent` (you need direction), `done` or `abandoned` with a
   result. Report changes, not every step.
3. Ask for a choice with `decision_raise`: your orchestrator answers it. Answer
   your orchestrator's messages with `task_message`.
4. Register the pull requests and issues you work on as usual. When they merge
   or close, your orchestrator hears of it.

## Between tasks

- `task_message` reaches the task right above yours, right below it, or beside
  it under the same orchestrator. `task_children` with your orchestrator's task
  lists the tasks beside yours.
- A message comes from your current task. After `task_start` moved you to a side
  task, return with `task_switch` before you message as the task you left.
- Turns that tasks start in each other are limited: 5 in 10 minutes and 20 since
  the user last prompted. Past that, messages arrive without a turn. A loop
  between tasks is a reason to stop and report, not to message again.
