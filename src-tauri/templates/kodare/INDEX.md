<!-- Kodare template index-kodare v1. Created once by Kodare, never changed by it; yours to edit. -->

# .kodare/ — the AI workspace (Kodare layout)

AI-only. Read `INDEX.md` of a folder before opening its files. Write project knowledge here, not in prose for people.

| Folder           | Holds                                            | Tool                                           |
| ---------------- | ------------------------------------------------ | ---------------------------------------------- |
| `workspace/`     | requirements, plans, architecture, ADRs, quality | —                                              |
| `decisions/`     | questions for the user and answers               | `kodare-decision` (read `decisions/README.md`) |
| `tasks/`         | the work as tasks, in the user's order           | `kodare-task` (read `tasks/README.md`)         |
| `memory/`        | facts learned about the project, one per file    | —                                              |
| `documentation/` | condensed reference of the code for AI           | —                                              |
| `worklog/`       | the rolling log; "Current state" first           | read `worklog/README.md`                       |
| `changelog/`     | changes per release, for the CHANGELOG           | —                                              |
| `pictures/`      | pictures for the user, shown in Kodare           | —                                              |
| `worktrees/`     | Git worktrees of parallel agents                 | `git worktree`                                 |
| `build/`         | build output and caches                          | —                                              |

Kodare's own files here (do not edit): `project.json`, `settings.json`, `config.json`, `owner.json`, `lock`,
`activity.jsonl`, `decisions-seen.json`, `pictures.json`, `prompts/`. Git sees only what Settings shares (`.gitignore`).

## Index

Keep current: one line per file or folder, `name` — what it holds. Read this before opening files here.
