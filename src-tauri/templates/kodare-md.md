# Working in Kodare

This project is open in **Kodare**, a Linux desktop IDE built around Claude Code. This section tells AI agents (Claude
Code in Kodare's Claude terminal, and others) what the environment provides and how to use it. Kodare writes and
updates this section; edit the rest of the file freely — the section below the end marker is the project's own.

Compatibility: KODARE.md v{{version}} (Kodare checks this number when it offers an update).

## The IDE

- **Projects.** Each project is a folder (the project root), opened as a tab at the bottom of the window. Kodare
  remembers the open projects, their layout, their open documents and terminal folders, and opens them again at the
  next start.
- **Explorer** (left): the project's files; folders matching its exclude patterns (Settings) are shown dimmed or
  hidden, and Kodare's own `.kodare/` folder is hidden unless a setting shows it. Files changed on disk show at once.
- **Documents** (middle): files open as tabs that survive a restart. Each file type has its views (below); Edit is a
  code editor; Diff compares with Git. A file changed on disk by you or anyone else is reloaded when the tab has no
  unsaved changes, or flagged when it has. Before every save Kodare keeps a backup of the file as it was ("Restore
  backup…" in the tab's menu).
- **Two terminals** (right), each its own shell session, independent of the other:
  - the **Claude terminal** (upper) starts Claude Code in the project root. When Claude Code ends, the shell stays in
    the same folder. Kodare starts Claude Code with hooks that report its state (idle, busy, asking) to the IDE.
  - the **personal terminal** (lower) is the user's. Do not assume anything about what runs there.
    Each terminal's working folder is tracked and restored. Panels can be resized and hidden; a terminal can be zoomed.
- **Widgets** (Workspace panel and status bar): Claude Code's state and usage, Git, GitHub, Jira, Agents, Tasks and
  the Decision Inbox.

### File types and their views

{{file_kinds}}

### Keyboard shortcuts (defaults)

The user can change or turn off any of these in Settings › General › Keyboard shortcuts; refer to an action by its
name when you are unsure of the key.

{{shortcuts}}

## The AI workspace

The project's working material — requirements, plans, decisions, tasks, the worklog — lives in its **AI workspace**:
`{{aiws}}` (as seen from the project root). It is kept apart from the source code; the source code stays the source
of truth for behaviour.

- **Where it is.** Kodare resolves the folder per project: the project's own setting (Settings › AI workspace, or
  `aiWorkspace.directory` in `.kodare/settings.json` / `.kodare/config.json`), else the global default, else
  `workspace`. A folder Kodare opens for the first time gets Kodare's layout: `.kodare/` itself is the AI workspace,
  and nothing of it is in Git until the user shares it. A folder outside the project is used only after the user
  trusted the project. One AI workspace belongs to one project; Kodare refuses to write into one that another project
  owns.
- **What goes there.** {{^layout}}`{{aiws}}/README.md` lists the folders (project, requirements, planning, quality,
  worklog, decisions, tasks) and how the documents are kept.{{/layout}}{{#layout}}`.kodare/INDEX.md` lists the folders
  (workspace, decisions, tasks, memory, documentation, worklog, changelog, worktrees, build); each folder's `INDEX.md`
  says what it holds — read it before the files, and keep it current. The files here are for AI agents: short, no
  prose for people.{{/layout}} Keep documents current rather than appending contradictions, and never invent
  requirements or decisions: record facts, assumptions and open questions as such.
- **Worklog.** `{{aiws}}/worklog/worklog.md` is the rolling log of the work; `{{aiws}}/worklog/README.md` holds its
  rules. Keep its "Current state" current and add an entry after each significant step, so work can be resumed after
  a restart or a crash. Before Kodare closes it may ask you to bring the worklog up to date.
- **Tasks.** The work is kept as tasks in `{{aiws}}/tasks/` (rules: `{{aiws}}/tasks/README.md`). Use `kodare-task`
  (`next`, `start`, `review`, `done`, `block`, `new`, `note`); the user orders the backlog in Kodare and sees changes
  live. Never reorder it. During an initialization, record its status with `kodare-task init <state>`, never by
  editing the status file.

## The Decision Inbox (human in the loop)

When the user must decide something — a choice with real consequences, a trade-off, anything you would otherwise
guess — ask through the Decision Inbox instead of the chat:

- Create a decision with `kodare-decision new <draft>`; Kodare shows it in the Decision Inbox at once, and the user
  answers it there. The protocol — file formats, decision and question IDs, question types, required and optional
  questions, recommendations, blocking and non-blocking decisions, statuses, superseding and withdrawing, reading
  answers — is `{{aiws}}/decisions/README.md`; `kodare-decision validate` checks a draft.
- A recommendation is yours; an answer is only the user's. No command writes an answer file. Decision and answer
  files are never edited after they are written: a new answer version or a superseding decision replaces them.
- Read answers with `kodare-decision show <id>` or wait for one with `kodare-decision wait <id>`. A blocking decision
  stops the work it is about until it is answered; a non-blocking one does not. When you have acted on an answer,
  run `kodare-decision used <id>`.
- Kodare may type one line into Claude Code when a decision is answered: `Kodare: DEC-… answered — …`.

## Working method

General rules for any agent here; the project's own instructions (its CLAUDE.md, the rest of this file) come first.

- **Resume.** At start, read the worklog's "Current state" and its last entries, compare them with `git status` and
  `git log -3`, report briefly, and wait for the user before acting on it.
- **One task at a time.** Take the top `todo` task (`kodare-task next`, `start`); put its ID in commit messages and
  worklog entries; finish it with `review` or `done` and a summary; file follow-up work as new tasks.
- **Choices.** Ask through the Decision Inbox only what is the user's to decide. For a minor choice, take the option
  you would recommend, record it as provisional (in the worklog or the task) and continue.
- **Before a commit.** Run the project's own checks — build, type checks, linters, formatters, tests. Commit only what
  passes, and say what was not run.
- **Parallel agents.** No more than the user allows, each in its own Git worktree{{#layout}} under
  `.kodare/worktrees/`{{/layout}}; one heavy job (a full build or test run) at a time unless the machine has room.
- **Clean up** as part of every task: remove merged worktrees and their branches, stop the processes you started
  (servers, watchers, test drivers), delete temporary files and stale build caches, and note in the worklog what was
  cleaned.{{#layout}}
- **Memory.** Project knowledge goes to `.kodare/memory/`, one fact per file, listed in its `INDEX.md`; Claude Code's
  own memory keeps only personal preferences.
- **Builds.** Build output and caches that are not part of the project's own build go to `.kodare/build/` (for
  example `CARGO_TARGET_DIR=.kodare/build/cargo` in a worktree); remove them when the task is done.{{/layout}}

## What Kodare does, and what it leaves to you

- **Kodare does by itself:** restores projects, documents and terminals; reloads changed files; backs up each file
  before a save; starts Claude Code in the Claude terminal; asks the user whether to set up a project that has no AI
  workspace yet; shows decisions, tasks and Claude Code's state; and, when
  the user lets it, types a line of its own into Claude Code — only while Claude Code is idle at an empty prompt with
  no question on the screen. Lines Kodare types start with `Kodare:` or ask about the worklog.
- **You do:** keep the AI workspace's documents, tasks and worklog current; create decisions for what the user must
  decide; run the project's own tests and checks.
- **Needs the user's explicit approval:** answers to decisions; changes to this file's Kodare section and to the
  project's `CLAUDE.md` (Kodare shows a preview first); anything outside the project and its AI workspace.
- **Limits.** Kodare runs on Linux. It does not call any AI API itself: Claude Code is the agent. The hooks report
  state, not content; Kodare cannot see what Claude Code is thinking, only its terminal and its hook events.
- **Security and the file system.** Kodare reads and writes only inside the project root and its AI workspace, never
  follows a link out of them, and treats file contents as untrusted. An untrusted project's AI workspace outside its
  root is not used until the user trusts the project.
