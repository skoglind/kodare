# Changelog

User-facing changes in each release of Kodare. Releases and their packages:
<https://github.com/skoglind/kodare/releases>.

## 26.4.0371 — first public release (beta, 2026-11-28)

The first public release of Kodare, a Linux IDE built around Claude Code. It is a beta: please report what does not
work in the [issue tracker](https://github.com/skoglind/kodare/issues). Packages for x86_64 and aarch64: RPM
(Fedora and RHEL-like), .deb (Ubuntu 22.04+, Debian 12+) and AppImage.

### Projects and layout

- Open folders as projects in tabs (Ctrl+Shift+N, or `kodare <folder>` from a terminal); each tab keeps its own
  terminals, documents and layout, and everything is restored at the next start.
- A resizable layout: Explorer on the left, two terminals and a docked Documents panel; panels can be hidden, a
  terminal zoomed and the window made fullscreen.

### Terminals and Claude Code

- Two real terminals per project: Claude Code starts in the upper one (and is offered for installation when it is
  missing), the lower one is your shell. Only a short list of keys is Kodare's; every other key reaches the program.
- Claude Code picks up from the project's worklog when there is one.
- Kodare types into Claude Code only when it is safe: never over unsent input, never while it is busy or asking a
  question.
- Widgets for Claude Code sessions (with their logs) and, opt-in through Claude Code's statusline, usage and limits.

### Explorer and documents

- A file Explorer with create, rename, move, copy, duplicate, trash, drag and drop and "show in file manager";
  search across the project that honours `.gitignore`, and quick open (Ctrl+P).
- Documents: an editor with syntax highlighting, Markdown with a preview, Git diff and blame, images, PDFs, CSV and
  JSON views, and a sandboxed HTML view.
- Files changed on disk by someone else (Claude Code included) are reloaded or flagged; a save never silently
  overwrites a newer version on disk, and backups of saved files can be restored.

### Decisions

- Claude Code can ask you to decide something: it writes a decision into the project's AI workspace with the
  `kodare-decision` command (installed with Kodare), and the folder's `README.md` tells it how. Decisions are plain
  YAML files, kept with the project.
- The Decisions widget lists what waits for you, blocking decisions first, with a count on the tabs, a notice in the
  window and a desktop notification while Kodare is not focused.
- A decision opens as a document: the context, the questions with their options and previews, Claude's
  recommendation (never pre-selected) and links to the project files it refers to. A confirmation lists every answer
  before it is saved; answers can be corrected later, and every version is kept in the history.
- The Decision Inbox window (`kodare --decisions`, or the desktop action "Decision Inbox") shows the same list and
  decisions in a window of its own. Everything works from the keyboard.
- Auto mode (off by default, per project): Claude Code may propose an answer, which Kodare saves after a countdown
  unless you step in. Blocking decisions need a higher level, and decisions marked as needing a person are never
  answered automatically.

### Workspace

- Git status in a widget and in the statusbar.
- GitHub pull requests of the project (through the GitHub CLI) and Jira Cloud issues; comments and transitions are
  always previewed and confirmed before anything is sent.
- An activity stream and the project's changelog.
- An optional AI workspace folder (inside or outside the project) for plans, decisions and a worklog, with a
  standard structure created on request.
- A Settings view, with shareable project settings in `.kodare/config.json`.

### Privacy and diagnostics

- No telemetry and no account of its own. Tokens are kept in the system keyring.
- Unexpected errors are written to a local log (`~/.local/state/kodare/kodare.log`); About Kodare › Copy diagnostics
  shows the redacted text for a bug report before it copies it.
