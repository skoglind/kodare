<!-- Kodare template aiws-README v1. Kodare creates this file when it is missing and never changes it. -->

# AI workspace

This folder is the project's AI workspace: the working material of the project — requirements, plans, decisions and
quality records — kept apart from the source code. The source code is the source of truth for behaviour; these
documents hold what is wanted, what was decided and what happened. People and AI agents (for example Claude Code in
Kodare's Claude terminal) read and write them alike.

## Folders

| Path                                | Contents                                                           |
| ----------------------------------- | ------------------------------------------------------------------ |
| `project/`                          | scope, non-goals, architecture                                     |
| `project/adr/`                      | architecture decision records (ADRs), one file per decision        |
| `requirements/`                     | the requirements, each with an identifier                          |
| `requirements/acceptance-criteria/` | acceptance criteria, grouped by milestone                          |
| `requirements/sources/`             | the original briefs and source material, verbatim                  |
| `planning/`                         | the roadmap: milestones and task status                            |
| `planning/tasks/`                   | one file per task: objective, scope, requirements, verification    |
| `quality/`                          | test strategy, review process, manual checks                       |
| `quality/findings/`                 | review findings                                                    |
| `worklog/`                          | the rolling worklog; its `README.md` holds the rules for AI agents |
| `changelog/`                        | user-facing changes                                                |

## Working method

- Write the documents in plain Markdown. Keep each one current rather than appending contradictions to it.
- Plans, requirements and decisions live here, not in the source tree.
- Record every significant step in the worklog as `worklog/README.md` describes, so that work can be resumed after
  a restart or a crash.

## About this file

Kodare creates this file and the folders above when they are missing ("Initialize structure") and never changes or
deletes them afterwards: edit this file freely. Kodare reports when a newer version of it is bundled.
