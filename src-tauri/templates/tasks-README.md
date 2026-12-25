<!-- Kodare template tasks-README v12. Kodare creates this file when it is missing and changes it only when the user asks. -->

# Tasks

The project's work as tasks, one Markdown file each. The user orders the backlog in Kodare and sees changes live.
The files are the only source of truth; commit them with the project. Commands: `kodare-task --help`.

## Rules

- Planned work and every follow-up you find become tasks (`kodare-task new`, with a description and
  a done-when list).
- Continue the task you have in progress (`kodare-task list --status in_progress`) once the user agrees; else take the
  top `todo` (`next`, `start`). `start` refuses beyond the user's limit of tasks in progress. It is per agent: the main
  session and each parallel agent have their own (3 per agent and 5 at work: up to 15 at the same time). Start a
  parallel agent's task with `--agent <its worktree>`.
- Put the task ID in commits and worklog entries; log notable steps with `note`.
- Finish with `review --summary` (what changed, how tested). After you have tested it yourself, you may move it from
  `in_review` to `done` with a summary saying how. `block --reason` when stuck, `giveback --reason` when you stop.
- A line `Kodare: TASK-… sent back` means the user wants changes: read the last lines of its log with
  `kodare-task show` and go on with it.
- A line `Kodare: TASK-… moved to …` means the user set that status: work on it only while `in_progress`.
- Never reorder the backlog (the user's priority) unless the user lets you: then `move` does it. `new --top` only for
  urgent work the user asked for.
- What the command refuses is the user's setting: tell the user, never work around it.
- Never delete a task (the user's). A task not needed any more is `done --summary` saying why.
- Change files only with the command (it validates, logs and keeps `backlog.yaml` right). `--as user` is the user's.
- `list` shows the counts and the top 20; `--all` shows every task. Archived tasks are read-only: `show` and
  `list --archived` read them; for more work create a new task that refers to it.

## Statuses

`todo` (backlog order) → `in_progress` (`start`) → `in_review` (`review`) → `done` (`done`, leaves the backlog and
is archived to `archive/<year>/` after 30 days). `blocked` (`block`; `unblock` returns it). The
user can move any task to any status.

## Two tasks with one number

When two branches made the same one, `validate` names the next free one. In this folder (`backlog.yaml`: keep either):

```bash
git show :3:./TASK-000003.md | sed s/TASK-000003/TASK-000004/g > TASK-000004.md
git checkout --ours TASK-000003.md
git add TASK-00000[34].md
```

## A draft for `new`

```markdown
---
title: Terminals keep the user's PATH order
labels: [bug]
refs: [BUG-04]
---

## Description

What is wrong or wanted, and why.

## Done when

- [ ] The PATH order is kept.
```

`title` is required (one line, ≤ 200 characters); `labels`, `refs` and `assignee` (`claude`, `user`, `none`) are
optional. The command sets the rest: ID, status, times, log. In the description use `###`, as `## `
starts a section. Exit status: 0 ok, 1 problems or refused, 2 usage error.
