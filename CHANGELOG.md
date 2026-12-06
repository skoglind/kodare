# Changelog

User-facing changes in each release of Kodare. Releases and their packages:
<https://github.com/skoglind/kodare/releases>.

## 26.4.1101 (2026-12-06)

### Installing

- **Kodare for macOS:** a .dmg and a zipped app for macOS 13 and newer, Apple silicon (`kodare-macos-arm64.dmg`) and
  Intel (`kodare-macos-x86_64.dmg`). Not signed with an Apple Developer ID nor notarized yet, so macOS refuses the
  first start: System Settings › Privacy & Security › **Open Anyway** (once); check the file against
  `SHA256SUMS-macos` (signed by the release key in `SHA256SUMS-macos.asc`) first. Updates are not installed for you;
  a Homebrew cask follows with the signed build (README › macOS).

## 26.4.1090 (2026-12-05)

### General

- **Out of beta:** Kodare is no longer called a beta. Release titles, the README, SECURITY.md, the website and the
  manual drop the word; only the latest release is supported, as before.

### Documents

- **A terminal in the Documents window:** a shell of its own at the bottom of the Documents window (the header's
  Terminal button) that follows the open document's folder while it waits at its prompt; a running command is never
  interrupted (the folder is offered instead, "Go there"). Ctrl+click opens links and project files, as in the main
  window's terminals. Closing the window while a command runs there asks first, and closing a project or Kodare lists
  that command with the others.
- A minimap in the Documents window's editor: a narrow overview of the whole text at the right edge, the visible part
  marked; click, drag or scroll on it to move. Settings › Global › Editor and documents › _Minimap in the Documents window_ turns it off.
- View and Edit scroll on past the last line by about a screen, as in Sublime Text; _Scroll past the end_ in Settings
  › Global › Editor and documents turns it off.
- View shows line numbers and fold markers again for code, plain text and logs (rendered views such as the Markdown
  preview, images, trees and tables have none).
- Indentation per project: _Indent with_ (tabs, spaces, or automatic) and _Tab width_ can be set for a project in
  Settings › This project › Editor, over the global default; a file's `.editorconfig` and its own indentation still
  come first.
- A file too large to show in full names a better tool: a pager command (`less`) to copy, or open the folder in a
  terminal or the file manager.

### Explorer

- Search in files can be limited to a folder: the chip below the search field picks one (the whole project by
  default), and _Search in folder…_ in a folder's context menu starts there.

### Terminals and Claude Code

- The terminal header follows `cd` to any folder, also outside the project, within about a second (before, folders
  outside the project were never shown, and the header could lag up to two seconds).
- Start arguments for Claude Code: Settings › Global › Claude Code › Start › _Start arguments_ (for example
  `--model opus --permission-mode plan`), given each time Kodare starts Claude Code in the upper terminal. Settings
  accepts only a few safe arguments; others go into the settings file by hand (README › Start arguments).
- "Resume anyway" types the resume line for the project's AI workspace as it is now, not as it was when the terminal
  started; trusting the project while that bar shows updates its text.

### Workspace and windows

- The Workspace is arranged where it is: **+ Add widget** lists the widgets not shown, the ⋯ menu removes one, and
  the left tab row stays on one line with a ⌄ chooser for the optional tabs (Tasks and Decisions by default).
- A first window larger than the screen opens maximized instead of reaching under the panel.
- KDE Plasma shows Kodare's icon in the title bar and task manager: the windows' app id is `app.kodare.Kodare` again,
  and the RPM and the .deb install the menu entry as `app.kodare.Kodare.desktop` (an upgrade replaces the old
  `Kodare.desktop`).

### Settings

- Settings is regrouped: the fonts are under Appearance; Claude Code has one group (start, worklog, notifications,
  usage); each tab ends with a collapsed **Advanced** group (rendering, the Claude Code command, the initialization
  prompt and the settings files; in a project, where each value comes from).
- Settings › This project starts with one **Kodare in this project** card in steps — AI workspace, KODARE.md,
  CLAUDE.md, Initialize, Share in Git — each showing its state and its next action. Another AI workspace folder is
  chosen with _Change folder…_, which says what changes before anything is switched. "Initialize structure" is now
  "Create folders".
- Jira is set up in four steps (site and e-mail, API token, test, what to show); the connection is tested after each
  step, never just because Settings opened.
- No "Saving…" flicker, shorter texts, and a few rarely used rows are gone from the window (their keys still work in
  the settings file; README lists them).

### Installing

- **Kodare for Windows:** a per-user installer for Windows 10 22H2 and 11, x64 (`kodare-windows-x64-setup.exe`; no
  administrator rights; fetches Microsoft's WebView2 runtime if it is missing), and a zip of the four programs. Not
  code-signed yet, so SmartScreen warns: check the file against `SHA256SUMS-windows` (signed by the release key in
  `SHA256SUMS-windows.asc`) first. The terminals run PowerShell; Git for Windows is recommended. Limits: no drops onto
  the Explorer from outside, no links created, junctions not followed, no automatic updates (README › Windows).
- A Flatpak of Kodare and a classic snap are prepared but **not published yet** (README › Flatpak). In the Flatpak,
  Claude Code, Git and the terminals run on the host and share settings with a native install; the snap's terminals
  do not hold back snap updates.

## 26.4.0881 (beta, 2026-12-02)

### Projects and the window

- Kodare no longer thinks Claude Code's prompt holds unsent text after keys that sent nothing — an Enter on the empty
  prompt, arrow keys, or answering one of Claude Code's own questions (its folder-trust question, a permission):
  Initialize…, a decision's answer and the close's save line are given to an idle Claude Code again (before, they
  were refused until you typed something and sent it).
- **The Documents window:** the Documents panel's tabs, New file and editor in a window of their own (the ⧉ button
  beside New file, `kodare --documents`, or a shortcut you set in Settings › Keyboard; Ctrl+Alt+D is suggested). It
  shows the active project's documents and follows the project tab. Settings › Global › Documents › _Open documents
  in_ sends files, diffs and histories there; Settings, decisions and tasks stay in the panel. A document is open in
  one place at a time: "Move to window" / "Move to panel" in a tab's menu takes its unsaved changes along. Closing the
  window with unsaved changes asks first; closing a project or Kodare asks about them in the main window.
- A setup guide at the first start walks through the global settings and the widgets: Claude Code, appearance,
  terminals, the AI workspace, which widgets new projects show, GitHub and Jira (optional) and updates. Each choice is
  saved at once; skip it any time, and run it again from the start screen's "Set up Kodare".
- Initialize… and Rebuild… in Settings › This project › Integration say in the question why Kodare could not give
  Claude Code the line, and offer Copy line: you paste it into Claude Code yourself, and the initialization's status
  is still tracked.
- On GNOME, opening a folder with Kodare from Files (or starting it from the dash) while Kodare already runs brings its
  window to the front; before, GNOME only marked it as wanting attention (the desktop entry now asks for startup
  notification, which gives Kodare the activation token).
- Kodare's notices and questions have one place each: what is rare and important — warnings and errors, "Set this
  project up?", "Trust this project?", drafts from an earlier session, how the last run ended — is in a strip at the
  top of the window that pushes the panels down; questions that answer something you just clicked (Initialize…,
  Rebuild…, Take ownership…, Resolve on github.com) are modal; the everyday notices — short info, a new version,
  decision notices — stay at the bottom right. "Saved." in Settings is a green notice there that counts down and goes.
- Settings is tidier: every line wraps inside the panel, down to its narrowest width; each setting says in a few words
  what it does, with the longer explanation behind a small "?" (a tooltip, or the text below when clicked); fields,
  lists and buttons look alike; the decisions' and tasks' settings are one group; a Jira site to confirm, settings
  not shared yet, a `.gitignore` that hides `config.json` and a sensitive AI workspace folder are plain settings rows
  instead of cards (the `.gitignore` change is asked in a dialog with its preview).
- Settings is shorter: Keyboard shortcuts shows only the ones you changed and the suggested ones (Show all lists every
  action); the editor's font and size are under Documents; Updates and Rendering are one group, System; This project ›
  Search and Excluded files are one group, Files and search; KODARE.md is edited in Documents (Open in Documents),
  while Settings keeps the state of Kodare's section and writes its update at once. The Prompt, Shell and
  "Program, installer" rows and the unfocused Agents refresh are gone; those keys are still read from
  `settings.json`, changed by hand (Settings files names them).
- A folder opened in Kodare for the first time gets the Kodare layout: its AI workspace is the project's own `.kodare/`
  folder, and nothing of Kodare's — not even `config.json` — is in Git until you share it. Settings › This project ›
  Shared with the project › Share in Git ticks what Git sees (`KODARE.md`, `config.json`, `workspace/`, `decisions/`,
  `tasks/`, `documentation/`, `worklog/`, `changelog/`); memory, worktrees, builds and this machine's settings are
  never shared. Existing projects keep their AI workspace (a folder with a `workspace/` folder counts as existing, and
  so does any project when you set a global default AI workspace).
- In the Kodare layout, Initialize structure creates `workspace/`, `decisions/`, `tasks/`, `memory/`,
  `documentation/`, `worklog/`, `changelog/`, `worktrees/` and `build/` in `.kodare/`, each with a short `INDEX.md`
  Claude reads first; `kodare-decision` and `kodare-task` work in `.kodare/decisions` and `.kodare/tasks`.
- KODARE.md (version 2) describes a general working method for agents: resuming from the worklog, one task at a
  time, provisional choices, checks before a commit, parallel agents and cleaning up. In the Kodare layout it is
  `.kodare/KODARE.md`, and Kodare's CLAUDE.md block goes into `.claude/CLAUDE.md`, which imports it — the project's
  own CLAUDE.md is left alone.
- Initializing a project's AI workspace now asks you the project's setup questions once, in the Decision Inbox: the
  language of documents and chat, Definition of Done and of Ready, code standard, tests, commits and branches, and
  review. Claude adds the project's own questions and writes the answers down for every agent.
- Settings › This project › Integration shows Kodare's parts of the project — the AI workspace, KODARE.md and the
  CLAUDE.md block — with their state, creates a missing file, and leads to the section where an update is reviewed.
  Opening a project says once when something is missing or outdated. Settings › AI workspace › "Create KODARE.md and
  CLAUDE.md when a project opens" (off by default) creates them where they do not exist; an existing file is never
  changed without your look.
- KODARE.md and the CLAUDE.md block name an AI workspace outside the project as `~/…` when it is in your home folder,
  else by its full path.
- Settings › This project › Integration › Initialization shows the initialization's status (available, running,
  interrupted, waiting, completed, failed) and starts it: the exact line for Claude Code is shown first; it is sent to
  a running Claude Code, or Claude Code is started with it when the upper terminal's shell is idle — nothing is typed
  into your shell. Claude reports progress with `kodare-task init`; the Activity shows the delivery.
- A withdrawn or superseded decision no longer offers to write your own answer, and in a low window notices move to
  the top while you answer a decision, so they do not cover its buttons.
- Opening a folder that is new to Kodare, or a project whose AI workspace is missing, asks whether to set it up:
  "Set up" creates the AI workspace's folders and files (and KODARE.md and the CLAUDE.md block where they do not
  exist); "Later" asks again next time.
- Settings › This project › Integration › "Rebuild into Kodare's layout…" asks Claude Code to move a project's
  working material into `.kodare/`: you see the prompt first, Claude proposes the moves as a decision, and nothing is
  moved before you approve. Git worktrees in `.kodare/worktrees/` show in the Files tab's Worktrees list.
- Settings › Claude Code › Initialization prompt › Customize opens your copy in Documents (and "Open" opens it
  again); it is saved with a backup like any file.
- Well-known folders carry a badge in the Files tab saying what they are: `.git`, `.kodare`, `.claude`, `.github`,
  Python's `venv`, `node_modules`, `target`, `.vscode`, `.idea`.
- Files tab: with Show the .kodare folder on, files and folders inside `.kodare/`'s AI workspace folders (`tasks/`,
  `worklog/`, `workspace/`, …) can be renamed, moved, copied and trashed; `.kodare/` itself, the files and folders
  directly in it, and `prompts/` stay protected, and nothing can be moved, copied or dropped directly into them.
- With Include completed on, the Agents widget says when the finished sessions' list fails or is out of date, and
  Refresh updates it too. A session in a folder reached through a link shows its folder relative to the project.
  Switching between Files and Workspace keeps the Files tree's scroll position.
- Jira: a site or e-mail in settings.json that Kodare cannot use is reported as refused, with the reason, instead of
  as missing; line breaks and code inside table cells stay on one row, and a cut-off long code block no longer hides
  the "longer than Kodare shows" note.
- The RPM, .deb and AppImage include AppStream metadata, so software centres show Kodare with its description,
  screenshot and release notes.
- The AppImage carries update information: AppImageUpdate and similar tools can update it, downloading only what
  changed (`.zsync` files on each release).
- On GNOME, Kodare comes to the front when a launcher opens a folder in an already running Kodare (the activation
  token is passed on); Kodare's terminals no longer inherit a spent `XDG_ACTIVATION_TOKEN`. (GNOME 46's Files
  "Open With…" dialog gives no usable token: a running Kodare then opens the folder and GNOME says it is ready.)
- The file manager's "Open With" lists Kodare for folders (under the other applications; Kodare never becomes the
  default for folders).
- WebKit's web-process sandbox: the diagnostics are right inside toolbox / distrobox containers, and the AppImage no
  longer fails to start when `WEBKIT_FORCE_SANDBOX=1` is set.
- Kodare recognises Claude Code in the upper terminal when fish is the login shell (fish ran it in the shell's own
  process group).
- The `.kodare` folder is hidden from the Files tab, search and Quick open; Settings › Explorer › Show the .kodare
  folder shows it.
- A project whose folder is not there at start (a drive not mounted yet) is no longer forgotten: Kodare says so and
  opens it again at the next start, until you remove it from the recent list (×).
- Opening a project on a network file system (NFS, SMB, sshfs and other FUSE mounts) says that changes made on another
  computer may not show until a refresh.
- Without a D-Bus session, a second Kodare of the same build no longer runs beside the first and overwrites its state:
  it says Kodare is already running and ends.
- A file's backups follow it when it is renamed or moved in the Explorer; a `cd` just before closing is remembered;
  temporary files a crash left in Kodare's own folders are cleaned up at the next start.
- The start screen lists the folders you opened recently: one click opens one again, a folder that is gone says
  **Not found** and × removes it from the list. The `+` after the project tabs offers them too, under **Open
  folder…**. The start screen and About Kodare link to the manual and the issue tracker; About says Kodare has no
  telemetry.
- Project tabs have a menu (right click, the context menu key or Shift+F10): Close, Close other projects, Move left,
  Move right, Copy path. A middle click closes a tab. Two projects with the same folder name show their parent folders.
  Many tabs scroll with a thin scrollbar below them and with the mouse wheel; the active tab stays in view.
- The window title names the active project (`my-project — Kodare`).
- Kodare starts faster: the main window loads about half the code it did before its first paint (the editors follow
  right after), and the Decision Inbox and Tasks windows load only their own. Copy diagnostics now says how long the
  start took and how much memory Kodare and its WebKit processes use.
- A window size saved on a large monitor is shrunk to fit a smaller screen at the next start.
- Terminal headers shorten only your own home folder to `~`, as `HOME` names it (also `/var/home/…` on Fedora Atomic
  and `/root`); another user's `/home/<name>` is shown in full.

### Terminals and Claude Code

- Terminal scrollback is at most 100 000 lines (it was 1 000 000; about 2.3 MB per 1 000 lines of a wide terminal),
  and a project left in the background for 10 minutes keeps the last 5 000 lines of each terminal, so many open
  projects no longer add up to gigabytes. A larger value in `settings.json` falls back to the default with a notice.

- The Claude widget always has a state line: without Kodare's hooks it says whether Claude Code runs in the
  project's Claude terminal at all, and Model, Effort and Compact say why they are off when it does not. A fresh
  install shows how to install the usage hook instead of "another session's snapshot", and the model and context say
  how old they are ("As of 3 min ago", dimmed when older than 5 minutes).
- The Claude widget's context is a bar (amber from 80 %) with Compact beside it. Model and Effort list their choices
  under **Switch to** with the running one marked; the lists can be changed with `claude.models` / `claude.efforts`
  in `settings.json`. A command waiting for Claude Code to be idle says so and has **Cancel**, and "Typed …" goes
  after a few seconds.
- Kodare warns at start when Claude Code's usage hook names a Kodare that is no longer there (moved, renamed AppImage,
  older install), and the Claude widget says so; Settings › Claude usage › Install repairs it.
- A late hook event can no longer make Kodare think a working Claude Code is idle (which could leave it out of the
  close question): the newest event wins.
- Typing goes to the terminal again after a click elsewhere: a click on a widget, a button, a tab, the statusbar or
  empty space gives the keyboard focus back to the terminal you last typed in (the Claude Code terminal by default);
  text fields, Documents, dialogs and the Explorer keep their focus. A click on a terminal's header focuses the
  terminal, and Ctrl+Shift+T focuses the Claude Code terminal from anywhere.
  It can be turned off in Settings › Terminal.
- Terminals have links and search: Ctrl+click opens a web address, or a project file printed as `path:line:column`
  in Documents at that line (other links are not followed); Ctrl+Shift+F finds text in the scrollback, with every
  match highlighted and counted.
- Ctrl+N in a terminal now goes to the shell (its next history line) instead of opening a new document; elsewhere it
  still opens one. Ctrl+P stays quick open everywhere.
- F6 / Shift+F6 move the keyboard focus to the next / previous panel (Explorer, Claude Code, Personal, Documents),
  back to where it was in that panel; hiding the panel that has the focus gives it to a terminal. "Focus the
  Explorer", "Focus the Personal terminal" and "Focus Documents" can get keys in Settings.
- A command palette: `>` in quick open (Ctrl+P) lists every action with its keys in force and runs the one you
  choose, followed by the keys of the terminals, the editor and the Explorer.
- The terminal menu's Zoom item, and the Documents panel's new-file button, show the keys in force when a shortcut
  is changed or turned off in Settings.
- Kodare's terminals keep your `PATH` order: installed packages no longer put `/usr/bin` before `~/.local/bin`,
  `~/.cargo/bin` or `/usr/local/bin`.
- `kodare-decision` follows a moved AI workspace in terminals that were already open.

- A folder Kodare has never opened asks before its terminals start ("Start the terminals in this folder?"; Trust and
  start, Start terminals, Not now). Folders opened before this version are not asked.
- When Claude Code is missing, the upper pane shows **Choose AI tool** instead of installing it on its own.
- Claude Code is asked to read the worklog at its start only in a project you trust; elsewhere the Claude Code
  terminal offers **Resume anyway**. When the terminal starts in a subfolder, the worklog lines name the right folder
  (`../workspace/worklog`).
- Checked against Claude Code 2.1.332: Kodare no longer types into its folder-trust and MCP-input dialogs, which have
  no numbered choices; a line ending in `\` plus Enter (a new line in Claude Code's prompt) still counts as unsent
  text until Claude Code reports the prompt sent; a `claude` you start by hand shows its state as unknown with a hint
  instead of the earlier session's; and the Agents widget and Settings' Test say "the output of Claude Code
  <version> was not understood" instead of showing an empty list when that output changes.
- When Claude Code has sent Kodare no hook event 30 seconds after it started, the Claude widget says its hooks may not
  work with that version (it names it) and that Kodare was tested with 2.1.332; Settings › Claude Code CLI names the
  tested version too.
- If Kodare's page stops (a web-process crash) it is reloaded with a notice; after an unclean exit the next start
  says so and offers Copy diagnostics.

- The Files tab lists the repository's Git worktrees in a "Worktrees" list: this project first, each with its folder
  name, its branch (or the commit it is detached at), where it is (`.claude/worktrees/…`, `../…`) and a mark only for
  what stands out (this project, main worktree, locked, missing); a click opens a worktree as a project tab, and its
  menu can show a worktree inside the project in the tree. A worktree folder in the tree carries its branch, and a
  long branch no longer hides the folder's name.

- A light theme: Settings › General › Appearance › Theme (Same as the system, Dark, Light). The default is **Same as
  the system**: Kodare follows the desktop's light or dark style live; when the desktop states no preference (GNOME's
  Default style) it is light, as GNOME's own apps are. Terminals (all 16 colours), editors, diagrams, file and tab icons switch live; Claude Code's own theme
  follows (can be turned off). In the AppImage, file dialogs and other GTK parts keep the look the desktop had when
  Kodare started (README › Appearance).
- Zoom and fonts: Settings › General › Appearance › **Zoom** (50–300 %, also Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0)
  scales every Kodare window; the terminal font keys Ctrl+= / - / 0 stay. The editor's font and size, and the
  terminals' font and cursor (block, bar or underline; blinking or not), are settings too, and every change applies
  at once to open terminals (which refit) and editors. Settings › Documents › **Open text files in** View or Edit lets
  code files open ready to edit (README › Appearance).
- The Git widget refreshes after saves and file changes; diffs refresh after a commit, show deleted files and renames,
  and colour `--` / `++` lines right.
- A project whose Claude Code is asking you or waiting for you shows a marker on its tab and in the statusbar; an
  optional desktop notification (Settings › Claude Code) tells you while Kodare is in the background.
- Settings › Claude Code › **Initialization prompt**: the instructions Kodare will give Claude Code to initialize a
  project's AI workspace. **Customize** makes your own copy in Kodare's config folder, used from then on and never
  replaced; Settings says when a newer bundled version exists, and **Reset to bundled** moves your copy aside without
  deleting it. The prompt is never read from a project.

### Git: commits, history, unpushed commits, stashes

- Large repositories: `git status` may take 30 s instead of 5 s; a repository's own untracked cache and a running
  Git fsmonitor daemon (`core.fsmonitor=true`) are used as your own Git uses them (a hook program never runs). When
  listing untracked files takes too long, the Git widget leaves them out for 10 minutes and says so, and a slow
  repository is refreshed less often.

- A commit opens as a document: message, author and date, parents, the changed files and each file's change in that
  commit (line numbers; a line opens the file there). From the Changelog, the Activity, the Git widget's last commit
  and the lists below.
- "Show Git history" in the Explorer's context menu lists the commits that changed a file, a folder or the project.
- The Git widget lists the commits not pushed yet and the stashes, on request. Everything stays read-only.
- The Git widget is easier to read: the branch line says "in sync with origin/main", "2 to push · 1 to pull" or
  "not pushed (no upstream)"; the last commit sits right under it; the changed files are grouped Conflicted /
  Staged / Changes / Untracked with a count each and a coloured letter per file (M, A, D, R, ?), the file name first
  and its folder after it, so a narrow panel no longer hides the name. Long lists show 15 files with "Show all".
- A changed file in the Git widget: a click shows its change, a double click (or Enter) keeps the tab open, and its
  menu (right click, the Menu key or Shift+F10) offers Show changes, Open file, Show history, Show in Explorer, Copy
  path and Copy relative path. The rows are one tab stop; the arrow keys move between them.
- The inline blame on the caret's line opens its commit on a click (or Ctrl+Alt+B), and can be turned off in
  Settings › Documents.

### Git and security

- Git 2.25 or newer works (also older than 2.45, e.g. Ubuntu 22.04 and Debian 12); a partial clone is refused there.
- Git calls also turn off index refresh hooks and every transport protocol a repository could allow.
- Kodare's web content runs in WebKit's sandbox (bubblewrap and a seccomp filter: no network, no home folder, no way
  to start programs) where bubblewrap works, in the RPM and .deb packages; About › Copy diagnostics says whether it is
  on and, if not, why. `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1` turns it off. With a very long `XDG_RUNTIME_DIR`
  (over 79 characters, too long for WebKit's socket) the sandbox stays off instead of Kodare failing to start.
- Programs started from the AppImage (terminals, git, links) no longer inherit the AppImage's library paths.
- Kodare keeps state files written by a newer Kodare instead of replacing them.
- Security problems can be reported privately through GitHub's private vulnerability reporting (or by e-mail); each
  report is acknowledged within 7 days, and fixes are announced as GitHub security advisories. SECURITY.md also says
  what Kodare does not protect against and which versions get fixes (the latest release).

### Activity

- The Activity tab also records decisions created, withdrawn and superseded, replies and resolved threads sent to
  GitHub, Jira comments, and renames, moves and trashes in the Explorer. A row opens what it names: a file, a commit,
  a decision, a pull request or a Jira issue.
- Rows are grouped under day headings, with "5 min ago" today and the exact time in the tooltip; the source is named
  only while all sources are shown, and the **Show** choice is kept per project.
- A run of one Claude Code session's state changes is one row ("busy ⇄ idle ×12, now idle") that opens to list them;
  past 300 rows the stream says how many older ones are not shown.
- The list is one Tab stop with arrow keys; the context menu (right click, the Menu key, Shift+F10) opens a row or
  copies its path, hash, ID, key or line.

### Changelog

- Pick a release in the Changelog tab (**Show**: Unreleased or one of the latest tags) to see what went into it;
  right after a release the empty list offers it. A picked release links to GitHub.
- Commits are one line each (subject, author, age) and can be used: Enter or a click opens the commit document, the
  context menu also copies the hash or subject or opens the commit on GitHub. The list is one Tab stop with arrow
  keys.
- A Git failure (a timeout, say) no longer replaces the list: the commits read before stay, marked stale.

### GitHub

- A project folder that holds several Git repositories can show them all in the GitHub widget: Settings › Project ›
  GitHub lists the github.com repositories of the Git repositories found under the folder (up to four folders deep,
  leaving out `node_modules`, `target`, hidden and excluded folders and never following a link), each with a
  checkbox, and the widget lists the pull requests, issues and notifications of the ticked ones, each row naming its
  repository. Until you tick others it shows the project folder's own repository, as before; at most 5 can be
  ticked.
- GitHub notifications can be marked as read from the widget: ✓ beside a notification or an unread pull request, or
  **Mark all as read** for the project's repositories (up to the newest notification shown, so one that arrives
  meanwhile stays unread). The row goes at once; if GitHub refuses, it comes back with a notice. Opening a pull
  request marks nothing as read.
- GitHub widget rows have two lines: the kind (PR, draft, issue, release, …) and the title, which may wrap, then the
  number, author and how long ago it changed (the local time in the tooltip); the full title is in the row's
  tooltip. Empty groups are hidden, and with nothing at all one line says "Nothing needs your attention in …". A
  project with one repository no longer repeats its name on every row.
- `gh auth login` in the widget's hints has a **Copy** button; a project without a GitHub repository (or outside
  Git) offers **Open GitHub settings**, where the widget can be hidden for it.
- Pull-request documents: Refresh says "Refreshing…" while it reads and the bar says when the page was read; the tab
  is titled "#12 · Title" once read; a closed pull request has its own badge.
- Pull-request documents say whether a pull request is ready: its checks (failed first, each with a link to its
  details), the review decision and whether it merges without conflicts. They list the changed files (+/−, GitHub's
  diff of each on request, "Open file" in the project) and the commits (each opens its commit document). Read-only:
  no merge or approve button.
- **Copy checkout command** copies `gh pr checkout N` (Kodare does not run it); the three clone buttons are folded
  under "Clone the repository…" and shown only when the project has no remote on the repository.
- A comment can be posted under a pull request's conversation, the way thread replies are: Preview, then **Publish
  to github.com**, sent once; it is recorded in the Activity tab.

### GitHub (fixed)

- The GitHub widget finds the project's repository behind a shorthand remote (`gh:owner/name` with `insteadOf`) or
  an SSH host alias of github.com (`git@github-work:owner/name` for a second account).
- Without Git, outside a Git repository or when Git fails, the widget says so instead of "No GitHub repository"; an
  expired or revoked `gh` login asks you to run `gh auth login` again, and a rate limit says until when GitHub asks
  you to wait. The hint for a missing `gh` links to cli.github.com instead of naming Fedora's command only.
- A pull request or issue is listed and counted once: a notification about an item already in the lists marks that
  row "unread" instead of appearing again; notification reasons are plain words ("mentioned", "your pull request").

### Jira

- A project can list its own Jira search instead of the issues assigned to you: Settings › Project › Jira › **Own
  search (JQL)** — the current sprint, a team's issues, a saved filter (`filter = 10001`). It only searches, with the
  same limits; the built query is shown as the field's placeholder. It can be shared with the project
  (`.kodare/config.json`).
- An issue's status pill in the Jira widget is a button (▾) that opens the status menu, as a right click on the row
  does; the menu names the issue (key and summary), opens at once with "Loading…", and gives the focus back to the
  row or pill when it closes. The moved row is marked for a moment.
- Rows show the summary on up to two lines with the key below it, and the full summary in the tooltip. The status
  choice above the list is one Tab stop moved with the arrow keys, and is remembered per project while Kodare runs.
- When Jira does not answer a status change in time (or answers with a server error), Kodare reads the issue again
  and says whether it moved, did not move, or is unknown; the change is never sent twice. An expired token (401) or
  a rate limit says plainly that nothing moved.
- Settings › Jira: the token row names the site it is kept for; "Save token" waits until a changed site is saved
  (the token is kept per site); a refused token stays in the field; a saved token is tested at once. The order of
  the first set-up is stated, with a link to Atlassian's API-token page.
- Jira not set up, a site to confirm, a refused token or a refused filter now offer **Open Jira settings** (in the
  widget, also under "Could not refresh", and in an issue document), which opens Settings at the Jira section; what
  is missing is named as in the form ("the site, your e-mail and the API token") instead of by setting keys.
- Jira issue documents: Refresh says "Refreshing…" while it reads and the bar says when the issue was read; the tab
  is titled "ABC-123 · Summary" once read.
- Jira rows show the issue type, the priority and how long ago the issue changed under the summary. A right click (or
  the context menu key) on a row offers **Open in browser**, **Copy key**, **Copy link** and **Copy branch name**
  (`ABC-123-summary-in-kebab-case`) above the status changes.
- An issue document has a Details block: type, priority, assignee, reporter, labels, due date, created and updated;
  the parent, subtasks and linked issues open their own document; attachments are listed by name and size and open
  in the browser (Kodare never downloads them). **Copy ▾** copies the key, the link, a branch name or the issue as
  Markdown (for pasting into Claude Code). A link in the text to another issue on the same Jira site opens it in
  Kodare.
- Comments: the document now really shows the newest 100 (it could show older ones while saying "the newest"), says
  how many there are in all ("the newest 100 of 240"), and **Load older comments** reads the next ones. If the
  comments cannot be read, the issue is still shown, with the reason.
- Jira text shows checklists as checkboxes, decisions as a marked list, expand sections with their title, layout
  columns one after the other and dates as `2026-11-30` (they were hidden or shown as milliseconds); a numbered list
  keeps its start number, and a `|` in code inside a table no longer splits the cell.

### Installing

- Kodare's app id is now `app.kodare.Kodare` in every package (it was `se.kodare.app`): WebKit's data folder is
  `~/.local/share/app.kodare.Kodare` — the first start moves the old `~/.local/share/se.kodare.app` there. Your
  settings and projects (`~/.config/kodare`) are not affected. Starting the new version while the previous one still
  runs brings the running one to the front, as before; quit it and start Kodare again to run the new version.
- `kodare --version` and `kodare --help`; an unknown option is refused with the help instead of being ignored.
- Man pages for the four commands (`man kodare`, `man kodare-decision`, `man kodare-task`, `man kodare-statusline`),
  with the same text as their `--help`; `kodare-statusline` has `--help` and `--version` too.
- A blank, black or garbled window on some graphics drivers no longer needs a shell variable: start Kodare with
  `kodare --safe-rendering`, and if that helps turn on Settings › General › System › **Safe rendering** for every
  start. It applies at the next start and only to Kodare's own window (programs started from its terminals keep
  their rendering); Kodare never turns it on by itself. Copy diagnostics names the rendering in force.
- The README states the desktops: KDE Plasma and GNOME on Wayland are tested, X11 should work.
- Starting Kodare while a running one does not respond no longer does nothing: after 8 seconds it asks whether to
  wait or to end the running Kodare and start again.
- Problems Kodare handled but a bug report needs (a state file it could not write, a watcher that did not start) are
  in the local log too, so Copy diagnostics shows them; the window's errors are capped per hour instead of 50 per run.
- An opt-in check for new versions (Settings › General › Updates, off by default) and About › Check for updates:
  one anonymous request to kodare.app, nothing about you or your computer.
- Releases are signed (`SHA256SUMS.asc`), carry GitHub build provenance attestations and SBOMs; README › Verify a
  download.
- A signed apt repository for Ubuntu and Debian at kodare.app/apt (the same key as the dnf repository).
- The RPM and the .deb declare the glibc they need (2.34 or newer), so a too-old system refuses them instead of
  installing a Kodare that does not start; the RPM asks for the D-Bus library by its file name, which every RPM
  distribution provides. README › Requirements states the AppImage's FUSE need correctly (`fusermount3` or
  `fusermount`, not `libfuse2`).
- README › Install: Silverblue, Kinoite and Bazzite (the AppImage, or the RPM layered with rpm-ostree from the dnf
  repository), and Gear Lever or AppImageLauncher for the AppImage's menu entry.
- The AppImage's own WebKitGTK has a refresh rule: a rebuilt AppImage within 7 days of an Ubuntu 22.04 WebKitGTK
  security update, and at least monthly; each release names the version it bundles (SECURITY.md › Dependencies).
- Pull-request, Jira and decision text show Mermaid diagrams as code; Kodare's config folder and files are private
  to you (0700 / 0600).

### Documents

- Settings files (`.env`, `.env.*`, `.properties`, `.ini`, `.conf`, `.cfg`, `.editorconfig`) open in a Settings
  view: one row per setting with an input that fits its value (on/off, number, path, text), the comment above it as
  its description, grouped by `[section]`, with a filter. Save writes the change and Reset drops it; only the changed
  values are touched, so comments, order, spacing and quotes stay. Names that look secret (`*_KEY`, `*_TOKEN`,
  passwords) are masked until you choose Show. "Restore backup…" is in the view's bar. Edit and Diff are one click
  away, as before.

- A text file over 50 MB opens by its first 5 MB (whole lines), read-only, with its size named, instead of "too
  large to show". Text over 5 MB and files with a line over 200 000 characters (minified code) are shown without
  syntax highlighting, so they open and scroll quickly.

- Files with mixed or CR-only line endings keep each line's ending when edited, and undoing back to the file makes
  the tab clean again.
- Find (Ctrl+F), replace (Ctrl+H), go to line (Ctrl+G) and F3 / Shift+F3 in the code and Markdown editors; read-only
  views find but do not replace.
- A read-only file stays read-only in its tab until you choose "Edit anyway"; saving keeps its permissions.
- The project's `.editorconfig` is followed: its indentation for Tab and Enter, and on save its trailing whitespace,
  final line break and line endings — only what it asks for; without one, a save writes exactly what you typed.
  **Format** in Edit applies the same rules at once, as one undo step. `charset` is checked, not converted.
- Text that is not UTF-8 is shown instead of being called binary: UTF-16 (with a byte-order mark), Windows-1252 /
  Latin-1, and UTF-8 with a few invalid bytes open read-only with the encoding named, and search finds text in
  them. A binary or too large file offers **Show in file manager**.
- Safer saving: **Save as…** (Ctrl+Alt+S, the tab menu, and the banner of a save that failed) writes a document to a
  new file in the project and the tab follows it; a file changed on disk under unsaved changes can be **compared**
  with your version before you choose (also "Compare with disk" in the tab menu, and after a draft is restored over
  a changed file), or kept as **Save mine as…**. "Reload from disk" in the tab menu and F5 in the Explorer re-check
  open documents when changes on disk are not noticed. Search in files covers the unsaved text of open documents,
  marked "unsaved".
- Discarding a recovered draft, all drafts, or turning drafts off asks first.
- Pull-request and Jira documents keep a reply being written, their place and their content when you switch tabs;
  a failed refresh keeps what was shown.
- Syntax highlighting for more languages, in the editor and in Markdown code blocks: HTML, CSS, SCSS, Less, Sass,
  XML (SVG, project files), Go, C, C++, Java, C#, Kotlin, Scala, Dart, Ruby, Dockerfile, diff / patch, INI and
  properties files, Lua, Swift, PowerShell, Perl, Protocol Buffers, CMake, nginx, Groovy / Gradle and R. Scripts
  without an extension are also recognised by a Ruby, Perl, Lua or PowerShell `#!` line. The less common languages
  load the first time they are needed.
- Editing basics: Tab and Shift+Tab indent and outdent in Edit, with the file's own indentation (tabs or its number
  of spaces, shown beside the mode buttons) — Escape then Tab leaves the editor; a **Wrap** switch per tab (on for
  Markdown, text and logs); the matching bracket highlighted; several cursors (Ctrl+click, Ctrl+Alt+Up / Down,
  Ctrl+D, Alt+drag for a column); folding beside the line numbers (Ctrl+Shift+[ / ]). Settings › Documents › **Tab
  width** sets how wide tabs are shown.
- Markdown looks as it does on GitHub: footnotes, alerts (`> [!NOTE]` …), table column alignment, and front matter
  (`---` at the top, as in Claude Code's skills and agents) as a labelled block instead of a rule and a heading. A
  small fixed set of HTML is shown as HTML — `<br>`, `<details>` / `<summary>`, `<kbd>`, `<sub>`, `<sup>`, `<img>`
  from the project and `align` — everything else stays text; HTML comments are hidden. Links to `other.md#heading`
  open the file at that heading. The outline is nested by heading level in both previews.
- The editable Markdown preview creates structure: `# `, `- `, `1. `, `> `, ` ``` `, `[ ] `, `[text](url)` and
  `[^1]` turn into headings, lists, quotes, code blocks, tasks, links and footnote references as you type, Ctrl+Alt+1
  … 6 make headings, and a line `| a | b |` + Enter starts a table. Tables are edited cell by cell (Tab, Shift+Tab,
  Enter) and written back in the style they were written in; images in tables and HTML blocks are shown.
- Invisible and direction-changing characters (zero-width spaces, right-to-left overrides and the like) are shown in
  the editor and in rendered Markdown, pull requests, Jira issues and decisions, so text cannot read differently
  than it is.
- Document tabs from the keyboard, while Documents has the focus (a terminal keeps the keys): Ctrl+W closes the tab,
  Ctrl+Shift+W reopens the last closed one with its mode and place, Ctrl+PageDown / PageUp go to the next / previous
  tab, Ctrl+Shift+E switches between Edit and the document's view, Ctrl+Shift+S saves all. These and Save / Save as…
  are listed in Settings › Keyboard shortcuts, where they can be changed, and in the command palette.
- Tabs can be dragged to another place (or moved with Ctrl+Shift+Left / Right); **▾** at the end of the tab row lists
  the open tabs. Tabs of files with the same name show the folder that tells them apart (`mod.rs — fs`).
- Pull-request tabs come back after a restart, waiting for **Load pull request**, like Jira issues.
- An untitled document no longer offers View and Diff; "Close others" is off when the only other tab is Settings;
  JavaScript's Formatted / As written sit in the same bar as the modes.
- CSV tables find the separator in the file: `;`-separated files (as Excel saves them in Swedish and most European
  locales), tabs and `|` are split right; **Separator** in the bar picks another for the tab.
- Images show their size in pixels and on disk, on a checkerboard where they are transparent, and zoom: **Fit**,
  **100%**, − / +, Ctrl+wheel, and `+` / `-` / `0` while the image has the focus, where the arrow keys scroll it.
- PDFs: type a page number and press Enter to go there; `+` / `-` / `0` zoom and fit while the pages have the focus,
  as does Ctrl+wheel; a PDF opens at the page where you left it, also after a restart.

### Explorer

- Several files can be selected: Ctrl+click, Shift+click, Shift+arrows, Ctrl+A (Ctrl+arrows and Ctrl+Space pick rows
  apart). Cut, copy, paste, drag and Move to trash act on all of them; the trash question says how many and names
  them; Copy paths copies one per line.
- Typing a name's first letters goes to it; PageUp / PageDown move a page; the context menu shows the keys (F2,
  Delete, Ctrl+X / C / V).
- Ctrl+Shift+H (changeable in Settings) goes to Search in files from anywhere, Ctrl+F from the file tree.

### Tasks

- Tasks: a project's own task list in its AI workspace (`workspace/tasks/`, one Markdown file per task and the
  backlog's order in `backlog.yaml`), kept by Claude Code with the new `kodare-task` command (installed beside
  `kodare-decision`; `tasks/README.md`, which Kodare writes, gives Claude Code the rules) and shown live in Kodare.
  Five statuses: Todo, In Progress, In Review, Blocked (with a reason) and Done; one task in progress per agent.
- The Tasks tab (beside Workspace, once the project has tasks) lists them in five groups with the number in progress
  as its badge; reorder the backlog by dragging or with Alt+↑ / Alt+↓ / Alt+Home / Alt+End (the top is the next one
  Claude takes), add a task with the field at the top of Todo (it joins the bottom of the backlog), change a status
  from the context menu. The Tasks widget in
  the Workspace tab shows what is in progress, blocked or in review and the next three. Settings › Project › Widgets
  shows or hides the Tasks widget, the Tasks tab, the Decisions widget and the Decisions tab each on its own (a
  widget you had hidden keeps its tab hidden too).
- When Kodare starts Claude Code, its first prompt also names its task in progress and asks whether to continue with
  it. its title, status, assignee, labels, references and blocked reason as fields; the
  description and "Done when" shown as Markdown with Edit to change them (Save or Ctrl+S); the log, with a comment
  box that adds your line to it. Changing the status asks for a reason for Blocked. Changes Claude Code makes show
  within two seconds, and your unsaved edits are kept (only the fields you changed are saved). Esc goes back to the
  task's row. Closing the task's tab, its project or Kodare with unsaved edits asks first (Save / Discard / Cancel),
  as for a file.
- The Tasks window (the widget's or tab's "Open Tasks window", or `kodare --tasks`) shows the project's tasks as a
  kanban board — Todo in backlog order, In Progress, Blocked, In Review and the latest 20 Done — for a second screen.
  Drag a card to reorder the backlog or to change its status, or use Alt+arrow keys; a card opens the task beside
  the board, where it can be edited and commented as in the main window (Esc closes it; **Open in main window** opens
  it there). The Tasks and Decision Inbox windows are titled "Tasks — Kodare" and "Decisions — Kodare". Like the
  Decision Inbox window it follows the active project tab unless you pick a project, can stay
  on top, can open again at start, and remembers where it was. The desktop menu entry has a "Tasks" action for it,
  beside "Decision Inbox".
- Tasks can be archived and deleted. A done task moves to `tasks/archive/<year>/` by itself 30 days after its last
  change (Settings › General › Decisions and tasks › Archive done tasks after (days); 0: never), or at once with Archive in its menu or its
  document; the Tasks tab's folded **Archived** group lists them and opens them read-only. **Delete…** (in the Tasks
  tab's and the widget's row menu and in the task's document) asks first and removes the task for good; its ID is
  never used again (`tasks/deleted.yaml`). Claude Code can archive a done task (`kodare-task archive`) but does not delete tasks:
  `kodare-task delete <id> --as user` is yours.

### Decisions

- When you answer or correct a decision (or Claude's proposal is accepted), Kodare tells the project's Claude Code with
  one line — "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`." — typed only once Claude
  Code is idle with nothing typed in its prompt. On by default; Settings › General › AI workspace › Telling Claude
  Code turns it off.
- `kodare-decision wait DEC-000012 [--timeout 15m]` waits until you have answered, then prints the answer, so Claude
  Code can wait for you on purpose (exit 3 when the time ran out). The decisions README (v4) describes both.

- **Use the recommendation:** each of Claude's recommendations in the answer form has a **Use this** button, and
  **Use Claude's recommendations for the unanswered questions** above the questions fills every question you have
  not answered yet. Nothing is chosen until you click, and the answer still goes through Review and the
  confirmation before it is saved.
- After saving, **Next waiting decision (N left)** takes you to the next one (blocking first); the Decision Inbox
  window moves on by itself and says so. "Nothing else is waiting for you" when it was the last.
- **Review answer…** can be clicked while questions are missing: it shows and focuses them, and the line beside it
  names them (each a link to its question).
- Auto mode's level shows where the decisions are: "Auto: Normal · 10 s" (or "Auto: Off") in the Decisions widget
  and the Decision Inbox window; a click opens its setting.
- New shortcuts **Open the next waiting decision** and **Open the Decision Inbox window**, off by default:
  Settings › Keyboard shortcuts offers Ctrl+Alt+N and Ctrl+Alt+I with one click.
- Decisions widget rows show their ID, Recent rows when they were answered ("Answered · 2 h ago"), a counting row
  has **Pause**, and a row's context menu (right click, the Menu key, Shift+F10) opens it, opens it in the Inbox
  window or copies its ID.
- "Blocking" is amber everywhere (red stays for errors).
- A **Decisions** tab beside Workspace and Tasks (once the project has a `decisions/` folder) lists the decisions
  waiting for you (blocking first) with the pending count as its badge, then every invalid file and the latest
  answered, withdrawn and superseded decisions; a row opens the decision, and **Open Decision Inbox window** and
  History are at the bottom. The Decisions widget in the Workspace tab stays.
- The Decision Inbox window's "Always on top" and "Open at start" are in a **Window** menu; its close question has
  the common order (Discard and close, then Keep editing, focused).
- In a narrow form the preview of an option shows right under it, and the key hint folds behind **?**.
- `kodare-decision list` and `show` now say where each answer came from, as History does: "answered in Kodare", or
  "external — no Kodare record on this machine" for an answer file Kodare has no record of here (one that came with
  the repository, was written by hand, or was answered on another machine). Claude asks you before it acts on an
  external answer. The decisions folder's README (version 2) says so; Initialize structure (Settings › Project)
  reports the newer version for an existing folder.
- An answer file Git merged with conflict markers (the same decision answered on two machines) is named:
  `kodare-decision validate` reports `merge_conflict` at the first marker, and the README explains what to do.
- Auto mode no longer reads the backend's English wording to tell "not yet" and "paused" from other refusals.
- **Archive:** settled decisions no longer pile up. Claude Code marks a decision it has acted on with the new
  `kodare-decision used DEC-…` (a `DEC-…used.yaml` file naming the answer version), and Kodare then moves the
  decision with all its files, unchanged, into `decisions/archive/<year>/DEC-…/`. Answered, withdrawn and superseded
  decisions Claude does not mark move after the number of days set in Settings › General › AI workspace › Decision
  archive (default 30; 0 turns archiving off). History shows them under **Archived** (read-only; no correction), the
  "Answered in Kodare" marks stay, and archived IDs are never reused. `kodare-decision list --archived` and `show`
  read the archive. The decisions folder's README (version 3) explains it.

### Workspace and windows

- Text in widgets, notices, the diff and dialogs can be selected and copied; selecting text in a row does not open it.
- Notices have levels: info (blue edge, such as "Copied …") goes away by itself after a few seconds unless the
  pointer or the focus is on the notices, warnings (amber) and errors (red, announced at once to screen readers) stay
  until dismissed. At most eight are kept, a tall stack scrolls, and "Dismiss all" clears them.
- Desktop notifications for new decisions are capped: more than three within a minute become one "Several decisions
  need your decision" notification, which opens the Decision Inbox.
- An error in one part of the window shows an error card there (with Copy diagnostics and Reload) instead of a blank
  window.
- Closing asks about a Settings field you were still typing in.
- Widget states that Settings fix have a button to the right section: "No widgets to show" opens Settings ›
  Widgets, and the Claude widget without the usage hook opens Settings › Claude usage (from the keyboard the focus
  moves there too). Their texts name the settings as the form does, not by their keys.
- The statusbar's fields are buttons: Git opens the Git widget, Claude the Agents widget, usage Settings › Claude
  usage, and "Claude: asking in …" switches to that project; their details are read by screen readers. The Git field
  shows ahead / behind and a rebase or merge in progress; usage turns amber from 80 % and red from 95 %, and a number
  from before a window reset is marked "(old)". In a narrow window fields are hidden in a fixed order (version,
  clock, usage, Claude) instead of being cut off.
- The Decision Inbox window keeps unsent answers when the main window reloads; Refresh on Decisions reads the
  folder again.
- The Agents widget marks the session in the project's Claude terminal and shows its state at once (busy, asking
  you, waiting for you), as the Claude widget does; its count and the statusbar's Claude field agree with it. States
  are chips beside the names, and sessions that need you come first. A row's ⋯ button (or a right click, the Menu
  key, Shift+F10) copies the session ID or `claude --resume <id>`. The background-task note is one line, and "Claude
  Code was not found" has an Open Settings button.
- A collapsed GitHub or Jira widget keeps its count right: it checks again every 15 minutes in the background. A
  collapsed widget shows how old its count is ("12 min ago") and dims a count that is out of date or whose last
  refresh failed; Refresh on a collapsed widget reads it once. The refresh button's tooltip says when the data was
  read ("Refresh (updated 3 min ago)").
- The widgets say their shared states the same way ("Could not refresh: … Showing what was read 3 min ago.", "Git was
  not found on PATH. Install Git to see …", "then press Refresh (⟳)"), and the Agents widget's start times are
  relative ("started 5 min ago", the exact time in the tooltip) like the other lists.
- Each widget's header has a ⋯ menu: Settings for this widget, Move up, Move down and Hide (the tabs: Settings and
  Hide); its first line says when the data was read.
- Settings › Project › Widgets › New projects: **Use these choices for new projects** makes this project's widgets
  the default for projects that have not chosen their own, and **Copy the widgets from** takes another open
  project's widgets.
- The keyboard: every control shows the same accent focus ring, also the project and document tabs, the bottom bar
  and the widget headers, in both themes. The Jira and GitHub lists are one Tab stop each (arrow keys, Home, End; →
  reaches a row's status or **Mark as read** button), like the other widgets. The splitters between the panels can be
  focused with Tab and moved with the arrow keys (Shift: further); Enter or a double click puts one back at its
  default. Tab in a dialog now reaches its links (About Kodare). The decision history's Open / Answered / All is one
  Tab stop with the arrow keys. Hovering an option with a preview shows the preview without moving the keyboard's
  place.

### Settings

- Settings › KODARE.md offers **Kodare's section**: a part at the top of the file, written by Kodare, that tells
  Claude Code (and other AI agents) about the IDE, the AI workspace, the Decision Inbox, tasks and the worklog, with
  the default shortcuts and the file types' views. "Add" / "Update" put it into the text, and Save writes the file
  as before; the rest of the file stays yours. If you changed the section by hand, Kodare shows the change and
  replaces it only when you confirm; broken markers are explained, never fixed for you.
- Settings › CLAUDE.md adds **Kodare's block** at the end of the project's CLAUDE.md: a few lines that point Claude
  Code to KODARE.md, the AI workspace, its decisions, tasks and worklog. A missing CLAUDE.md is created with only the
  block; a change to an existing one is shown as a diff first and written only when you confirm (with a backup).
- Ctrl+P follows _Show excluded files_ (Settings › Explorer) as the Explorer and search do; an old per-project value no
  longer makes it list excluded files.
- Whether a change was saved, or why not, is said next to the setting you changed, and a refused value is not left
  in its field.
- A keyboard shortcut needs Ctrl, Alt or Meta (only F1–F24 may be used alone), so a shortcut can no longer take a
  plain key from the terminals; shortcuts with Space (such as Ctrl+Space) now work.
- _Settings files_ (Settings › General, and This project) shows where each settings file is, with Copy path, Show in
  file manager and, for a project's files, Open.
- A mistyped key inside a known section of a settings file (`"terminal": { "fontSzie": 14 }`) is reported, with the
  key it probably meant.
- Resetting a setting keeps the order of the other keys in the settings file.
- `integration.autoInstall`, which did nothing, is no longer read.
- The Explorer's settings are under Explorer, the Documents settings together under Documents.
- Settings open with no folder open: Ctrl+, or **Settings** on the start screen shows the global settings, with a way
  back to the start screen.
- A project's own excluded files (patterns added to the global ones) can be set in Settings › Project › This project ›
  _Excluded files_, and are shared with the project in `.kodare/config.json` unless this machine's
  `.kodare/settings.json` sets them.

## 26.4.0373 — first public release (beta, 2026-11-28)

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
- Widgets for Claude Code sessions and, opt-in through Claude Code's statusline, usage and limits.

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
