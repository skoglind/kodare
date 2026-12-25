<!-- Kodare template worklog-README v9. Kodare creates this file when it is missing and changes it only when the user asks. -->

# Worklog

`worklog.md` in this folder is a running log of the work done in this project, kept so that a new session — after a
restart, a crash or a break — can pick up where the last one stopped. It is plain Markdown, written by people and AI
agents (for example Claude Code in Kodare's Claude terminal) alike.

These are the rules for it. They are yours to change: edit or replace this file freely.

## Layout of `worklog.md`

- **Current state** — the first section: a short summary of where the work stands now (what is being worked on,
  what is done, what is next, open questions). It is kept up to date by rewriting it, not by appending to it.
- **Entries** — below it, short dated notes in the order they were written (newest at the bottom): what was done or
  decided, and anything the next session needs to know.

## Use

- When a session starts, read "Current state" and the last few entries, and compare them with the repository (for
  example `git status` and `git log`) before relying on them.
- Update "Current state" when it changes, and add an entry after a step worth remembering.
- When the AI workspace has a `decisions/` folder, questions for the user to decide become decisions there
  (`kodare-decision`, see its `README.md`); `kodare-decision list --pending` shows the ones still waiting.
- When Kodare (or the user) asks to save the status — Kodare can do this before it closes, and once when the
  project has been idle — bring "Current state" up to date and add an entry that names what is not committed. A line that
  starts with `Kodare: pause:` asks for this only: no commit, no push, no other work after it.

## Size: keep it small, compact when over

Agents read these files at every start, so they stay small: `worklog.md` at most 64 kB ("Current state" at most 4 kB),
a document in `documentation/` or `workspace/` at most 32 kB, `CHANGELOG.md` at most 32 kB, an `INDEX.md` at most 1.5 kB,
a `memory/` file at most 1 kB. Kodare measures and tells you `Kodare: compact: <file> is <n> kB (limit <m>)` once per
file.
To compact the worklog: keep "Current state" and the entries of the last 14 days; replace older ones by one summary
per month in `worklog/<year>.md` (what was done and decided and why, task and decision ids, commits that matter,
open questions, how to undo). Never drop open questions, blocked work or a rule that still holds. Decisions and tasks
are never compacted. Not in Git: copy the file beside it first. Do it as a commit of its own.

## About this file

Kodare creates this file and an empty `worklog.md` when they are missing. It reports a newer version of this file and
changes it only when the user asks; it never changes or deletes `worklog.md`.
