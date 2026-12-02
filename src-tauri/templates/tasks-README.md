<!-- Kodare template tasks-README v4. Kodare creates this file when it is missing and never changes it. -->

# Tasks

This folder is the project's task list: what is to be done, what is going on and its status. The AI agent (for
example Claude Code in Kodare's Claude terminal) keeps the work here as tasks and moves each task through its statuses
with the `kodare-task` command; the user orders the backlog and follows the work in Kodare's Tasks tab, widget and
window, live. The files are the only source of truth: there is no database, and they are meant to be committed with
the project.

If you are an AI agent, read this file before you create, take or change a task.

## Rules in short

- Keep the project's work as tasks: create one with `kodare-task new` for every piece of planned work and every
  follow-up you find, with a description and a done-when list.
- At the start of a session, look for a task you have in progress (`kodare-task list --status in_progress`; Kodare's
  first line to you names it): that is the one to continue, once the user agrees. Otherwise take the top `todo` task
  of the backlog (`kodare-task next`) and `start` it. Work on one task at a time: `start` refuses while you have
  another task in progress.
- Put the task ID (`TASK-000012`) in your commits and worklog entries. Log notable steps with `kodare-task note`.
- When the work is done, move the task to `in_review` with a summary (what changed, how it was tested), or to `done`
  when no review is wanted. When you are stuck, `block` it with the reason; when you stop working on it without
  finishing, `giveback` with the reason.
- Never reorder the backlog: the order is the user's priority. The only exception is `new --top` for work that must
  come first (an urgent fix the user asked for).
- Never delete a task: deleting is the user's (in Kodare, or `kodare-task delete <id> --as user` typed by the
  user). A task that is not needed any more is finished with `done --summary` saying why (a duplicate, dropped).
- Done tasks are archived: Kodare moves a task that has been done for the days set in its Settings (30 by default)
  to `archive/<year>/`, and `kodare-task archive <id>` moves a done task at once. Archived tasks are read-only:
  `show` and `list --archived` read them; for more work on one, create a new task that refers to it.
- Use the `kodare-task` command for every change; do not edit the files by hand. It validates exactly as Kodare does,
  logs every change in the task's file and keeps `backlog.yaml` right. Act as yourself: `--as user` is for the user.

## Files

| File                            | Written by                    | Content                                                |
| ------------------------------- | ----------------------------- | ------------------------------------------------------ |
| `TASK-NNNNNN.md`                | `kodare-task`, Kodare         | one task: YAML front matter, then Markdown             |
| `backlog.yaml`                  | Kodare (the user's order)     | the order only: `order: [TASK-000012, TASK-000003, …]` |
| `README.md`                     | Kodare                        | this file                                              |
| `archive/<year>/TASK-NNNNNN.md` | Kodare, `kodare-task archive` | done tasks, moved unchanged; read-only                 |
| `deleted.yaml`                  | Kodare, `kodare-task delete`  | the IDs of deleted tasks: `deleted: [TASK-000007, …]`  |

Tasks missing from `backlog.yaml` come after it by creation time; IDs of no task are ignored. Done tasks leave the
order. A new task never takes the ID of an archived or a deleted task.

## Statuses

| Status        | Means                              | Moved there by                          |
| ------------- | ---------------------------------- | --------------------------------------- |
| `todo`        | to be done, in the backlog's order | `new`, `giveback`, the user             |
| `in_progress` | being worked on                    | `start` (one per agent)                 |
| `in_review`   | done, waiting for the user's look  | `review --summary`                      |
| `blocked`     | cannot go on; the reason says why  | `block --reason` (`unblock` returns it) |
| `done`        | finished                           | `done [--summary]`                      |

The user can move any task to any status, edit it and comment on it in Kodare; those changes are logged as `user`.

## The command

```text
kodare-task list [--status <s>] [--json]     the backlog in order, grouped by status
kodare-task list --archived [--json]         the archived tasks, newest first
kodare-task next [--json]                    the top todo task (changes nothing)
kodare-task show <id> [--json]               one task with its description, done-when list and log (also archived)
kodare-task new <draft>|- [--top]            create a task from a draft file (- for standard input)
kodare-task start <id>                       todo -> in_progress
kodare-task review <id> --summary <text>     in_progress -> in_review
kodare-task giveback <id> --reason <text>    in_progress -> todo
kodare-task block <id> --reason <text>       todo / in_progress / in_review -> blocked
kodare-task unblock <id>                     blocked -> the status before
kodare-task done <id> [--summary <text>]     -> done (it leaves the backlog)
kodare-task note <id> <text>                 add a line to the log
kodare-task archive <id>                     a done task -> archive/<year>/ (unchanged)
kodare-task delete <id> --as user            the user's only: remove a task; its ID is never used again
kodare-task init [<state>] [--note <text>]   the initialization status (running, waiting, completed, failed)
kodare-task validate [<file>...]             check files (without arguments: this folder; other names: drafts)
```

Options, anywhere on the line: `--dir <path>` names the tasks folder; without it the command uses the AI workspace of
the project `$KODARE_PROJECT` names (set in Kodare's terminals), then `$KODARE_AIWS/tasks`, then the AI workspace of
the nearest Kodare project above the current folder. `--as <who>` (`claude`, the default, or `user`) is who acts: it
is logged and is the agent of the one-task-in-progress rule. `--json` gives the same content for a program. Only
`new` creates a missing tasks folder; the command never starts Kodare.

Exit status: 0 ok, 1 problems found or refused (the reason is on stderr), 2 usage error.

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
- [ ] Tests cover it.
```

`title` is required (one line, at most 200 characters); `labels`, `refs` (findings, roadmap IDs, decisions, issues)
and `assignee` (`claude`, `user` or `none`; `claude` when left out) are optional. The command sets everything else.

## A task file

```markdown
---
schema_version: 1
id: TASK-000001
title: Terminals keep the user's PATH order
status: in_review
created_at: 2026-11-29T15:10:00+01:00
updated_at: 2026-11-29T16:20:00+01:00
created_by: user
assignee: claude
labels: [bug]
blocked_reason: null
refs: [BUG-04, T-INV-02]
---

## Description

…

## Done when

- [ ] …

## Log

- 2026-11-29 15:10 user: created.
- 2026-11-29 15:40 claude: started.
- 2026-11-29 16:20 claude: in review — PATH order kept; tests: vitest green.
```

The ID equals the file name. Only these fields are allowed (no fields of your own: the front matter is rewritten on
every change). `blocked_reason` is set exactly while the task is blocked, with `blocked_from` (the status `unblock`
returns to). Other `##` sections of the body are kept as they are; a `## ` line inside the description would start a
section of its own, so use `###` there. Task text is shown as sanitised Markdown; control characters are refused.
