<!-- Kodare template workspace-rebuild v1. The rebuild prompt bundled with Kodare (TASK-000083). -->

# Rebuild the AI workspace of {{project_name}} into Kodare's layout

The user asked you, from Kodare, to move the project's working material from its current AI workspace
`{{ai_workspace}}` into Kodare's layout: everything of Kodare's in `.kodare/` — `workspace/` (requirements, planning,
project, quality), `decisions/`, `tasks/`, `memory/`, `documentation/`, `worklog/`, `changelog/` — each folder with an
`INDEX.md` for agents. Nothing is moved before the user has approved the plan.

## Rules

1. **Look first.** List everything in `{{ai_workspace}}` and the other places the project keeps working material for
   agents (its `CLAUDE.md`, a `docs/` folder for agents, notes). Read `.kodare/INDEX.md` and the folders' `INDEX.md`
   when they exist.
2. **Plan as one decision.** Create one decision with `{{decision_cli}}` (read `{{decisions_dir}}/README.md` first)
   whose context holds the full plan: each file or folder, from where to where; what is merged into an existing file;
   what stays where it is and why; what you would leave out. Ask the user to approve it, change it or stop. Then wait
   for the answer (`{{decision_cli}} wait <id>`); do nothing else in the meantime.
3. **Move only what was approved.** Use `git mv` for tracked files (their history stays), a plain move otherwise.
   Delete nothing, overwrite nothing: on a clash keep both and say so. Keep decisions, tasks and their archives
   byte for byte (their IDs and hashes are referenced); move `decisions/` and `tasks/` as whole folders.
4. **Index it.** Fill each `INDEX.md` you touched: one line per file or folder, what it holds.
5. **Switch.** Ask the user to set Settings › This project › AI workspace to `.kodare` when the moves are done; do not
   edit Kodare's settings files yourself.
6. **Record it.** Note each step in the worklog (`{{worklog_dir}}/worklog.md`, then the new one in `.kodare/worklog/`),
   mark the decision used (`{{decision_cli}} used <id>`), and file follow-up work as tasks (`{{task_cli}}`).

## When you are done

Tell the user briefly what moved, what stayed and why, and anything that needs their look. Then stop and wait.
