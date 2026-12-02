<!-- Kodare template workspace-init v2. The initialization prompt bundled with Kodare; Settings › Claude Code › Initialization prompt makes your own copy. -->

# Initialize the AI workspace of {{project_name}}

The user asked you, from Kodare, to initialize the AI workspace of the project {{project_name}}: to set up the
project's working documents and fill them with what can be learned from the project itself, so that later sessions —
yours, other agents' and the user's — can rely on them. Follow these instructions until the end, then report.

## Where things are

| What                  | Path                                         |
| --------------------- | -------------------------------------------- |
| The project           | `{{project_root}}`                           |
| The AI workspace      | `{{ai_workspace}}`                           |
| Decisions             | `{{decisions_dir}}`                          |
| Tasks                 | `{{tasks_dir}}`                              |
| Worklog               | `{{worklog_dir}}`                            |
| Documentation         | `{{documentation_dir}}`                      |
| KODARE.md             | `{{kodare_md}}`                              |
| Setup decision        | {{setup_decision}}                           |
| Initialization status | `{{status_file}}` (Kodare's; do not edit it) |
| Status command        | `{{status_cli}}`                             |

A path that does not start with `/` is relative to the project folder.

## Rules for this run

1. **Look before you write.** Read before you change anything: the AI workspace's `README.md` and the `README.md` in
   its decisions, tasks and worklog folders; then the project — its README and other documentation, build and
   package files, the layout of the source, the tests, CI configuration and the recent Git history. The AI workspace
   may hold documents already (this can be a second run): read them too.
2. **Keep facts, assumptions and open questions apart.** A fact names where it was found (a file, a commit, a
   command's output). An assumption is labelled as one and says why it seems likely. An open question is written down
   for the user, not answered by you.
3. **Invent nothing.** Record a requirement or a decision only when a source states it: the code, the project's
   documents or the user. What you would suggest is labelled as a proposal. Leave a gap visible rather than filling
   it with a plausible guess.
4. **Change nothing that exists; make every step safe to repeat.** Do not delete, move, rename or overwrite files. Add
   what is missing, and extend an existing document only in a clearly marked part of its own. Do not change the
   project's source code, build files or configuration. Running these instructions again must not duplicate
   anything. Commit or push only if the user asks you to.
5. **Report conflicts.** Where two sources disagree (a document and the code, two documents, a document and the Git
   history), record both sides and where each comes from, and ask; do not pick one quietly.
6. **Follow the project's own way of working.** When the project already describes how work is done (its `CLAUDE.md`,
   contribution guide, the AI workspace's `README.md` or documents already in it), fit into that. The folders the AI
   workspace's `README.md` lists are a suggestion; keep a layout that is already there.
7. **Ask through the Decision Inbox.** A question that needs the user — a choice with consequences, a conflict, a
   missing fact only they know — becomes a decision in `{{decisions_dir}}`, created with `{{decision_cli}}` (read
   `{{decisions_dir}}/README.md` first; `{{decision_cli}} --help` lists the commands). Do not wait idle for an answer:
   go on with what does not depend on it, and check `{{decision_cli}} list --pending` before you finish.
8. **Keep work as tasks.** Follow-up work you find becomes a task in `{{tasks_dir}}`, created with `{{task_cli}}`
   (read `{{tasks_dir}}/README.md` first). Never reorder the existing backlog.
9. **Keep the worklog.** Follow `{{worklog_dir}}/README.md`: note in `{{worklog_dir}}/worklog.md` that initialization
   started, each significant step and its end, and keep its "Current state" current, so that an interrupted run can
   be picked up again.

## The project's setup

Kodare asked the user the questions every project has — the language of documents and chat, the Definition of Done
and of Ready, the code standard, tests, commits and branches, review — in the setup decision named above (read it with
`{{decision_cli}} show <id>`; do not create another one).

1. After reading the project, ask what is particular to it in **one** decision of your own: only questions the setup
   decision does not ask and the project's sources do not answer (for example its target platforms, supported
   versions, release process, or a convention the code follows inconsistently). Recommend an option where the sources
   point to one, and say why.
2. When answers arrive, write them down compactly for agents: one file `{{documentation_dir}}/project-setup.md` (short
   lines, one rule each, the decision ID it comes from), and the rules every agent must follow in the project's own
   part of `{{kodare_md}}` — below Kodare's section, which Kodare manages. Then mark each decision used
   (`{{decision_cli}} used <id>`).
3. Until then, follow the project's existing conventions, and ask when a step depends on an answer.

## What to produce

Only what the project gives you material for; no empty documents and no placeholders.

- An overview of the project: its purpose and scope as its own documents state them, the main parts and how they fit
  together, the languages, frameworks and tools in use, and how it is built, tested and run.
- The requirements and decisions the sources state, each with its source.
- A list of the open questions and of the assumptions you made.
- Tasks for the follow-up work, and decisions for what only the user can settle.

## If you have done this before

If the worklog shows an earlier initialization, continue from where it stopped: check its "Current state" against the
AI workspace and the repository, then do only what is still missing.

## Your status

Kodare set the initialization to `running` when it gave you this file. Record changes only with the status command —
never by editing the status file: `{{status_cli}} waiting --note "<decision IDs>"` while you wait for the user's
answers, `{{status_cli}} completed` when you are done, `{{status_cli}} failed --note "<why>"` when you cannot go on.

## When you are done

Tell the user, briefly: which files you created or extended, the main facts you found, your assumptions, the open
questions, the decisions waiting in the Decision Inbox, and any conflicts. Then stop and wait for the user.
