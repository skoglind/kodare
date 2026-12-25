# Changelog

User-facing changes in each release of Kodare. Releases and their packages:
<https://github.com/skoglind/kodare/releases>.

## 26.4.3684 (2026-12-25)

### Start, close and crash

- **A restart brings you back to where you were:** each document's cursor, selection, folded code, zoom and scroll; diffs,
  commits and Git history; the left tabs' rows and searches; the terminal or panel you worked in; and the other windows that
  were open. The window comes back on its monitor (not on Wayland, where the desktop places windows).
- **Unsaved text comes back by itself:** documents, half-written answers, task changes and comments are there again after you
  close Kodare, log out or it crashes, unless the file has changed since. The text is kept privately on your computer until you
  save or discard it; turn it off with **Keep drafts** in Settings.
- **Unsaved text from a crash is no longer written over** when you type in the same file, or in a new document, before Kodare
  has offered it back.
- **Claude Code goes on where you left it:** open Kodare or a project again and the same conversation is there. Nothing is sent
  before you write. `/clear` starts a new one. After a crash the terminal offers **Go on**, which knows which agents ran, the
  branch and the task, or **Start fresh**.
- **The terminals survive a crash of Kodare's page,** with their last 5,000 lines. After the fourth crash within a minute
  Kodare asks whether to try again or to close.
- **The terminals can survive all of Kodare (Linux, on trial):** turn on **Keep terminals running without the window** in
  Settings › Global › Advanced.
  - When you close Kodare it asks: **Keep running**, or **Save and end**; the answer can be remembered for the project. A
    logout or a restart of the computer still ends them.
  - An icon beside the clock shows whether Claude Code works, waits for you or asks. Its menu opens Kodare and its windows, and
    ends the terminals. GNOME needs an extension for such icons.
  - With no window open Kodare goes on as before: your usage rules stay in force, Claude Code hears of what you last answered
    or sent back, saves its status when it has been idle, and you get the notices you have turned on.
  - `kodare --service status` says what runs there, and `kodare --service stop` ends it.
- **When the computer runs out of memory, Kodare stays open (Linux with systemd):** the program that Linux ends in a terminal
  ends alone, and a notice says which it was.
- **The worklog is saved before a close again** in a project whose AI workspace is `.kodare`, and a close waits no longer than it
  must.
- **You are told when the saved state could not be read,** and where the old file is. A project folder that is missing at the
  start is told once, with **Do not try again**.
- **A project that was away keeps its place among the tabs** when its folder, on a drive for instance, is there again.
- **Restart shell asks first** when a program runs in the terminal, and so does **End** at the terminals of a project that is
  not open.
- Starting Kodare right after closing it works, and a Kodare that hangs and cannot be ended is told of.

### New projects

- **The guide at the first start is one step shorter:** GitHub and Jira are set up from their widgets.
- **A cloned project finds its tasks and decisions** when they are shared in Git. Before, Kodare offered to make a second AI
  workspace.
- **One question at a time:** first whether you trust the project, then whether to set it up. Nothing is written in the folder
  until you trust it. After **Not now** the terminals offer **Start terminals** and **Trust…**.
- **One button, Set up,** for everything that is missing, then **Fill it in…** as the next step. **Later** is remembered; **Set
  up** stays in Settings › Project.
- **A project cannot make Kodare contact a file server on Windows** before you trust it: Windows would have sent your login to
  that server. A project that is itself on a share works as before.
- **More folders are refused as an AI workspace:** the system folders of macOS, and those where AWS, Azure, Google Cloud, Docker
  and Kubernetes keep your keys.
- **"Resume anyway" is now "Read the worklog".** The guide says what tasks, decisions and the worklog are for, and that Claude
  Code needs an Anthropic account.

### Everywhere

- **What waits for you, in one list:** the status bar counts questions, stopped sessions, decisions and tasks to review in all open projects. Press it for the list;
  a row takes you there, and **Back to …** takes you back.
- **The task or decision that is open has a clear frame** in every list, so that it is not mistaken for a row coloured by its status.
- **Choose dark colours, light colours and an accent colour** in Settings › Global › Appearance. Small text is easier to read in
  all of them, what is chosen has an edge in the accent colour, and no text is faded until it is hard to read.
- **Git and your Claude usage at a glance:** a click on them in the status bar opens a small box: the branch, what is not
  committed and what there is to push or pull; both quotas and when they reset.
- **See how much Kodare loads the computer:** the status bar shows the memory and processor that Kodare and its terminals use; a
  click shows it per project and terminal. A notice comes before the memory is full.
- **Look through a list without filling the tab row:** a click on a task, decision, commit, issue, pull request or picture opens
  it in the preview tab. A double click or Enter keeps it.
- **Go to file also finds tasks and decisions:** type a number (`491`) or words of the title in Ctrl+P.
- **More from the keyboard:** commands in Ctrl+P after `>` that show Tasks, Decisions, Widgets or Files, restart the shell and
  clear the terminal. All shortcuts are listed in the **?** at the end of the project tabs. The arrow keys work in every list and
  Home, End and first letters in menus; F6 reaches the whole window, and a line marks the terminal that has the keyboard.
- **The keyboard keeps its place** after a menu, a dialog, a rename, a row that goes away and a button that is at work. In the
  usage rules the arrow keys move between the choices, and Space chooses.
- **With a screen reader (Orca on Linux):** the page no longer ends and loads again when Orca reads the editor or a notice. What
  Kodare tells in passing is heard, a question is said once with the key that goes to it, lists and trees are read by name, and a
  setting is read with its hint and why a value was refused.
- **Hidden characters show everywhere:** what is invisible or turns the text around is marked in file names, titles, notices and
  what `kodare-decision` and `kodare-task` print, also the kinds that only an AI reads.
- **A link shows where it leads,** and Kodare asks before it opens one whose text is the address of another site. A link that
  cannot be opened says so.
- **You are told also when you leave later:** a decision or a question from Claude Code that still waits when Kodare has been left
  alone for two minutes gives a desktop notification.
- **The same words and menus everywhere:** a decision without an answer is "open", and amber only when it blocks. Tasks,
  decisions and GitHub rows have a right-click menu; archiving a task, **Do not tell** and removed usage rules have **Undo**.
  Texts are shorter and say what to do.
- **Projects you are not looking at rest,** and while the window is minimised only the memory is watched.
- Too narrow for their words, the tabs of the left panel become icons with their counts.
- The terminals' cursor does not blink when the system asks for less motion.
- **About Kodare** names the licence and says that Kodare is independent of Anthropic.

### Documents and Files

- **Network drives such as sshfs and NFS:** new documents can be saved there, and files renamed, moved and put in the trash.
  Still nothing is overwritten.
- **From a line in a diff:** copy `src/app.ts:12`, or write a **Comment…** for Claude Code about it or all the lines you selected.
  You see the exact text and send it, also while Claude Code works.
- **Comments you have begun are not lost** when you cancel, change tab or restart Kodare, nor is a reason or a **Send back…** that
  could not be saved.
- **Long diffs open quickly:** the first 2,000 lines are shown, with **Show more** below them. The history, blame and changes of a
  file in a large repository get 30 seconds instead of 5.
- **Search in files finds exactly what you type,** also `*` and `?`. Three buttons: match case, whole word and regular expression.
- **Search in files says how many text files over 5 MB it left out.** Before, "No matches" could be untrue.
- **Diagrams are drawn by Mermaid 13:** they look a little different, keep their own size and scroll sideways. A diagram's own
  `themeCSS` no longer has any effect; `themeVariables` still has. They are drawn in a sealed box, apart from your terminals.
- **A drawing that could freeze the window waits for your click:** an SVG that draws itself many times over is not drawn before
  you press **Show it**.
- **`.kodare` shows in Files,** dimmed and last. Search and Go to file still leave it out. To hide it, add `/.kodare/` to the
  project's excluded files.
- **The Worktrees list shows what is going on and opens nothing.** New in its menu is **Ask Claude Code to clean up…**: it checks
  whether the worktree can go without anything being lost, and removes it or says why not.
- **Tasks, decisions and commits named in a Markdown file** are links in its preview.
- **Save pressed while the file is still being saved counts,** and a log that is written all the time is read at most twice a
  second.
- The folders in Save as work as the Explorer does. A copy of `a.tar.gz` is `a copy.tar.gz`. A folder with links can be copied on
  Windows, and Kodare says in plain words why the trash cannot be used.

### Pictures

- **See the pictures Claude Code makes for you:** what it saves in `.kodare/pictures/` shows at once in the new Pictures widget.
  After 30 days they go to the trash, except those you keep; change it under Settings › Global › Agent. Update `KODARE.md`
  in Settings to tell Claude Code of the folder.
- **Say what you think of a picture:** approve or reject it with a comment, and Claude Code is told.
- **Show Claude Code a screenshot:** **Paste picture** in the widget's menu (or Ctrl+V) saves the clipboard's picture; write what it is
  about and send. In Claude Code's terminal Ctrl+Shift+V and Paste now attach a picture as Ctrl+V does. **Take a screenshot** in
  the menu of the icon beside the clock, or `kodare --screenshot`, takes one of the whole screen (Linux).

### Tasks

- **Ask Claude Code to do this:** a button on an opened task in Todo. It gives Claude Code the task, and starts Claude Code first if it
  does not run.
- **Tasks in progress are counted for each agent:** the main session and each parallel agent have your limit for themselves. With 3
  per agent and 5 at work, up to 15 are in progress at the same time. The board, the opened task and its log say which agent has a task.
- **Show all** below the latest 20 done tasks, in the Tasks tab and on the board.
- **A blocked task shows its title only** in the Tasks tab and on the board; why it is blocked is in the opened task.
- **Claude Code is told when you move a task** to another status, by dragging, in a menu or in the task: once it is idle, and several
  moves in one line. Update `KODARE.md` in Settings to tell it what to do then.
- **You see which tasks wait for you:** the number on the Tasks tab counts the tasks in review, and the project's tab shows it
  too. What was done stands above **Approve**, and **Next to review** opens the next one.
- **Claude Code is told when you send a task back,** once it is idle. The comment box is a note for the log, which it is not told
  about.
- **You choose what Claude Code may do with the task list:** how many tasks each agent may have in progress (1 to 20), whether it may
  change a task in review, and whether it may reorder the backlog (off by default), for all projects or one (Settings › Global or
  Project › Tasks). `kodare-task` refuses the rest and says why; `kodare-task move` changes the order. If the settings file cannot
  be read, the strictest rules hold.
- **Easier to read and add:** the number stands first in bold, the title may take two lines, and **Add and describe…**, or
  Shift+Enter, opens a new task with the description ready to write.
- **A text that Claude Code changed while you edited it is shown under yours,** with **Use this**. Before, Save replaced it and you
  never saw it.
- **Two tasks with the same number, made on two branches, are both kept:** Kodare names the next free number. Before, it said to
  keep one version, which lost a task.
- **Tasks from a newer Kodare can be read,** a task that cannot be changed says why, and `kodare-task validate` finds everything
  that would stop a change, with its line.

### Decisions

- **Ctrl+Alt+N goes to the next open decision** (Cmd+Option+N on macOS), also from a terminal. Keys you had chosen or taken away stay so.
- **A question mark in a speech bubble is the sign of Decisions,** in its tab and on an open decision, and _Use all recommendations_
  looks like a button.
- **An opened decision is easier to read and answer:** why Claude asks comes first, a long background is folded, and what Claude
  recommends stands in the option it is about. The bar at the bottom says how many questions are left.
- **An answered decision shows your answer,** and whether Claude Code has been told or has used it.
- **Answer in the chat when you want to:** ask Claude Code to go through the waiting decisions, and it reads them out one at a time
  and records what you say. The answer counts at once, is marked "Answered in the chat" with your own words, and can be corrected
  in Kodare.
- **Next open decision goes on to your other projects** and past one you want to think about, and **Back to …** takes you back.
- **Notices of new decisions no longer pile up,** and one goes when you open its decision.
- **`kodare-decision wait` ends when the answer is invalid.** Before, it waited until its time limit, or for ever.

### Claude Code and other agents

- **The upper terminal can start another agent than Claude Code:** Codex, Copilot CLI, opencode, Qwen Code or Antigravity CLI, for
  all projects or for one (Settings › Global or Project › **Agent**, once installed). Kodare shows whether it works, asks or waits
  for you, tells it of your answers and goes on in its last conversation (of Qwen Code it only shows the state); of Codex it also
  shows the usage. The texts and widgets name the agent of the project.
- **A Claude Code installed with nvm's npm is found (Linux).** Before, it could read as missing.
- **Settings › Global › Claude Code is now called Agent,** as what stands there holds for every agent.
- **A desktop notification tells when Claude Code asks something** while you are away from Kodare. That it has finished is told only if
  you choose so (Settings › Global › Agent). What you had chosen before stays.
- **Kodare needs Claude Code 2.1.335 or newer:** an older one still starts, but Kodare does not see what it does. The terminal says
  which version you have and how to update. Kodare has been tried with 2.1.358.
- **What Kodare tells Claude Code comes through its hooks, no longer as typed lines:** it arrives at Claude Code's next step while
  it works, wakes it when it is idle, and leaves what you are typing alone. It no longer depends on the window. Only where the
  hooks cannot be used, as in a Claude Code you started by hand, is the line still typed.
- **A file name cannot speak to Claude Code as Kodare.** A project from somebody else could put an instruction there.
- **Claude Code can keep going while you are away:** turn on **Keep going** and Kodare asks a Claude Code that has gone quiet to
  take its next task, but only when there is one, never over a question or your unsent text, and at most ten times without you. It
  approves nothing for you. Off from the start; choose it in Settings › Global › Agent or per project in the Claude widget.
  Update `KODARE.md` in Settings to tell Claude Code that this is never your approval.
- **Claude Code is held back while the computer is short of memory or processor:** a new agent starts only when it fits, and with
  almost no memory left Claude Code is asked to save and wait. Work that waited goes on by itself. On Linux, builds and test runs
  that would not fit in the memory together take turns. Kodare ends no program. _When the computer runs short_ in the usage rules
  turns it off.
- **Another model or effort as your usage fills up:** _Model and effort_ in the usage rules chooses them per level, for the main
  session and for agents. Nothing is chosen from the start.
- **When your usage is back** and the rules say ask, the usage field in the status bar asks whether to go on until you answer.
- **A question from Claude Code is hard to miss:** a small box leads you there, and you see when Claude Code has ended or was
  interrupted. A desktop notification comes when the memory is almost full.
- **No character disappears from a terminal** when much is written at once, and an emoji takes two places.

### Widgets

- **All uncommitted changes on one page:** **Show all changes** in the Git widget, with each file's diff and **Comment…** below
  its name.
- **A GitHub notification is read when you open it** in Kodare, as on GitHub's own page.
- **Paste picture** and **Usage rules** are in the menu (⋯) of their widgets instead of buttons in them.
- **Fewer texts that only explain:** when old pictures go, when your usage was read, and hints below a task's comment fields.
- **Tasks, Decisions and Jira have no box and no second title in their tabs.** Their menu ⋯ is in the row of tabs.
- **The tab Workspace is named Widgets,** so that it is not mixed up with the AI workspace. Your tab and your shortcuts stay.
- **A Usage widget:** your 5-hour and 7-day quotas as bars, what the usage rules put in force now, how many limit resets you have
  left and until when (Kodare never uses one), and _Max agents_ for this project. _Usage rules_ opens the rules of all projects as
  a tab in Documents, with a sentence for each quota that says what they do. They are no longer in Settings; what you had set
  still holds.
- **News from Anthropic in the Claude widget:** the last entries of Claude Code's changelog and of the articles on claude.com. Off
  until you turn it on in Settings › Global › Agent; Kodare then asks the two sites up to four times a day and sends nothing
  about you.
- **No empty GitHub widget:** in a project without a github.com remote it is not shown; **+ Add widget** shows it anyway. One
  repository that cannot be read no longer empties it.
- **A repository GitHub could not answer for is no longer called gone:** the GitHub widget says why it could not be read, such
  as no connection. Only one that GitHub does not find is gone, renamed or closed to your login.
- **Jira is asked every 15 minutes while the window is not focused,** as GitHub is and as the manual says; it was every 20.
- **Calmer widgets:** what is behind a state is in a small (i) beside it, and nothing to count shows no 0.

### Settings and installing

- **Two changes made at once are both kept,** also when your editor saves the settings file in the same moment, and one bad
  shortcut there no longer takes the others with it.
- **Your changes in `KODARE.md`, in Kodare's rule files and in its block in `CLAUDE.md` are kept:** _Update…_ gives Claude Code an
  instruction with what to add, change and remove (you see the line first). A file you have not changed is replaced by Kodare
  after its diff, as before. The new `KODARE.md` no longer says that Kodare writes only inside the project, which was not true.
- **No prompt of your own for setting up a project:** Settings › Global › Advanced › Initialization prompt is gone. A copy you made
  earlier stays in Kodare's config folder (`prompts/workspace-init.md`) and is no longer read.
- **Installed with dnf or apt? Fetch the key once, or no update is offered:** the packages are now signed with a subkey of the same
  key, its fingerprint unchanged. [The commands for your system](SECURITY.md#release-signing). dnf and apt offer only versions
  whose checksums are signed: 26.4.0373, from before the signatures, can no longer be chosen there.
- **Windows and macOS downloads are checked like the Linux packages:** one signed `SHA256SUMS` lists every file of a release, and
  each has a build provenance attestation (`gh attestation verify <file> --repo skoglind/kodare`; manual › Verify a download).
- **Windows: an update and an uninstall end Kodare's small programs first,** and leave nothing in the folder where Kodare was
  installed. The copies of saved files move to `%LOCALAPPDATA%\app.kodare.Kodare`.
- **No Apple silicon build for now:** macOS called the one of 26.4.1101 damaged
  ([#26](https://github.com/skoglind/kodare/issues/26)). The Intel build runs there through Rosetta 2.
- **SECURITY.md says what Kodare sends, what it stores and how to remove everything.** It no longer promises
  an answer or a fix within a number of days, and says that the AppImage's pages run without WebKit's sandbox.
- **The README is a first page;** everything else is in the manual, `docs/manual.md`. Building Kodare yourself needs Rust 1.100.1
  and Node.js 22.23.4 or newer: [CONTRIBUTING.md](CONTRIBUTING.md).

## 26.4.1101 (2026-12-06)

- **A project open in two Kodare windows is named as that:** the notice said that another project used the AI workspace.
- The programs that an older AppImage's terminals ran from are removed at the next start; some could be left.

### Installing

- **Kodare for macOS:** a .dmg and a zipped app for macOS 13 and newer, Apple silicon (`kodare-macos-arm64.dmg`) and
  Intel (`kodare-macos-x86_64.dmg`). Not signed with an Apple Developer ID nor notarized yet, so macOS refuses the
  first start: System Settings › Privacy & Security › **Open Anyway** (once); check the file against
  `SHA256SUMS-macos` (signed by the release key in `SHA256SUMS-macos.asc`) first. Updates are not installed for you;
  a Homebrew cask follows with the signed build (the manual › macOS).

## 26.4.1090 (2026-12-05)

A summary; every change is in
[the full text](https://github.com/skoglind/kodare/blob/v26.4.1101/CHANGELOG.md#2641090-2026-12-05).

- **Out of beta:** only the latest release is supported, as before.
- **Documents:** a terminal and a minimap in the Documents window, View and Edit scroll past the end, indentation per project, and
  a better tool named for a file too large to show.
- **Explorer:** search in files can be limited to a folder.
- **Terminals and Claude Code:** the header follows `cd` to any folder, and Claude Code can be given start arguments.
- **Workspace and windows:** **+ Add widget**, one row of left tabs, and the app id `app.kodare.Kodare` on KDE Plasma (the RPM and
  the .deb replace the old `Kodare.desktop`).
- **Settings** regrouped: one **Kodare in this project** card in steps, Jira in four steps, and an **Advanced** group in each tab.
- **Kodare for Windows:** a per-user installer for Windows 10 22H2 and 11, x64, and a zip. Not code-signed yet, so SmartScreen
  warns; no drops onto the Explorer from outside, no links created, junctions not followed, no automatic updates.
- A Flatpak and a classic snap are prepared but **not published yet**.

## 26.4.0881 (beta, 2026-12-02)

A summary; every change is in
[the full text](https://github.com/skoglind/kodare/blob/v26.4.1090/CHANGELOG.md#2640881-beta-2026-12-02).

### Projects and windows

- **Windows of their own** for documents and tasks, beside the Decision Inbox.
- **A setup guide** at the first start, recently opened folders on the start screen, and a menu on the project tabs.
- **The AI workspace** is the project's own `.kodare/`; a folder new to Kodare is asked about before it is set up, and
  Claude Code can initialize it or move an older one into the layout.
- **A light theme**, zoom, and notices with levels. An error in one part no longer blanks the window.

### Terminals and Claude Code

- Links and search in the terminals, F6 between the panels, and a command palette (`>` in Ctrl+P).
- A folder Kodare has never opened asks before its terminals start. A Claude Code that waits is marked on its project's
  tab.
- The Claude widget shows the context as a bar, with Compact, and lists the choices of model and effort.

### Tasks and decisions

- **Tasks:** a project's own list, shared with Claude Code through `kodare-task`, in a tab and as a board.
- **Decisions:** Claude Code is told of an answer, `kodare-decision wait` waits for one, and settled decisions are
  archived.

### Git, GitHub and Jira

- Commits, file history, unpushed commits, stashes and worktrees; commits open as documents.
- Pull requests show their checks and whether they are ready, and can be commented on. Several repositories in one project.
- A project's own Jira search, status changes from the row, and more of an issue's details.

### Documents and the Explorer

- Find and replace, go to line, `.editorconfig`, more languages, other text encodings, and Save as….
- Markdown as on GitHub, CSV with other separators, zoom for images, a form for settings files.
- Several files selected at once, and names found by typing.

### Installing

- The app id is `app.kodare.Kodare`. A signed apt repository, signed releases with provenance and SBOMs, man pages, and an
  opt-in check for new versions.
- Kodare's web content runs in WebKit's sandbox. Git 2.25 or newer works.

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
