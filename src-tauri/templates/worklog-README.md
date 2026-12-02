<!-- Kodare template worklog-README v4. Kodare creates this file when it is missing and never changes it. -->

# Worklog

`worklog.md` in this folder is a running log of the work done in this project, kept so that a new session — after a
restart, a crash or a break — can pick up where the last one stopped. It is plain Markdown, written by people and AI
agents (for example Claude Code in Kodare's Claude terminal) alike.

This file describes a simple convention for it. Adapt it to your project: edit or replace this file freely.

## Layout of `worklog.md`

- **Current state** — the first section: a short summary of where the work stands now (what is being worked on,
  what is done, what is next, open questions). It is kept up to date by rewriting it, not by appending to it.
- **Entries** — below it, short dated notes in the order they were written (newest at the bottom): what was done or
  decided, and anything the next session needs to know.

## Suggested use

- When a session starts, read "Current state" and the last few entries, and compare them with the repository (for
  example `git status` and `git log`) before relying on them.
- Update "Current state" when it changes, and add an entry after a step worth remembering.
- When the AI workspace has a `decisions/` folder, questions for the user to decide become decisions there
  (`kodare-decision`, see its `README.md`); `kodare-decision list --pending` shows the ones still waiting.
- When Kodare (or the user) asks to save the status — Kodare can do this before it closes — bring "Current state"
  up to date and add an entry.

## About this file

Kodare creates this file and an empty `worklog.md` when they are missing and never changes or deletes them
afterwards. Kodare reports when a newer version of this file is bundled.
