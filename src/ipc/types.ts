// Types of the backend IPC contract. They mirror the Rust types (serde camelCase):
// src-tauri/src/project/registry.rs, src-tauri/src/app_state.rs and, in the core crate,
// src-tauri/crates/kodare-core/src/{project/state,settings}.rs.
// The wire types are defined here; state modules import them (ipc does not depend on state, F-M2-A-08).

export type TerminalRole = "claude" | "personal";

/** Panel sizes and visibility, terminal split and zoom (`project.json`, REQ-PER-02). */
export interface Layout {
  explorerWidth: number;
  documentsWidth: number;
  /** Fraction of the terminal area given to the upper (Claude Code) terminal. */
  terminalSplit: number;
  explorerVisible: boolean;
  documentsVisible: boolean;
  zoomedTerminal: TerminalRole | null;
}

/** `.kodare/project.json` state owned by the frontend (REQ-PER-02). Paths are untrusted. */
export interface ProjectState {
  layout: Layout;
  /** `aiwsExpanded`: the AI workspace node's expanded folders (T-M5-07); absent when none. */
  explorer: { expanded: string[]; showExcluded: boolean; aiwsExpanded?: string[] };
  documents: { tabs: DocumentTab[]; active: number | null };
  terminals: Record<TerminalRole, { cwd: string | null }>;
  /** Ctrl+P: recently opened files, most recent first (≤ 50 relative paths; AC-M3-27). */
  quickOpen: { recents: string[] };
  /** The left panel's selected tab and the collapsed widgets (REQ-WS-01, -02); `activityShown`: the Activity widget's
   * source choice, absent for all (T-INV-54). Untrusted: the tab and the choice may be anything. */
  workspace: { tab: string; collapsed: string[]; activityShown?: string };
  /** The Settings view (TASK-000112): the tabs whose Advanced group is open ("global", "project"); absent when none.
   * Untrusted: unknown ids are ignored. */
  settingsView?: { advanced: string[] };
}

export interface DocumentTab {
  path: string;
  mode: string;
  scrollTop: number;
  /** The preview tab (REQ-DOC-18); absent when false. */
  preview?: boolean;
  /** The tree view's state (REQ-DOC-19); absent until the tree is used. Untrusted. */
  tree?: { all: boolean; flip: string[]; top: number };
  /** A view tab (T-M9-06): its id ("settings"); `path` is "" then. Untrusted. */
  view?: string;
  /** The root a file tab's `path` is relative to (D-114, T-M5-02); absent = the project. Untrusted: a tab with a root
   * this version does not know is dropped when restoring. */
  root?: string;
}

/**
 * Which root a wire path is relative to (D-114, T-M5-02): the project's, or its AI workspace when that lies outside
 * the project (`aiwsStatus().insideRoot` false; one inside is a folder of the project, addressed as `project`). The
 * fs commands and `watchSet` take it as an optional last argument; absent means `project`.
 */
/** `prompts`: Kodare's own prompts folder in its config folder (TASK-000076), for the user's copy of the
 * initialization prompt. */
export type RootKind = "project" | "aiWorkspace" | "prompts";

/** A file addressed with its root, for callers that reach files of an outside AI workspace (T-M5-02). */
export interface FileRef {
  root: RootKind;
  path: string;
}

export interface OpenResult {
  /** Session id used by all later calls for this project. */
  id: string;
  /** Canonical root. */
  root: string;
  name: string;
  projectId: string;
  persistent: boolean;
  /** True when the root was already open: `state` is null and the existing tab should be activated. */
  alreadyOpen: boolean;
  state: ProjectState | null;
  notices: string[];
}

export interface WindowState {
  width: number;
  height: number;
  maximized: boolean;
  fullscreen: boolean;
}

/** `$XDG_CONFIG_HOME/kodare/app.json` (REQ-PER-04). */
export interface AppState {
  version: number;
  /** Open project roots in tab order. */
  projects: string[];
  active: number | null;
  window: WindowState;
  /** Newest first, at most 10. */
  recent: string[];
  /** The Decision Inbox window (T-M7-06), tracked by the backend. */
  inbox: InboxWindowState;
  /** The Tasks window (T-TASK-e): the same kind of state as the Inbox window's. */
  tasksWindow: InboxWindowState;
  /** The Documents window (TASK-000090): the same kind of state. */
  documentsWindow: InboxWindowState;
  /** The Documents window's terminal pane (TASK-000100), tracked by the backend (the main window does not use it). */
  documentsTerminal?: DocumentsTerminalState;
  /** The setup guide was finished or skipped (TASK-000087); true in a file of an earlier Kodare. */
  guideSeen: boolean;
}

/** The Decision Inbox window's geometry and options in app.json (T-M7-06, D-164). */
export interface InboxWindowState {
  width: number;
  height: number;
  /** Outer position in physical pixels, when the window system reports one. */
  x: number | null;
  y: number | null;
  /** The monitor it was on. */
  monitor: string | null;
  maximized: boolean;
  open: boolean;
  /** Open it at start when it was open. */
  reopen: boolean;
  alwaysOnTop: boolean;
}

/** The Documents window's terminal pane in app.json (TASK-000100): shown or not, and its share of the window's body
 * height (0.1–0.9). */
export interface DocumentsTerminalState {
  visible: boolean;
  split: number;
}

/**
 * What following the open document's folder did in the Documents window's terminal (TASK-000100, DEC-000049):
 * `typed` the `cd` at the idle prompt, `here` (already there), `busy` (a command runs: nothing typed), `ended` (the
 * shell exited).
 */
export type TerminalFollow = "typed" | "here" | "busy" | "ended";

/** The frontend-owned part of AppState, sent by `app_state_save`; the backend tracks the window geometry itself. */
export interface AppSession {
  /** Open project roots in tab order. */
  projects: string[];
  active: number | null;
  /** Newest first, at most 10. */
  recent: string[];
}

export interface AppStateLoaded {
  state: AppState;
  notices: string[];
  /**
   * The home folder as `HOME` names it and, when different, its canonical path: the terminal header shows these as
   * `~` (T-INV-57, UX-07). Empty without a usable `HOME`.
   */
  homes: string[];
}

/** A recently opened folder and whether it still exists (`recent_projects`, T-INV-57, UX-03). */
export interface RecentProject {
  root: string;
  exists: boolean;
}

export interface EffectiveSettings {
  /** `prompt`: what new shells show (`PS1`); empty: the shell's own (D-106). */
  terminal: {
    fontSize: number;
    scrollback: number;
    shell: string | null;
    prompt: string;
    /** T-UX-01: clicks outside text fields give the typing focus back to the terminal (default true). */
    focusReturn: boolean;
    /** T-INV-73 (SET-08, D-198): a CSS font-family list; "" is Kodare's monospace font. */
    fontFamily: string;
    cursorStyle: CursorStyle;
    cursorBlink: boolean;
  };
  /** `showExcluded`: global only (F14-10). `showKodareFolder`: global only; off: the project's `.kodare/` is left out
   * like an excluded folder (TASK-000078). */
  explorer: { exclude: string[]; showExcluded: boolean; showKodareFolder: boolean };
  /** Search and Ctrl+P (H9, D-137): Git-ignored files included; per project (its `.kodare/settings.json`), off by
   * default and without a project. */
  search: { includeIgnored: boolean };
  aiWorkspace: { defaultDirectory: string; projectDirectory: string | null };
  /** Claude Code in the upper terminal (REQ-TERM-17/-18); applied by the backend when a session starts. */
  claude: {
    autoStart: boolean;
    autoInstall: boolean;
    path: string | null;
    /** TASK-000114: given to Claude Code, each as one argument, when Kodare starts it in the upper terminal (default
     * none). `argsEditable`: Settings may write them as they are (`--model`, `--effort`, `--permission-mode
     * default|plan`, `--verbose`, D-077); otherwise they are changed in settings.json by hand. */
    args: string[];
    argsEditable: boolean;
    resumeFromWorklog: boolean;
    /** The Agents source's interval while shown: focused / not focused (AC-M10-04). */
    pollSeconds: number;
    pollUnfocusedSeconds: number;
    /** T-INV-19: a desktop notification when Claude Code asks or waits for you while Kodare is not focused (default
     * false). */
    notifyWaiting: boolean;
    /** T-THEME-d (DEC-000017 `claude_theme`): Kodare sets Claude Code's own theme to match on a switch, while it is
     * plain dark/light (default true). */
    followTheme: boolean;
    /** T-INV-79 (WB-07, D-288): the Claude widget's model / effort dropdowns, typed after `/model ` / `/effort `
     * (defaults: Claude Code 2.1.332's aliases and `/effort` levels). */
    models: string[];
    efforts: string[];
  };
  /** The Workspace panel's widgets: every known one once, in the configured order (REQ-WS-04, AC-M9-01). */
  workspace: {
    widgets: WidgetSetting[];
    /** The Agents widget: at most `max` sessions listed; finished ones only with `showCompleted` (F14-07, -14). */
    agents: { max: number; showCompleted: boolean };
    /** The GitHub widget (D-102): notifications listed; repositories named with their owner ("octo/hello"). Per
     * project (D-103): from the project's `.kodare/settings.json`, the defaults without a project. `repos`
     * (TASK-000031): the github.com repositories ticked among those found under the project (at most 5); null: the
     * project root's own. */
    github: { notifications: boolean; showOwner: boolean; repos: string[] | null };
  };
  /** Jira Cloud (REQ-SET-02): global only; the token is never in settings. */
  jira: {
    url: string | null;
    email: string | null;
    /** Jira status category names listed (default "To Do", "In Progress"). */
    statusCategories: string[];
    /** Project keys (none: all). */
    projects: string[];
    refreshMinutes: number;
    /** A project's own JQL instead of "assigned to me" (`jira.jql`, project only, TASK-000004); null: the built query. */
    jql?: string | null;
  };
  /** The keyboard shortcuts the user changed (D-108): action → keys; "" turns one off. */
  keyboard: { shortcuts: Record<string, string> };
  /** Drafts of unsaved documents for crash recovery (J12, D-144): opt-in, global only. */
  documents: {
    keepDrafts: boolean;
    /** T-INV-73 (DOC-06, D-197): the editor's font ("" is Kodare's monospace font) and size in pixels. */
    fontFamily: string;
    fontSize: number;
    /** The mode a new tab of a plain text or code file opens in (default "view", REQ-DOC-08). */
    defaultMode: TextMode;
    /** TASK-000103 (DEC-000049): what Tab and Enter indent with where neither `.editorconfig` nor the file tells
     * (default "auto": the language's usual indentation). A project may set its own (`SharedConfig.documents`); this
     * is the value the project sees. Optional here only so settings fixtures written before it stay valid; the
     * backend always sends it. */
    indentWith?: IndentWith;
    /** T-INV-61 (DOC-02, D-197): columns per tab in the editor, and spaces per level with `indentWith: "spaces"`
     * (1–16, default 4). A project may set its own (TASK-000103). */
    tabWidth: number;
    /** T-INV-35 (WA-08): who last changed the caret's line, shown in the editor (D-097; default true). */
    inlineBlame: boolean;
    /** TASK-000097: the editor scrolls on past the last line by about a view's height (default true). Optional here
     * only so settings fixtures written before it stay valid; the backend always sends it. */
    scrollPastEnd?: boolean;
    /** TASK-000096: the minimap at the editor's right edge in the Documents window (default true). Optional here only
     * so settings fixtures written before it stay valid; the backend always sends it. */
    minimap?: boolean;
    /** TASK-000090 (DEC-000042): where files, diffs and histories open (default the panel). Optional here only so
     * settings fixtures written before it stay valid; the backend always sends it. */
    openIn?: OpenIn;
  };
  /** T-THEME-c (D-198): the chosen theme, global only; the backend resolves `system` and pushes the effective one
   * (`appearanceListen`). `zoom` (T-INV-73, UX-15): every window's zoom in percent (50–300, default 100). */
  appearance: { theme: ThemePreference; zoom: number };
  /** T-INV-27 (DEC-000016 `update_notice`): the automatic check for a new version, opt-in, global only. */
  updates: { check: boolean };
  /** `integration.autoInstall` (REQ-INT-07, SET-02, TASK-000071): global only; off by default. */
  integration: { autoInstall: boolean };
  /** T-INV-72 (STAB-11, D-279): start with WebKit's GPU buffer sharing off (`WEBKIT_DISABLE_DMABUF_RENDERER=1`), for a
   * blank window on some drivers; global only, read at start (a change applies at the next start). */
  rendering: { safe: boolean };
  /** T-INV-50 (DEC-000014 `archive`): days after which a settled decision Claude did not mark used is archived
   * (0–3650, default 30; 0: never), global only. `tellClaude` (T-DEC-07, DEC-000014 `tell_claude`, default on): after
   * an answer is saved in Kodare, one line is typed into the project's idle Claude Code (`state/decisionTell.ts`). */
  decisions: { archiveAfterDays: number; tellClaude: boolean };
  /** TASK-000050: done tasks move to `tasks/archive/` this many days after their newest change (0: never). */
  tasks: { archiveAfterDays: number };
}

/** `appearance.theme` (T-THEME-c): `system` follows the desktop (dark when it states no preference). */
export type ThemePreference = "dark" | "light" | "system";
/** The theme the windows show: `<html data-theme>` (src/styles/theme.css). */
export type Theme = "dark" | "light";
/** `terminal.cursorStyle` (T-INV-73): xterm.js's cursor. */
export type CursorStyle = "block" | "bar" | "underline";
/** `documents.defaultMode` (T-INV-73, DOC-06): the mode text and code files open in. */
export type TextMode = "view" | "edit";
/** `documents.openIn` (TASK-000090): the Documents panel of the main window, or the Documents window. */
export type OpenIn = "panel" | "window";
/** `documents.indentWith` (TASK-000103): the language's usual indentation, tabs, or spaces. */
export type IndentWith = "auto" | "tabs" | "spaces";

/**
 * What every window shows (T-INV-73): the effective theme, the zoom (applied by the backend as the webview's zoom) and
 * the terminal's and editor's fonts. `appearanceListen` answers it and pushes it on every change.
 */
export interface Look {
  theme: Theme;
  /** `appearance.zoom`, percent. */
  zoom: number;
  /** `terminal.fontFamily` ("" is Kodare's monospace font), `.cursorStyle`, `.cursorBlink`. */
  terminal: { fontFamily: string; cursorStyle: CursorStyle; cursorBlink: boolean };
  /** `documents.fontFamily` ("" is Kodare's monospace font), `documents.fontSize` (pixels). */
  editor: { fontFamily: string; fontSize: number };
}

export type WidgetId =
  | "decisions"
  | "tasks"
  | "jira"
  | "github"
  | "git"
  | "agents"
  | "claude"
  | "activity"
  | "changelog"
  /** The Tasks and Decisions tabs beside Workspace, shown on their own (TASK-000051). */
  | "tasksTab"
  | "decisionsTab";
export interface WidgetSetting {
  id: WidgetId;
  visible: boolean;
}

/** The Git status of a project's repository (REQ-GIT-01, -02; `git_status`). */
export type GitStatus =
  { kind: "notRepository" } | { kind: "gitMissing" } | ({ kind: "repository" } & RepoStatus);

export interface RepoStatus {
  /** Null: detached HEAD. */
  branch: string | null;
  /** Short hash of HEAD; null before the first commit. */
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  /** At most 200; `more` counts the rest. */
  paths: ChangedPath[];
  more: number;
  lastCommit: Commit | null;
  operation: "merge" | "rebase" | "am" | "cherry-pick" | "revert" | "bisect" | null;
  /** The commits of HEAD its upstream does not have, newest first, at most 50 (read while `ahead` is above 0;
   * `ahead` is their full count) (T-INV-36). */
  unpushed: Commit[];
  /** The stash entries, `stash@{0}` first, at most 50; each subject is the entry's own ("WIP on main: …") (T-INV-36). */
  stashes: Commit[];
  /** More stash entries than listed. */
  moreStashes: boolean;
  /** `git status` took longer than 5 s, or ran out of time listing untracked files: the source refreshes it less
   * often (T-INV-71, STAB-12, WA-06). */
  slow: boolean;
  /** Untracked files were not looked for (`untracked` is 0): listing them took longer than 30 s in this repository;
   * tried again after 10 minutes. */
  untrackedSkipped: boolean;
}

export interface Commit {
  /** Abbreviated hash. */
  hash: string;
  subject: string;
  author: string;
  /** Committer time, seconds since the epoch. */
  time: number;
}

/** Commits read from Git for Activity and Changelog (T-M12-02, T-M12-03), newest first. */
export type GitLog =
  | { kind: "commits"; commits: Commit[]; more: boolean; tag: string | null }
  | { kind: "notRepository" }
  | { kind: "gitMissing" };

/** One stored Activity event (`.kodare/activity.jsonl`, T-M12-01). */
export interface ActivityEvent {
  version: number;
  /** Milliseconds since the epoch; for a session observation, when Kodare observed it. */
  ts: number;
  source: "kodare" | "session";
  /** `document.saved`, `decision.created`, `github.replied`, `file.renamed`, `session.changed`, … (stream.ts). */
  kind: string;
  data: Record<string, unknown>;
}

/** What the Activity widget shows (`activity_read`). */
export interface ActivityView {
  events: ActivityEvent[];
  /** Stored lines that could not be read (corrupt, or a kind Kodare does not record). */
  skipped: number;
  /** Stored lines of another format version (a newer Kodare): not shown. */
  otherVersion: number;
  git: GitLog | null;
  gitError: string | null;
  /** The worklog with its root (the project's, or the AI workspace's outside it, T-M5-06); null: there is none. */
  worklog: FileRef | null;
}

/** Claude usage as the statusline hook last saw it (`usage_read`, T-M13-03); values as Claude Code gave them. */
export interface UsageWindow {
  usedPercentage: number | null;
  /** Seconds since the epoch. */
  resetsAt: number | null;
}
export interface UsageSnapshot {
  /** Milliseconds since the epoch. */
  capturedAt: number;
  sessionId: string | null;
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  /** The model's display name, the effort level and the context used (%), as Claude Code gave them (F14-18). */
  model: string | null;
  effort: string | null;
  contextUsed: number | null;
}

/**
 * Which part of a file's change `git_diff` shows (T-INV-34): the working tree against HEAD (`all`, the default), the
 * index against HEAD (`staged`), the working tree against the index (`unstaged`).
 */
export type DiffScope = "all" | "staged" | "unstaged";

/** One file's uncommitted change (`git_diff`, F14-12): working tree against HEAD; an untracked file as added. */
export type FileDiff =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | {
      kind: "diff";
      /** The unified diff of the asked scope (an untracked file: whole, whatever the scope). */
      text: string;
      untracked: boolean;
      truncated: boolean;
      /** The file has a staged change (index against HEAD), as `git status` says (T-INV-34). */
      staged: boolean;
      /** The file has an unstaged change (working tree against the index), as `git status` says (T-INV-34). */
      unstaged: boolean;
    };

/** A commit a blamed line comes from (`git_blame`, D-097). */
export interface BlameCommit {
  /** Abbreviated hash; empty for lines not committed yet. */
  hash: string;
  author: string;
  /** Author time, seconds since the epoch. */
  time: number;
  summary: string;
  uncommitted: boolean;
}

/** Who last changed each line of a file as it is on disk (`git_blame`, D-097). */
export type FileBlame =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | { kind: "unavailable" }
  | { kind: "blame"; commits: BlameCommit[]; lines: number[] };

/** One Git worktree of the project's repository (`git_worktrees`, T-UX-02, D-195). */
export interface Worktree {
  /** Absolute, as Git names it; the key of the outside-worktree commands. */
  path: string;
  /** The branch's short name; null when detached or bare. */
  branch: string | null;
  /** The commit checked out (full hash). */
  head: string | null;
  detached: boolean;
  bare: boolean;
  /** The main worktree (Git lists it first); every other one is linked. */
  main: boolean;
  /** Locked, with the reason ("" without one). */
  locked: string | null;
  /** Prunable (its folder is gone), with Git's reason. */
  prunable: string | null;
  /** The worktree the project is in. */
  current: boolean;
  /** The wire path inside the project ("" for the project folder itself); null outside it. */
  inside: string | null;
  /** An existing folder that is this worktree by its own `.git`, not bare: it can be browsed. */
  browsable: boolean;
}

/** The project repository's worktrees (`git_worktrees`). */
export type WorktreeList =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | { kind: "worktrees"; worktrees: Worktree[]; limited: boolean };

/** A pull request or issue in the GitHub widget's lists (`github_inbox`, T-CHG-13, T-P10-04). */
export interface PrItem {
  /** `owner/name`. */
  repo: string;
  number: number;
  title: string;
  /** github.com only; empty when GitHub gave another address. */
  url: string;
  author: string;
  draft: boolean;
  updatedAt: string;
  /** A pull request (opens its document); else an issue (opens on github.com). */
  pullRequest: boolean;
  /** It has an unread notification, which is not listed again under the notifications (T-INV-37, WA-22). */
  unread: boolean;
  /** Those notifications' threads, which "Mark as read" marks (T-INV-39); one without a usable id is not here. */
  unreadThreads: UnreadThread[];
}

/** A notification thread an item is unread by (T-INV-39). */
export interface UnreadThread {
  /** GitHub's thread id (digits). */
  threadId: string;
  /** When the notification was last updated (GitHub's ISO 8601). */
  updatedAt: string;
}

/** An unread GitHub notification. */
export interface GithubNotification {
  /** GitHub's thread id (digits), which "Mark as read" marks (T-INV-39); null when GitHub gave no usable one. */
  threadId: string | null;
  repo: string;
  title: string;
  /** "PullRequest", "Issue", "Release", … */
  subjectType: string;
  /** "review_requested", "mention", "comment", … */
  reason: string;
  updatedAt: string;
  /** The pull request's number when the subject is one. */
  prNumber: number | null;
  url: string | null;
}

/** The GitHub widget's data for one project, read through the user's `gh` CLI (D-098): only the project's own
 * github.com repositories (H9, D-145). */
export type GithubInbox =
  | {
      kind: "items";
      /** The repositories asked (`owner/name`, from the project's remotes, `origin` first). */
      repos: string[];
      reviewRequests: PrItem[];
      /** How many GitHub has: more than the list when not all were fetched (REQ-GH-04). */
      totalReviewRequests: number;
      /** Open issues and pull requests mentioning the user, not already listed above or in `mine`. */
      mentions: PrItem[];
      totalMentions: number;
      mine: PrItem[];
      totalMine: number;
      /** Review requests first, then mentions, then the rest; one about an item listed above is left out (that item
       * is `unread`, WA-22). */
      notifications: GithubNotification[];
      /** GitHub may have more unread notifications than were fetched. */
      moreNotifications: boolean;
    }
  /** The project has no remote on github.com: nothing is shown. */
  | { kind: "noRepository" }
  /** The project's settings tick repositories (`workspace.github.repos`), but none, or none still found under the
   * project folder (TASK-000031): nothing is asked. */
  | { kind: "noneChosen" }
  /** No `git` executable, so the project's remotes cannot be read (WA-19). */
  | { kind: "gitMissing" }
  /** The project folder is not in a Git repository (WA-19). */
  | { kind: "notRepository" }
  /** Git could not read the remotes: too old, a timeout, another failure (WA-19). */
  | { kind: "gitFailed"; message: string }
  | { kind: "ghMissing" }
  /** `gh` has no login, or GitHub no longer accepts it (an expired or revoked token). */
  | { kind: "notLoggedIn" }
  /** GitHub's rate limit is reached; `resetAt` (seconds since the epoch) is when it ends, if GitHub says. */
  | { kind: "rateLimited"; resetAt: number | null };

/** A github.com repository found under a project (`github_repositories`, TASK-000031), with the folders whose
 * remotes name it. */
export interface GithubRepoChoice {
  /** `owner/name`. */
  repo: string;
  /** Relative to the project, "" for the project folder (at most 5 listed). */
  folders: string[];
  /** A remote of the project folder's own repository: what the widget asks for when nothing is ticked yet. */
  root: boolean;
}

/** The github.com repositories of the Git repositories under a project, for its settings (TASK-000031). */
export type GithubRepos =
  | {
      kind: "found";
      /** The project folder's own first (`origin` first), then in the order found. */
      repos: GithubRepoChoice[];
      /** The search stopped at its bounds (depth, folders, repositories): one further down may be missing. */
      truncated: boolean;
      /** Repositories whose remotes Git could not read. */
      unreadable: number;
    }
  | { kind: "gitMissing" };

export interface PrComment {
  author: string;
  /** Markdown as written on GitHub (shown sanitized). */
  body: string;
  createdAt: string;
  url: string | null;
}

export interface PrReview {
  author: string;
  /** "APPROVED", "CHANGES_REQUESTED", "COMMENTED", … */
  state: string;
  body: string;
  submittedAt: string;
  url: string | null;
}

/** A review thread on a line of the pull request's diff. */
export interface PrThread {
  id: string;
  resolved: boolean;
  outdated: boolean;
  /** The file in the repository, `/`-separated. */
  path: string;
  line: number | null;
  diffHunk: string;
  comments: PrComment[];
  /** Comments the thread has on GitHub (more than `comments` past the first 100, S-F1). */
  totalComments: number;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string | null;
  /** "OPEN", "CLOSED", "MERGED". */
  state: string;
  draft: boolean;
  author: string;
  headRef: string;
  baseRef: string;
  cloneUrl: string;
  sshUrl: string;
  /** The project has a remote on this repository: a thread's file opens in the project. */
  inProject: boolean;
  reviews: PrReview[];
  comments: PrComment[];
  threads: PrThread[];
  /** How many there are on GitHub; the lists hold the first 100 (S-F1). */
  totalReviews: number;
  totalComments: number;
  totalThreads: number;
  /** GitHub's node id of the pull request: a conversation comment's subject (T-INV-40); "" when unusable. */
  id: string;
  /** The head commit's full hash; "" when unusable. */
  headOid: string;
  /** "APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"; null: no review is required. */
  reviewDecision: string | null;
  /** "MERGEABLE", "CONFLICTING", "UNKNOWN". */
  mergeable: string;
  /** The head commit's checks; null: it has none. */
  checks: PrChecks | null;
  /** The commits, oldest first (the first 100). */
  commits: PrCommit[];
  totalCommits: number;
  /** The changed files (the first 100); empty when `filesError` says why. */
  files: PrFile[];
  totalFiles: number;
  additions: number;
  deletions: number;
  /** The changed files could not be read (the rest could). */
  filesError: string | null;
}

/** The checks of a pull request's head commit (T-INV-40, WA-17). */
export interface PrChecks {
  /** GitHub's summary: "SUCCESS", "FAILURE", "PENDING", "ERROR", "EXPECTED". */
  rollup: string;
  checks: PrCheck[];
  total: number;
}

export type PrCheckState = "passed" | "failed" | "running" | "skipped" | "unknown";

export interface PrCheck {
  name: string;
  state: PrCheckState;
  /** GitHub's own word ("TIMED_OUT", "IN_PROGRESS", …). */
  outcome: string;
  /** Its page on github.com, if there. */
  url: string | null;
}

export interface PrCommit {
  oid: string;
  headline: string;
  author: string;
  committedAt: string;
}

/** A file a pull request changes, with GitHub's patch. */
export interface PrFile {
  path: string;
  previousPath: string | null;
  /** "added", "removed", "modified", "renamed", "copied", "changed", "unchanged". */
  status: string;
  additions: number;
  deletions: number;
  /** null: binary or too large. */
  patch: string | null;
  /** The patch was cut at 65 536 characters. */
  patchCut: boolean;
}

/** What a reply, a (un)resolve or a conversation comment came to (`github_reply`, `github_resolve`,
 * `github_comment`, T-SAFE-04). */
export type GithubWrite =
  | { kind: "done" }
  /** `gh` ended without a clear answer, but the thread shows it done: not to be sent again. */
  | { kind: "foundAfterFailure"; message: string }
  /** No clear answer and the thread does not show it: check on GitHub before trying again. */
  | { kind: "unknown"; message: string }
  /** Refused or not sent. */
  | { kind: "failed"; message: string };

/** The document a GitHub write was made from (`WriteOn` in github.rs): a write that reached GitHub is recorded in this
 * project's Activity as done on this pull request (T-INV-54). */
export interface GithubWriteOn {
  project: string;
  repo: string;
  number: number;
}

/** What marking GitHub notifications as read came to (`github_mark_read`, `github_mark_all_read`, T-INV-39). */
export type GithubMarkRead =
  | { kind: "done" }
  | { kind: "ghMissing" }
  | { kind: "notLoggedIn" }
  /** Refused for GitHub's rate limit: nothing (more) was marked; `resetAt` (seconds since the epoch) if GitHub says. */
  | { kind: "rateLimited"; resetAt: number | null }
  /** `gh` ended without a clear answer: it may have been marked. Not sent again. */
  | { kind: "unknown"; message: string }
  /** Refused or not sent: nothing (more) was marked. */
  | { kind: "failed"; message: string };

/** "Mark all as read" for one of the project's repositories: its notifications updated at `lastReadAt` or before
 * (GitHub's `YYYY-MM-DDTHH:MM:SSZ`; the newest one shown). */
export interface GithubRepoRead {
  repo: string;
  lastReadAt: string;
}

/** A pull request's document data (`github_pr`). */
export type PullRequestResult =
  | ({ kind: "pullRequest" } & PullRequest)
  | { kind: "ghMissing" }
  | { kind: "notLoggedIn" }
  | { kind: "notFound" };

/**
 * Why the window is to close (`window_close_listen`): `user` — the close button, Quit, the window manager (asks the
 * close questions); `sessionEnd` — logout, shutdown or a signal (SIGTERM/SIGHUP/SIGINT, logind; S-B5, T-P10-02):
 * nothing is asked and nothing is typed into Claude Code, state is flushed and the backend closes after a deadline.
 */
export type CloseReason = "user" | "sessionEnd";

/** Claude Code's statusline and Kodare's usage hook (`statusline_status`, T-M13-02). */
export interface StatuslineStatus {
  /** Claude Code's `settings.json` (`$CLAUDE_CONFIG_DIR` when absolute, else `~/.claude`). */
  path: string;
  /** Why `CLAUDE_CONFIG_DIR` was ignored (not an absolute path); null: it was not. */
  note: string | null;
  /** Where a copy of the whole file is kept before every change (§4G); null: no config folder. */
  backupDir: string | null;
  /** This Kodare's hook is the statusline. */
  installed: boolean;
  /** Kodare's hook for another path (moved / older install): Install repairs it. */
  otherPath: boolean;
  /** What a removal puts back (pretty JSON); null: it removes the key. */
  restores: string | null;
  /** Kodare's record of the previous statusline is missing: a removal can only remove the key. */
  recordMissing: boolean;
  /** The `statusLine` value now (pretty JSON); null: not set. */
  current: string | null;
  /** What an install writes (pretty JSON). */
  proposed: string;
  /** The file's version, the baseline of an install or removal; null: no file. */
  version: string | null;
  /** Why nothing can be installed. */
  problem: string | null;
}

/**
 * The workspace-initialization prompt's source (`init_prompt_status`, TASK-000072, AC-M8-10): the bundled prompt, or
 * the user's own copy in Kodare's config folder, which wins while it exists and is never replaced.
 */
export interface InitPromptStatus {
  /** The version bundled with this Kodare. */
  bundledVersion: number;
  /** Where the user's copy is (or would be); null without a config folder. */
  copyPath: string | null;
  /** The copy exists: it is the source (or, with `problem`, rendering refuses). */
  customized: boolean;
  /** The bundled version the copy was made from (its first line); null without a copy or when that line is gone. */
  copyVersion: number | null;
  /** A newer version is bundled than the one the copy was made from. */
  newerBundled: boolean;
  /** Why the copy cannot be used. */
  problem: string | null;
}

/** Where a rendered prompt came from. */
export type InitPromptSource = "bundled" | "copy";

/** The initialization status file (`<records>/init-status.json`, schema v1, REQ-INIT-06, TASK-000073). */
export interface InitStatusFile {
  version: number;
  state: "running" | "waiting" | "completed" | "failed";
  updatedAt: string;
  by: "kodare" | "cli";
  note?: string;
}

/** The project's initialization status (`init_status`): the file as read (untrusted) and whether the AI workspace
 * can be initialized now. The frontend derives `interrupted`. */
export interface InitStatus {
  available: boolean;
  file:
    | { kind: "none" }
    | { kind: "valid"; file: InitStatusFile }
    | { kind: "unknown"; reason: string };
}

/** The rebuild prompt rendered into the project (`rebuild_prompt_render`, TASK-000083): shown before anything is
 * sent. */
export interface RebuildPrompt {
  /** `.kodare/prompts/workspace-rebuild.md`. */
  path: string;
  text: string;
  unknown: string[];
}

/** The prompt rendered into the project (`init_prompt_render`, AC-M8-12). */
export interface RenderedPrompt {
  /** The rendered file's path relative to the project root (`.kodare/prompts/workspace-init.md`). */
  path: string;
  source: InitPromptSource;
  /** The bundled version, or the one the copy was made from (null: unknown). */
  version: number | null;
  /** `{{name}}` placeholders in the source that Kodare does not fill (left as written). */
  unknown: string[];
}

/** A tag the Changelog's release picker offers (T-INV-44). */
export interface Tag {
  name: string;
  /** When it was made (an annotated tag's own date, else its commit's), seconds since the epoch. */
  time: number;
}

/** What the Changelog widget shows (`changelog_read`, T-M12-03, T-INV-44). A Git failure is the command's error. */
export interface ChangelogView {
  /** The unreleased commits (since the most recent tag reachable from HEAD; all, at most 200, without one), or those
   * of `release` since the tag before it (`tag`). */
  git: GitLog;
  /** The release tag whose commits are listed; null: the unreleased ones. */
  release: string | null;
  /** The tags reachable from HEAD, newest first, at most 50. */
  tags: Tag[];
  /** The project's github.com repository (`owner/name`), for links; null: none. */
  github: string | null;
}

/** A file a commit changed (`git_commit`, T-INV-44). */
export interface CommitFile {
  /** Git's letter: A, M, D, R (renamed), C (copied), T (type changed). */
  code: string;
  /** Relative to the repository's top level, as shown. */
  display: string;
  /** The project's wire path; null when the file is outside the project root. */
  path: string | null;
  /** A rename's or copy's origin, as shown. */
  from: string | null;
  /** Relative to the repository's top level as a wire path (exact): what `gitCommitDiff` takes (T-INV-36). */
  repoPath: string;
  /** A rename's or copy's origin as a wire path relative to the top level. */
  repoFrom: string | null;
}

/** What a commit says and changed (`git_commit`, T-INV-44, T-INV-36). */
export interface CommitInfo {
  /** The full hash. */
  hash: string;
  /** The message, subject included (cut at 10 000 characters). */
  message: string;
  /** The author's name and e-mail address. */
  author: string;
  email: string;
  /** The author time, seconds since the epoch. */
  time: number;
  /** "name <address>" of the committer when not the author; null otherwise. */
  committer: string | null;
  /** The commit time, seconds since the epoch. */
  commitTime: number;
  /** The parents' full hashes (none: a root commit; two or more: a merge). The files are against the first. */
  parents: string[];
  /** The files against its first parent (against nothing for a root commit), at most 500. */
  files: CommitFile[];
  /** More files than listed. */
  more: boolean;
  /** The project's github.com repository (`owner/name`), for links; null: none. */
  github: string | null;
}

/** One commit (`git_commit`, T-INV-44, T-INV-36). */
export type CommitDetail =
  | ({ kind: "commit" } & CommitInfo)
  | { kind: "notFound" }
  | { kind: "notRepository" }
  | { kind: "gitMissing" };

/** One file's change in one commit, against the commit's first parent (`git_commit_diff`, T-INV-36). */
export type CommitDiff =
  | { kind: "diff"; text: string; truncated: boolean }
  | { kind: "notFound" }
  | { kind: "notRepository" }
  | { kind: "gitMissing" };

export interface ChangedPath {
  /** Relative to the repository's top level, as shown. */
  display: string;
  /** The project's wire path; null when the file is outside the project root (not openable). */
  path: string | null;
  state: "staged" | "unstaged" | "both" | "untracked" | "conflicted";
  /** Porcelain XY letters. */
  code: string;
  from: string | null;
}

/** One Claude Code session as `claude agents --json` reports it (REQ-AGT-03): unknown fields are null. */
export interface AgentSession {
  /** Background job id (attach / logs); null for interactive sessions. */
  id: string | null;
  sessionId: string | null;
  pid: number | null;
  cwd: string | null;
  kind: string | null;
  /** ms since the epoch. */
  startedAt: number | null;
  name: string | null;
  state: string | null;
  status: string | null;
  waitingFor: string | null;
  /** Open projects whose root contains `cwd`. */
  projects: string[];
  /** `cwd` as matched to the projects: canonical (links resolved), or as reported when it cannot be resolved; null
   * when `cwd` is unknown or not absolute (F-M10-A-04). */
  canonicalCwd: string | null;
}

export type AgentsList = { kind: "sessions"; sessions: AgentSession[] } | { kind: "cliMissing" };

/** One issue of the Jira list (REQ-JIRA-02). */
export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  /** "new" | "indeterminate" | "done" (the colour), or "". */
  category: string;
  /** The issue type's name ("Bug", "Story", …; "" when not reported; T-INV-41). */
  issueType: string;
  /** The priority's name ("" when not reported). */
  priority: string;
  /** ISO 8601 as Jira gives it ("" when not reported). */
  updated: string;
  /** The issue in the browser ("" for a key that is not one). */
  url: string;
}

/** Another issue an issue names (parent, subtask, link): a row that opens its document (T-INV-41). */
export interface JiraIssueRef {
  key: string;
  summary: string;
  status: string;
  category: string;
}

/** A link to another issue: the relation from this issue's side ("blocks", "is blocked by", …). */
export interface JiraIssueLink {
  relation: string;
  issue: JiraIssueRef;
}

/** An attachment's name and size; never fetched by Kodare. */
export interface JiraAttachment {
  name: string;
  size: number;
  /** On the Jira site, opened in the browser; "" when Jira named another site. */
  url: string;
}

/** How a Jira request failed (REQ-JIRA-06): each kind is its own state. */
export type JiraError =
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "offline"; reason: string }
  | { kind: "rateLimited"; seconds: number }
  | { kind: "server"; status: number }
  | { kind: "rejected"; status: number; message: string }
  | { kind: "badAnswer" }
  | { kind: "tooLarge"; limitMib: number };

/** A Jira setting the settings reader refused, nothing else in effect (F-M11-R-08): named as refused, not missing. */
export interface JiraRefused {
  /** "jira.url" or "jira.email". */
  key: string;
  /** The reader's notice: the file, the key and why. */
  reason: string;
}

/** Jira is not set up: what is missing ("jira.url", "jira.email", "the API token …") and what was refused. */
export interface JiraNotConfigured {
  kind: "notConfigured";
  missing: string[];
  refused: JiraRefused[];
}

export type JiraSearch =
  | { kind: "issues"; issues: JiraIssue[]; truncated: boolean }
  | JiraNotConfigured
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

export interface JiraIssueDetail {
  key: string;
  summary: string;
  status: string;
  category: string;
  /** Escaped, restricted Markdown from the issue's ADF description ("" when none). */
  description: string;
  /** The issue in the browser. */
  url: string;
  issueType: string;
  priority: string;
  /** Display names; "" when nobody. */
  assignee: string;
  reporter: string;
  labels: string[];
  parent: JiraIssueRef | null;
  subtasks: JiraIssueRef[];
  links: JiraIssueLink[];
  attachments: JiraAttachment[];
  /** `YYYY-MM-DD` ("" when none). */
  due: string;
  /** ISO 8601 ("" when not reported). */
  created: string;
  updated: string;
  /** The newest comments, oldest first (T-CHG-14; read newest first, WA-40). */
  comments: JiraComment[];
  /** The issue has more comments than are shown. */
  moreComments: boolean;
  /** How many comments the issue has. */
  commentsTotal: number;
  /** The comments could not be read (the issue could): why. */
  commentsFailed: string | null;
}

/** A page of an issue's comments counted from the newest, oldest first within the page (T-INV-41). */
export interface JiraCommentsPage {
  comments: JiraComment[];
  total: number;
  /** Older comments follow. */
  more: boolean;
}

export type JiraCommentsResult =
  | { kind: "comments"; page: JiraCommentsPage }
  | JiraNotConfigured
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

/** A comment on a Jira issue (T-CHG-14). */
export interface JiraComment {
  /** Jira's id ("" when not reported): older pages are joined without repeats. */
  id: string;
  author: string;
  /** ISO 8601. */
  created: string;
  /** Escaped, restricted Markdown from the comment's ADF. */
  body: string;
}

export type JiraIssueResult =
  | { kind: "issue"; issue: JiraIssueDetail }
  | JiraNotConfigured
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

export interface JiraTransition {
  id: string;
  name: string;
  to: string;
  toCategory: string;
  /** Required screen fields Kodare cannot fill: unavailable, with these names. */
  requiredFields: string[];
}

export type JiraTransitions =
  | { kind: "transitions"; transitions: JiraTransition[] }
  | { kind: "done" }
  /** The request failed after it left, but the issue shows the target status now: moved, not sent again (WA-26). */
  | { kind: "movedAfterFailure"; message: string }
  /** The request failed after it left and the issue still shows `status`: not moved (WA-26). */
  | { kind: "notMoved"; message: string; status: string }
  /** The request failed after it left and the issue could not be read again: it may or may not have moved. */
  | { kind: "unknown"; message: string }
  | JiraNotConfigured
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  /** Refused or not sent (a 401, a rate limit, Jira's refusal): the issue did not move. */
  | { kind: "failed"; error: JiraError; message: string };

/** What posting a comment came to (`jira_comment`, T-SAFE-04). */
export type JiraCommentResult =
  | { kind: "posted" }
  /** The POST failed after it left, but the comment is on the issue now: not to be sent again. */
  | { kind: "foundAfterFailure"; message: string }
  /** The POST failed after it left and the comment was not found: check the issue before posting again. */
  | { kind: "unknown"; message: string }
  | JiraNotConfigured
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  /** Refused or not sent: nothing was posted. */
  | { kind: "failed"; error: JiraError; message: string };

export type JiraTest =
  | { kind: "ok"; displayName: string }
  | JiraNotConfigured
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

/** Where the Jira token in use comes from (REQ-CRED-02); the token itself never reaches the frontend. */
export type TokenStatus =
  | { kind: "keyring" }
  | { kind: "env" }
  | { kind: "none" }
  | { kind: "unavailable"; reason: string }
  /** The site comes from this project's file and is not confirmed yet (J4): no token is stored, read or sent. */
  | { kind: "unconfirmed"; host: string };

/** Whether the user trusts a project (D-135, T-TRUST-01): bound to its UUID and this canonical root. A trusted
 * project's HTML pages run on open and their links open without a question; its Jira site and AI workspace need no
 * confirmation of their own. */
export interface ProjectTrust {
  trusted: boolean;
  root: string;
}

/** The terminal gate (T-INV-11, SEC-07): the terminals start when the project is trusted, its folder is known (open
 * or recent before T-INV-11) or the user started them in this session. */
export interface GateStatus {
  allowed: boolean;
  trusted: boolean;
}

/** One AI tool the upper pane offers (T-INV-11; today Claude Code only). */
export interface AiTool {
  id: string;
  name: string;
  installed: boolean;
  /** Kodare may run its official installer on the user's click (`claude.autoInstall`). */
  canInstall: boolean;
  installCommand: string;
}

/** The upper pane's AI tool (T-INV-11, D-023 amended): `missing` shows the logo and "Choose AI tool"; `off` is a plain
 * shell (auto-start off). */
export interface AiToolStatus {
  state: "ready" | "missing" | "off";
  tools: AiTool[];
}

/** Where `claude` is and its version (REQ-AGT-02, AC-M10-01). */
export interface ClaudeInfo {
  discovery:
    | { kind: "found"; path: string; source: "setting" | "path" | "installer" }
    | { kind: "notFound"; configured: string | null };
  version: string | null;
  problem: string | null;
}

/** The result of the Settings view's "Test" (`claude agents --json`, REQ-SET-03). */
export interface ClaudeTest {
  ok: boolean;
  message: string;
}

export interface SettingsLoaded {
  settings: EffectiveSettings;
  notices: string[];
  /** The global file as read (its SHA-256; null when there is none): the baseline of a write (AC-M9-03). */
  globalVersion: string | null;
  /** The project's `.kodare/settings.json` and `.kodare/config.json` as read, together (null without a project or
   * either file): the baseline of a project write (D-103, Q2). */
  projectVersion: string | null;
  /** The project's shareable configuration (Q2, D-147); null without a project. */
  shared: SharedConfig | null;
}

/** A settings file as Settings › Settings files shows it (SET-05): where, and whether it exists yet. */
export interface SettingsFile {
  path: string;
  exists: boolean;
}

/** The global settings file and, with a project, that project's two files (`settings_files`, SET-05). */
export interface SettingsFiles {
  global: SettingsFile | null;
  project: SettingsFile | null;
  shared: SettingsFile | null;
}

/** Which settings file `settings_reveal` shows (SET-05). */
export type SettingsFileKind = "global" | "project" | "shared";

/** The keys `.kodare/config.json` may hold (D-137); mirrors `settings::SHAREABLE`. */
export const SHAREABLE_SETTINGS = [
  "jira.url",
  "jira.projects",
  "jira.jql",
  "workspace.widgets",
  "aiWorkspace.directory",
  "explorer.exclude",
  "documents.indentWith",
  "documents.tabWidth",
] as const;
export type ShareableSetting = (typeof SHAREABLE_SETTINGS)[number];

/** Which project file a value comes from: the shared `config.json` or the local `settings.json` (Q2). */
export type ProjectSource = "shared" | "local";

/** Whether Git sees `.kodare/config.json`; when not, the offered `.kodare/.gitignore` (a preview, nothing written). */
export type GitignoreStatus =
  | { state: "shared" }
  | { state: "offer"; current: string | null; proposed: string }
  | { state: "unavailable"; reason: string };

export interface SharedConfig {
  /** Where each shareable key the project sets comes from; a key not listed is the global value or the default. */
  sources: Partial<Record<ShareableSetting, ProjectSource>>;
  /** Shareable keys set in the local file with a value `config.json` may hold (offered to move). */
  movable: ShareableSetting[];
  /** The project's own `explorer.exclude` patterns (SET-07), from the file `sources` names; they extend the global list. */
  exclude: string[];
  /** The project's own indentation (TASK-000103), from the files `sources` names; null: the global value applies.
   * Optional here only so samples written before it stay valid; the backend always sends it. */
  documents?: { indentWith: IndentWith | null; tabWidth: number | null };
  gitignore: GitignoreStatus;
  /** In the Kodare layout (the AI workspace is `.kodare/`, TASK-000078): what of `.kodare/` is shared in Git, per
   * folder (DEC-000025); `config.json` follows it and `gitignore` does not apply. `null` otherwise. */
  layout: LayoutShareStatus | null;
}

/** One item of `.kodare/` that can be shared in Git (TASK-000078). */
export interface LayoutShareItem {
  name: string;
  folder: boolean;
  shared: boolean;
}

/** What of `.kodare/` is shared in Git: `.kodare/.gitignore` is the record (TASK-000078). */
export interface LayoutShareStatus {
  items: LayoutShareItem[];
  /** The `.gitignore` as it is (null: none): the baseline passed back with a change. */
  current: string | null;
  /** Why Kodare cannot change it (rules it did not write, a link …); null when it can. */
  problem: string | null;
}

/** Global keys the Settings view may write (the backend refuses others, D-077); `null` removes a key. */
export type WritableSetting =
  | "terminal.fontSize"
  | "terminal.fontFamily"
  | "terminal.cursorStyle"
  | "terminal.cursorBlink"
  | "terminal.scrollback"
  | "terminal.prompt"
  | "terminal.focusReturn"
  | "explorer.exclude"
  | "explorer.showExcluded"
  | "explorer.showKodareFolder"
  | "aiWorkspace.defaultDirectory"
  | "claude.autoStart"
  | "claude.resumeFromWorklog"
  | "claude.args"
  | "claude.pollSeconds"
  | "claude.pollUnfocusedSeconds"
  | "claude.notifyWaiting"
  | "claude.followTheme"
  | "claude.models"
  | "claude.efforts"
  | "workspace.widgets"
  | "workspace.agents.max"
  | "workspace.agents.showCompleted"
  | "jira.url"
  | "jira.email"
  | "jira.statusCategories"
  | "jira.projects"
  | "jira.refreshMinutes"
  | "keyboard.shortcuts"
  | "documents.keepDrafts"
  | "documents.fontFamily"
  | "documents.fontSize"
  | "documents.defaultMode"
  | "documents.indentWith"
  | "documents.tabWidth"
  | "documents.inlineBlame"
  | "documents.scrollPastEnd"
  | "documents.minimap"
  | "documents.openIn"
  | "appearance.theme"
  | "appearance.zoom"
  | "updates.check"
  | "integration.autoInstall"
  | "rendering.safe"
  | "decisions.archiveAfterDays"
  | "decisions.tellClaude"
  | "tasks.archiveAfterDays";
export interface SettingPatch {
  key: WritableSetting;
  value: unknown;
}

/** Keys of a project's `.kodare/settings.json` (or `config.json`) the Settings view may write (D-103, D-109): the
 * widgets' choices, the project's own exclude patterns and indentation (TASK-000103), … */
export type ProjectWritableSetting =
  | "aiWorkspace.directory"
  | "explorer.exclude"
  | "workspace.github.notifications"
  | "workspace.github.showOwner"
  | "workspace.github.repos"
  | "search.includeIgnored"
  | "workspace.widgets"
  | "workspace.agents.max"
  | "workspace.agents.showCompleted"
  | "jira.url"
  | "jira.email"
  | "jira.statusCategories"
  | "jira.projects"
  | "jira.refreshMinutes"
  | "jira.jql"
  | "documents.indentWith"
  | "documents.tabWidth";
export interface ProjectSettingPatch {
  key: ProjectWritableSetting;
  value: unknown;
}

/** How a shell ended (`code` for a normal exit, `signal` when killed). */
export interface ExitInfo {
  code: number | null;
  signal: string | null;
}

/** The last message on a terminal's output channel; output itself arrives as raw bytes. */
export interface ExitMessage {
  exit: ExitInfo;
}

export interface SpawnResult {
  sessionId: string;
  /** Directory the shell started in, relative to the project root ("." for the root). */
  cwd: string;
  /** Set when the recorded directory could not be used (AC-M2-25). */
  notice: string | null;
  /**
   * The worklog resume line Claude Code was not started with because the project is not trusted (T-INV-30,
   * DEC-000013 `resume_trusted`): the Claude pane offers "Resume anyway", which types the line named from the AI workspace
   * of that moment (`worklogResumeLine`, TASK-000106), not this one. Claude terminals only.
   */
  resumeWithheld: string | null;
}

/** What runs in the foreground of a terminal (`pty_status`). */
export type Foreground = "shell" | "claude" | "other" | "exited";

/**
 * Claude Code's state from its hooks (T-HOOK-02): `idle` at its prompt (session start, turn end), `busy` (a turn or
 * tool runs), `asking` (a permission or elicitation dialog is open), `ended`, `unknown` (no event yet, or the user
 * sent Esc / Ctrl+C while it was busy or asking — that fires no hook).
 */
export type ClaudeState = "idle" | "busy" | "asking" | "ended" | "unknown";

/** A Claude terminal's hook status (`pty_status`'s `claude`). */
export interface ClaudeStatus {
  state: ClaudeState;
  /** The last hook event; null before the first. */
  event: string | null;
  /**
   * The event's detail: the notification type, the start source, the end reason, or `background` for a turn that
   * ended with background tasks still running.
   */
  detail: string | null;
  /** The Claude Code session the last event came from. */
  sessionId: string | null;
  /**
   * The background tasks (subagents, background shells, monitors) Claude Code reported running when its last turn
   * ended; null when the last event was not the end of a turn (T-CHG-19).
   */
  backgroundTasks: number | null;
  /** When the last event came (ms since the epoch). */
  at: number | null;
  /** This terminal's own statusline snapshot (model, effort, context; never account limits), H7. */
  usage: UsageSnapshot | null;
  /**
   * The Claude Code in the terminal's foreground is not the one the hooks came from: a `claude` started by hand gets
   * no hooks (DEC-000013 `hand_claude`). `state` is then `unknown` and the event fields are null (T-INV-31). The
   * backend always sends it; optional for older test data.
   */
  unhooked?: boolean;
  /**
   * When the Claude Code in the terminal's foreground started (ms since the epoch, to the second); null when none runs
   * there. No event since it started, for a while: its hooks may not work (T-INV-31b). Optional for older test data.
   */
  startedAt?: number | null;
}

/** One terminal's status from `pty_status` (the frontend's single poller). */
export interface SessionStatus {
  sessionId: string;
  foreground: Foreground;
  /** Directory relative to the project root; null when unknown or outside the root (recorded, REQ-TERM-11). */
  cwd: string | null;
  /**
   * The shell's folder wherever it is (absolute), for the pane's header (REQ-TERM-13, TASK-000131); null when unknown.
   * The backend always sends it; optional for older test data.
   */
  dir?: string | null;
  /** Claude Code's hook state, in a Claude terminal Kodare started it in with hooks; null otherwise. */
  claude: ClaudeStatus | null;
}

/** One of the Documents window's terminals, for the main window's close questions (TASK-000117). */
export interface DocumentsTerminalStatus extends SessionStatus {
  projectId: string;
}

export type AppErrorKind =
  | "NotFound"
  | "NotADirectory"
  | "UnknownProject"
  | "UnknownSession"
  | "NotWritable"
  | "Invalid"
  | "Io"
  | "Unavailable"
  | "OutsideRoot"
  | "InvalidName"
  | "AlreadyExists"
  | "TooLarge"
  | "Binary"
  | "Changed"
  /** The backup before a save could not be made; nothing was written (J15: "Save without backup" may follow). */
  | "BackupFailed"
  /** The terminal gate refused a start (T-INV-11); it is answered in the main window's terminal panes. */
  | "Gated";

// Files (M3). A `path` is relative to the project root, `/`-separated (`""` = the root). Components that are not
// UTF-8 travel in an encoded form (D-026), so treat paths as opaque keys: show the listing's `name`, and build a new
// path only as `${dirPath}/${typedName}` (or `typedName` in the root). A directory's path is a prefix of its children's.

/** What an entry is; for a symbolic link, what it points to. */
export type EntryKind = "dir" | "file" | "other";

export interface DirEntry {
  /** Display name (lossy for names that are not UTF-8). */
  name: string;
  path: string;
  kind: EntryKind;
  symlink: boolean;
  /** A link pointing outside the root: shown dimmed, never opened or expanded (REQ-EXP-05). */
  outsideRoot: boolean;
  /** A link that does not resolve. */
  broken: boolean;
  /** Matches an exclude glob (itself or a directory above it). */
  excluded: boolean;
}

export interface DirListing {
  entries: DirEntry[];
  /** The directory had more entries than are listed. */
  limited: boolean;
}

/** What a document was read as; the save model compares it before writing (ADR-0004). */
export interface Baseline {
  /** Nanoseconds since the epoch, as a decimal string. */
  mtimeNs: string;
  size: number;
  sha256: string;
}

/** A text encoding other than UTF-8 that a file was decoded from (T-INV-63): UTF-16 by its byte-order mark, UTF-8
 * with invalid bytes (shown as U+FFFD), or the single-byte fallback Windows-1252. */
export type TextEncoding = "utf-16le" | "utf-16be" | "utf-8-invalid" | "windows-1252";

export type FileContent =
  | {
      kind: "text";
      text: string;
      editable: boolean;
      baseline: Baseline;
      /** Set for a decision protocol file in the AI workspace's `decisions/` (its decision ID): read-only, opened
       * in its decision view (T-M6-08, F-M6-03). */
      decision?: string;
      /** The user may not write the file (mode bits): the tab asks once before the first change (T-INV-04). */
      readOnly?: boolean;
      /** Set when the file is not UTF-8: the encoding its text was decoded from. Then `editable` is false: shown
       * read-only with the encoding named, never saved (T-INV-63, DOC-08, DEC-000015 `encodings`). */
      encoding?: TextEncoding;
      /** Set when the file is over 50 MiB and only its first 5 MiB are shown, cut after a whole line: the file's size.
       * Then `editable` is false and the baseline is of the shown head (T-INV-71, STAB-20). */
      truncated?: number;
    }
  | { kind: "image"; mime: string; size: number }
  | { kind: "tooLarge"; size: number }
  | { kind: "binary"; size: number };

/**
 * What the project's `.editorconfig` files say about one document (T-INV-77, DOC-07, D-285): only the properties
 * Kodare supports; an absent field is not set. `charset` is a check only (Kodare saves UTF-8). `files`: the
 * `.editorconfig` files that set something (wire paths, the farthest first); `problems`: what the size limits skipped.
 */
export interface EditorConfig {
  indentStyle?: "tab" | "space";
  /** Columns per indentation level (1–16). */
  indentSize?: number;
  /** Columns a tab is shown as (1–16). */
  tabWidth?: number;
  endOfLine?: "lf" | "crlf" | "cr";
  insertFinalNewline?: boolean;
  trimTrailingWhitespace?: boolean;
  charset?: string;
  files: string[];
  problems?: string[];
}

/** Result of a save: written (with the new baseline), or the file changed on disk meanwhile (nothing written;
 * `current` is null when it was deleted) (ADR-0004). */
export type WriteOutcome =
  { kind: "saved"; baseline: Baseline } | { kind: "conflict"; current: Baseline | null };

/** Every file under the root for Ctrl+P (AC-M3-32). */
export interface FileList {
  files: string[];
  /** More files exist than were listed (50 000 cap). */
  limited: boolean;
}

/** One matching line of a content search (AC-M3-31). Ranges are `[start, end)` in UTF-16 code units. */
export interface SearchHit {
  path: string;
  /** 1-based. */
  line: number;
  /** The first match within the line. */
  column: [number, number];
  /** At most 200 characters of the line around the first match. */
  snippet: string;
  /** Every match within `snippet`. */
  highlights: [number, number][];
  /** The snippet starts after / ends before the line's start / end. */
  cutStart: boolean;
  cutEnd: boolean;
}

export interface SearchDone {
  /** Stopped at 1 000 hits or at the file cap. */
  limited: boolean;
  /** Stopped by a newer search or `searchCancel`. */
  cancelled: boolean;
  filesSearched: number;
}

/** Changed paths of watched directories (T-M4-02): the entries themselves, root-relative wire paths per project. */
export interface WatchBatch {
  /** `root` absent: the project's own root; `aiWorkspace`: paths relative to the AI workspace outside it (T-M5-02). */
  projects: { id: string; root?: RootKind; paths: string[] }[];
  /** The global settings file changed. */
  globalSettings: boolean;
  /** Events were lost or too many to list: re-list and re-check everything shown. */
  rescan: boolean;
}

/** What a search sends over its channel: batches of hits, then `done` once. */
export type SearchMessage = { hits: SearchHit[] } | { done: SearchDone };

/** A position in CSS pixels of the window. */
export interface Point {
  x: number;
  y: number;
}

/** Messages of the native drag-and-drop channel (AC-M3-30): positions while files are dragged over the window, then
 * a drop with a single-use token, and progress while it is imported. Never an outside path. */
export type DropMessage =
  | { enter: { position: Point } }
  | { over: { position: Point } }
  | "leave"
  | { drop: { token: string; names: string[]; position: Point } }
  | { progress: { token: string; copied: number; total: number } };

export interface ImportResult {
  /** Paths of the copies. */
  copied: string[];
  /** One message per item that was not copied. */
  failed: string[];
}

/**
 * The draft of one unsaved document (J12, D-144), kept in Kodare's private state folder while
 * `documents.keepDrafts` is on. `key` identifies the document within its project (`file:<root>:<path>` or
 * `untitled:<title>`); `baseline` is the file the edits are based on (null: untitled, or deleted on disk).
 */
export interface Draft {
  key: string;
  kind: "file" | "untitled";
  path: string | null;
  root: RootKind | null;
  title: string;
  text: string;
  baseline: Baseline | null;
  /** When it was written, milliseconds since the epoch (set by the backend; 0 when sent). */
  savedMs: number;
}

/**
 * How Kodare's previous run ended (T-INV-16, STAB-03), from its running marker: `unclean` — it never reached its exit
 * (a crash, a kill, a power loss); `sessionEnd` — a logout or shutdown closed it with `lostUnsaved` unsaved documents
 * that were not kept as drafts.
 */
export interface PreviousRun {
  end: "unclean" | "sessionEnd";
  /** When it started, milliseconds since the epoch (0: not known). */
  startedMs: number;
  /** Its version ("" when not known). */
  version: string;
  lostUnsaved: number;
}

/** The main window's page stopped (its web process ended) and was reloaded in this run (T-INV-16). */
export interface PageEnd {
  /** WebKit's reason: "crashed", "exceeded-memory-limit", "terminated-by-api" or "unknown". */
  reason: string;
  atMs: number;
}

/** `run_status`: told once per run (T-INV-16). `draftsOffered`: drafts were offered before (DEC-000015: once). */
export interface RunStatus {
  previous: PreviousRun | null;
  pageEnd: PageEnd | null;
  draftsOffered: boolean;
}

/** How this Kodare was installed (T-INV-27), which decides what the update notice says. */
export type InstallKind =
  "appImage" | "dnfRepository" | "rpm" | "deb" | "flatpak" | "macApp" | "homebrew" | "other";

/** `update_check` (T-INV-27): the latest release against this Kodare. */
export interface UpdateCheck {
  /** This Kodare's version (display form; the placeholder in a development build). */
  current: string;
  /** The latest release, display form ("26.4.0380"). */
  latest: string;
  /** The latest release is newer than this one (never in a development build). */
  available: boolean;
  /** A development build: not compared. */
  development: boolean;
  /** The latest release's page (built by the backend from the version). */
  url: string;
  install: InstallKind;
}

/** One backup of a file (REQ-DOC-25), newest first in a listing. */
export interface BackupInfo {
  /** Its name, used to read it. */
  name: string;
  /** When it was made, milliseconds since the epoch. */
  timeMs: number;
  size: number;
}

/**
 * The project's worklog folder (REQ-WLOG-02, T-M5-06): `dir` and `created` are wire paths under `root` — the project's,
 * or the AI workspace's when it lies outside the project (D-114).
 */
export interface WorklogInfo {
  root: RootKind;
  dir: string;
  created: string[];
  /**
   * The folder as a line for Claude Code names it (the save line): relative to the project root inside it, else
   * absolute; null when not every component is a plain name (then no line names it, D-122).
   */
  promptDir: string | null;
}

/** Where the effective AI workspace value came from (REQ-AIW-01). */
export type AiwsSource = "project" | "global" | "builtin";

/**
 * The AI workspace folder's state (REQ-AIW-04); `unconfirmed`: an outside path not confirmed yet (D-112); `refused`:
 * a folder Kodare never uses as an AI workspace (the project's `.git/` or `.kodare/`, home, `/`, a system or key
 * folder; D-143), `caution` says why.
 */
export type AiwsState =
  "ok" | "missing" | "notADirectory" | "inaccessible" | "notWritable" | "unconfirmed" | "refused";

/** The project's effective AI workspace (`aiws_status`, T-M5-01). */
export interface AiwsStatus {
  /** The value as configured (`../ai/p`, `~/notes`, `workspace`). */
  configured: string;
  source: AiwsSource;
  /** Absolute and lexically normalized; passed back to `aiwsConfirm`. */
  path: string;
  /** Wire path relative to the root when the folder is inside it. */
  wirePath: string | null;
  /** `path` as `~/…` when it is beneath the home folder (DEC-000015 `aiws_path`); null otherwise. */
  homePath: string | null;
  insideRoot: boolean;
  state: AiwsState;
  /** The user must confirm this path before it is used (D-112); `state` is `unconfirmed` until then. */
  needsConfirmation: boolean;
  /**
   * Why the folder is refused (`state` is `refused`), or a warning about a sensitive folder that is still used (a
   * hidden folder in the home folder, one that contains the project or the home folder; D-143); null otherwise.
   */
  caution: string | null;
  /**
   * Whose the folder is by `<aiws>/.kodare/owner.json` (T-M5-03); null while it is not looked at (any state but `ok`
   * and `notWritable`, or a folder that is or contains the project's).
   */
  owner: AiwsOwner | null;
  /**
   * The location in use before the setting last changed (T-M5-04, AC-M5-05, D-119): left untouched and shown until
   * `aiwsDismissPrevious`; null when there is none.
   */
  previous: AiwsPrevious | null;
  /**
   * Another open project holds the folder's write lock (H9, T-M5-08): who, so the user can close it there; null when
   * this project holds it, nobody does, or it is not looked at (as `owner`).
   */
  heldBy: AiwsHeldBy | null;
}

/** Who holds an AI workspace's write lock instead of this project (T-M5-08). */
export interface AiwsHeldBy {
  /** The holder's project root; null when its record cannot be read. */
  projectRoot: string | null;
  name: string | null;
  /** The Kodare process holding it. */
  pid: number | null;
  /** The same project, open in another Kodare process. */
  thisProject: boolean;
}

/** A previous AI workspace location (D-119), looked at as the current one is (D-112). */
export interface AiwsPrevious {
  /** Absolute and normalized; passed back to `aiwsDismissPrevious`. */
  path: string;
  state: AiwsState;
  /**
   * Its top-level entries (Kodare's `.kodare` not counted), at most 1000; null when it is not listed (any state but
   * `ok` and `notWritable`, or a folder that is or contains the project's).
   */
  entries: number | null;
}

/**
 * The AI workspace's owner record (T-M5-03, REQ-AIW-07): `none` (no record yet), `self` (this project at this root),
 * `moved` (this project's UUID at another root: moved or copied), `other` (another project uses the folder: shared,
 * AC-M5-06), `unreadable` (the record cannot be used; left as it is until "Take ownership").
 */
export type AiwsOwner =
  | { kind: "none" }
  | { kind: "self" }
  | { kind: "moved"; previousRoot: string }
  | { kind: "other"; projectId: string; projectRoot: string; name: string }
  | { kind: "unreadable"; reason: string };

/**
 * Why "Initialize structure" left an existing entry alone (T-M5-05): `differs` (a file whose content is not the
 * template's), `link` (a symbolic link, not followed), `notAFile` (something that is not a regular file where a
 * template belongs), `notAFolder` (something that is not a folder where a folder belongs; nothing beneath it was
 * created), `unreadable` (no permission).
 */
export type AiwsInitKept = "differs" | "link" | "notAFile" | "notAFolder" | "unreadable";

/**
 * What "Initialize structure" did (`aiws_init_structure`, T-M5-05, AC-M5-10). Paths are wire paths relative to
 * `root`: the project's when the AI workspace is inside it, else the AI workspace's (D-114).
 */
export interface AiwsInitReport {
  root: RootKind;
  createdDirs: string[];
  createdFiles: string[];
  /** Templates already there unchanged (and the worklog, which is the user's from its creation on). */
  existing: string[];
  /** Existing entries left unchanged, with why. */
  userFiles: { path: string; reason: AiwsInitKept }[];
  /** Templates on disk with an older version stamp than the bundled one (left unchanged). */
  newerAvailable: { path: string; onDisk: number; bundled: number }[];
}

export interface FileStat {
  kind: EntryKind;
  size: number;
  mtimeNs: string;
}

// ---- Decisions (T-M6-06; the derivation is T-M6-02's, the file models T-M6-01's, D-172) -------------------------
// The derived state is camelCase; the embedded file models keep the files' snake_case names. Every string from a
// decision file is untrusted text: shown as text, never as HTML (REQ-DEC-17, T-M7-03).

export type DecisionCategory =
  | "product"
  | "architecture"
  | "security"
  | "data_model"
  | "persistence"
  | "interface"
  | "dependency"
  | "compatibility"
  | "requirements"
  | "maintenance"
  | "other";
export type DecisionPriority = "blocking" | "normal";
export type DecisionStatus = "pending" | "answered" | "superseded" | "withdrawn" | "invalid";
/** The sub-state a superseded or withdrawn decision keeps. */
export type DecisionWas = "pending" | "answered";
export type AnsweredBy = "user" | "claude_auto";
/** Where an answer version came from on this machine (D-159): "Answered in Kodare" / "External — no Kodare record
 * on this machine". `answeredBy` alone is never shown as provenance. */
export type Provenance = "kodare" | "external";
export type AnswerVersionState = "active" | "replaced" | "invalid";
export type ProposalStatus = "open" | "accepted" | "not_used" | "invalid";
export type DecisionReasonCode =
  | "decision_file"
  | "duplicate_id"
  | "no_decision"
  | "invalid_answer"
  | "orphan_versions"
  | "decision_edited"
  | "archived";
export type DecisionWarningCode =
  "unknown_supersedes" | "unknown_related" | "unknown_superseded_by";
export type DecisionFileKind = "decision" | "answer" | "closed" | "proposed" | "used";
export type DecisionFileStatus =
  | "valid"
  | "active"
  | "replaced"
  | "open"
  | "accepted"
  | "not_used"
  | "applied"
  | "invalid"
  | "orphan"
  | "incomplete"
  | "ignored";
export type DecisionFileReason =
  | "not_regular"
  | "unreadable"
  | "no_decision"
  | "decision_invalid"
  | "decision_incomplete"
  | "duplicate_id"
  | "archived";

/** A validation problem (one of 51 stable snake_case codes, D-172). */
export interface DecisionProblem {
  code: string;
  /** Where in the file (`questions[2].options[1].id`); empty for the whole file. */
  path: string;
  message: string;
  line: number | null;
  column: number | null;
}

export interface DecisionFileLink {
  path: string;
  line?: number;
  note?: string;
}

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
  preview?: { kind: "markdown" | "code"; language?: string; content: string };
}

interface DecisionQuestionBase {
  id: string;
  header: string;
  prompt: string;
  required: boolean;
}
export type DecisionQuestion = DecisionQuestionBase &
  (
    | { type: "single" | "yes_no"; options: DecisionOption[]; allow_other: boolean }
    | {
        type: "multiple";
        options: DecisionOption[];
        allow_other: boolean;
        min_select: number;
        max_select: number;
      }
    | { type: "text"; multiline: boolean; max_length: number; placeholder?: string }
  );

/** A validated decision file (§4). */
export interface DecisionFile {
  schema_version: number;
  id: string;
  created_at: string;
  title: string;
  category: DecisionCategory;
  priority: DecisionPriority;
  blocking: string[];
  context: {
    description: string;
    why_human_input: string;
    impact: string;
    task_id?: string;
    alternatives?: string;
    files: DecisionFileLink[];
  };
  questions: DecisionQuestion[];
  recommendation: {
    question_id: string;
    option_ids?: string[];
    text?: string;
    rationale: string;
  }[];
  supersedes: string[];
  related: string[];
  requires_human: boolean;
}

export interface DecisionQuestionAnswer {
  question_id: string;
  option_ids?: string[];
  other_text?: string;
  text?: string;
  comment?: string;
}

/** A validated answer file (§5). */
export interface DecisionAnswerFile {
  schema_version: number;
  decision_id: string;
  decision_sha256: string;
  answered_at: string;
  answer_version: number;
  replaces_sha256?: string;
  answered_by: AnsweredBy;
  proposal_sha256?: string;
  countdown_seconds?: number;
  answers: DecisionQuestionAnswer[];
  note?: string;
}

export interface AnswerVersion {
  version: number;
  file: string;
  sha256: string | null;
  state: AnswerVersionState;
  answeredBy: AnsweredBy | null;
  answeredAt: string | null;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  answer: DecisionAnswerFile | null;
}

export interface DecisionProposal {
  file: string;
  sha256: string | null;
  state: ProposalStatus;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  proposal: {
    schema_version: number;
    decision_id: string;
    decision_sha256: string;
    proposed_at: string;
    answers: DecisionQuestionAnswer[];
    rationale?: string;
  } | null;
}

export interface DecisionClosure {
  file: string;
  sha256: string | null;
  applied: boolean;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  closure: {
    schema_version: number;
    decision_id: string;
    decision_sha256: string;
    closed_at: string;
    status: "withdrawn" | "superseded";
    superseded_by?: string;
    reason?: string;
  } | null;
}

/** Claude's used mark (`kodare-decision used`, T-INV-50): current when it names the active answer version. */
export interface DecisionUsed {
  file: string;
  sha256: string | null;
  current: boolean;
  answerVersion: number | null;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  used: {
    schema_version: number;
    decision_id: string;
    decision_sha256: string;
    answer_sha256: string;
    used_at: string;
    note?: string;
  } | null;
}

/** One entry of the decisions folder. */
export interface DecisionFileState {
  name: string;
  decisionId: string | null;
  kind: DecisionFileKind | null;
  version: number | null;
  status: DecisionFileStatus;
  sha256: string | null;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  detail: string | null;
}

/** Why there is no decisions state: the AI workspace cannot be read (`aiws_status` says why), it has no
 * `decisions/` ("Initialize structure", T-M7-02), or the folder cannot be listed. */
export interface DecisionsUnavailable {
  reason: "aiWorkspace" | "noFolder" | "unreadable";
  detail: string | null;
}

/** Counts for badges. */
export interface DecisionCounts {
  pending: number;
  /** Pending decisions of priority `blocking`. */
  blocking: number;
  answered: number;
  superseded: number;
  withdrawn: number;
  invalid: number;
  /** Files being written (younger than 2 s): not reported invalid. */
  incomplete: number;
  /** Decisions in `decisions/archive/` (T-INV-50): listed by `decisions_archived`, not in `entries`. */
  archived: number;
}

/** One decision in the list (no question bodies). */
export interface DecisionEntry {
  id: string;
  status: DecisionStatus;
  was: DecisionWas | null;
  /** The decision file's SHA-256; changes with every edit. */
  sha256: string | null;
  title: string | null;
  category: DecisionCategory | null;
  priority: DecisionPriority | null;
  createdAt: string | null;
  requiresHuman: boolean;
  blockedTasks: string[];
  unansweredRequired: number | null;
  activeVersion: number | null;
  versions: number;
  answeredBy: AnsweredBy | null;
  /** The active version's provenance. */
  provenance: Provenance | null;
  proposal: ProposalStatus | null;
  editedAfterSeen: boolean;
  firstSeen: string | null;
  lastEventAt: string | null;
  reasons: DecisionReasonCode[];
  warnings: number;
  /** Answer versions saved in Kodare for this decision file that are missing or changed (T-M6-08, F-M6-04). */
  recordedAnswersLost: number;
  /** Claude marked it used on its active answer (T-INV-50). */
  used: boolean;
  /** In `decisions/archive/` (T-INV-50): read-only. */
  archived: boolean;
}

/** A project's decisions (`decisions_list`, and each update). */
export interface DecisionsSummary {
  /** Grows with every change of anything derived; a detail older than the summary is stale. */
  revision: number;
  unavailable: DecisionsUnavailable | null;
  counts: DecisionCounts;
  /** Pending first (blocking, then oldest), then the rest newest event first. */
  entries: DecisionEntry[];
}

/** What `decisions_listen`'s channel carries: project `id`'s (the session id) new summary. */
export interface DecisionsUpdate {
  id: string;
  summary: DecisionsSummary;
}

/** One decision in full (`decision_show`). Pass `sha256` back when answering. */
export interface DecisionDetail {
  revision: number;
  id: string;
  status: DecisionStatus;
  was: DecisionWas | null;
  file: string | null;
  sha256: string | null;
  title: string | null;
  category: DecisionCategory | null;
  priority: DecisionPriority | null;
  createdAt: string | null;
  requiresHuman: boolean;
  blockedTasks: string[];
  unansweredRequired: number | null;
  activeVersion: number | null;
  answers: AnswerVersion[];
  proposal: DecisionProposal | null;
  closure: DecisionClosure | null;
  /** Claude's used mark (T-INV-50). */
  used: DecisionUsed | null;
  /** In `decisions/archive/` (T-INV-50): read-only, no correction. */
  archived: boolean;
  supersededBy: string[];
  supersedes: string[];
  related: string[];
  referencedBy: string[];
  reasons: { code: DecisionReasonCode; files: string[] }[];
  warnings: { code: DecisionWarningCode; id: string }[];
  editedAfterSeen: boolean;
  firstSeen: string | null;
  lastEventAt: string | null;
  decision: DecisionFile | null;
  /** One per entry of `answers`, same order. */
  provenance: { version: number; provenance: Provenance; recordedAt: string | null }[];
  /** `context.files` paths that do not exist in the project (a warning). */
  missingFiles: string[];
  /** Answer versions this machine recorded for the current decision file (matched on its hash) that are gone
   * (`changed: false`) or hold other bytes, ascending (T-M6-08, F-M6-04). */
  recordedAnswersLost: { version: number; file: string; recordedAt: string; changed: boolean }[];
  /** The folder's files of this decision. */
  files: DecisionFileState[];
}

// ---- Tasks (T-TASK-c, D-200): `<aiws>/tasks/`, a visualisation of Claude Code's work ----------------------------------

/** A task's status (five, fixed). */
export type TaskStatus = "todo" | "in_progress" | "in_review" | "blocked" | "done";
/** Who works on a task. */
export type TaskAssignee = "claude" | "user" | "none";
/** Who created a task. */
export type TaskActor = "user" | "claude";

/** One line of a task's log: `- 2026-11-29 15:40 claude: started.` (`at`/`by` null for a line in another shape). */
export interface TaskLogEntry {
  /** Local time, `YYYY-MM-DD HH:MM`. */
  at: string | null;
  /** `claude`, `user` (or what a hand-written line names). */
  by: string | null;
  text: string;
}

/** A `##` section of a task's body other than Description, Done when and Log (kept as it is). */
export interface TaskSection {
  heading: string | null;
  text: string;
}

/** Counts for badges (the Tasks tab's badge: `inProgress`). */
export interface TaskCounts {
  todo: number;
  inProgress: number;
  inReview: number;
  blocked: number;
  done: number;
  /** Task files with a problem. */
  invalid: number;
  /** Task files being written (younger than 2 s): not reported invalid. */
  incomplete: number;
  /** Tasks in `tasks/archive/` (TASK-000050): listed by `tasks_archived`, not in `entries`. */
  archived: number;
}

/** One task in the list (no description, done-when list or log: those come with `task_show`). */
export interface TaskEntry {
  id: string;
  title: string;
  status: TaskStatus;
  assignee: TaskAssignee;
  labels: string[];
  blockedReason: string | null;
  refs: string[];
  createdBy: TaskActor;
  createdAt: string;
  updatedAt: string;
  /** The last log line (the board's cards show it). */
  lastLog: TaskLogEntry | null;
  /** The place in the backlog's order (0 = top) of an open task; null for a done one. */
  rank: number | null;
  /** The task file's SHA-256: pass it to `task_update` as the version the edit started from. */
  sha256: string;
}

/** A task file that is not a valid task. */
export interface TaskFileProblem {
  name: string;
  status: "invalid" | "incomplete" | "unreadable";
  problems: DecisionProblem[];
  /** Why it could not be read. */
  detail: string | null;
}

/** A project's tasks (`tasks_list`, and each update). `unavailable.reason` `noFolder`: there is no `tasks/` yet (the
 * first task, from `kodare-task new` or quick-add, creates it). */
export interface TasksSummary {
  /** Grows with every change of anything derived. */
  revision: number;
  unavailable: DecisionsUnavailable | null;
  counts: TaskCounts;
  /** The open tasks in the backlog's order (top first), then the done tasks newest first. */
  entries: TaskEntry[];
  files: TaskFileProblem[];
  /** Problems of `backlog.yaml` (its usable entries still count). */
  backlogProblems: DecisionProblem[];
}

/** What `tasks_listen`'s channel carries: project `id`'s (the session id) new summary. */
export interface TasksUpdate {
  id: string;
  summary: TasksSummary;
}

/** One task in full (`task_show`, and the answer of every change). Task text is untrusted: render it as sanitised
 * Markdown. */
export interface TaskDetail {
  revision: number;
  /** In `tasks/archive/` (TASK-000050): read-only; `file` is then `archive/<year>/TASK-NNNNNN.md`. */
  archived: boolean;
  /** The file's path in `tasks/`. */
  file: string;
  /** Pass back with `task_update`. */
  sha256: string;
  schemaVersion: number;
  id: string;
  title: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  createdBy: TaskActor;
  assignee: TaskAssignee;
  labels: string[];
  /** Set exactly while blocked. */
  blockedReason: string | null;
  /** The status `unblock` returns to (only while blocked). */
  blockedFrom: TaskStatus | null;
  refs: string[];
  /** Markdown of `## Description`. */
  description: string;
  /** Markdown of `## Done when`. */
  doneWhen: string;
  sections: TaskSection[];
  log: TaskLogEntry[];
}

/** The fields `task_update` changes; a missing one stays as it is. */
export interface TaskFields {
  title?: string;
  assignee?: TaskAssignee;
  labels?: string[];
  refs?: string[];
  /** Only for a blocked task. */
  blockedReason?: string;
  description?: string;
  doneWhen?: string;
}

/** Where `task_reorder` moves an open task: the top, the bottom, or the n-th place of the Todo list. */
export type TaskPosition = { to: "top" } | { to: "bottom" } | { to: "todo"; index: number };

// ---- Decisions: answering (T-M6-04, decision protocol §5, §7) ----

/** What the user filled in (`decision_answer`). */
export interface DecisionAnswerForm {
  answers: DecisionQuestionAnswer[];
  /** The reason for a correction (D-163), Markdown; optional. */
  note?: string | null;
  /** The proposal the form showed as a suggestion (auto mode, §7.3), by its file's SHA-256. */
  proposalSha256?: string | null;
}

/**
 * What the form was opened with: the decision file's hash and the active answer version with its hash (both null
 * for a first answer). Anything else on disk when saving refuses with nothing written.
 */
export interface DecisionAnswerExpected {
  decisionSha256: string;
  activeVersion: number | null;
  activeSha256: string | null;
}

/** The result of `decision_answer` and `decision_commit_proposal`: the file written, or why nothing was. */
export type DecisionAnswerOutcome =
  | {
      kind: "answered";
      decisionId: string;
      /** The new file in `decisions/` (`DEC-NNNNNN.answer.yaml` or `.answer.<n>.yaml`). */
      answerFile: string;
      answerVersion: number;
      answerSha256: string;
    }
  /** The write gate refused (another project's AI workspace or lock, not `ok`, no `decisions/`). */
  | { kind: "gate"; message: string }
  /** The decision, its proposal or the active answer the form started from is not what was shown. */
  | { kind: "changed"; message: string }
  /** A first answer, but the decision was answered meanwhile. */
  | { kind: "answeredMeanwhile"; message: string; activeVersion: number | null }
  /** A correction, but another version became active meanwhile. */
  | { kind: "correctedMeanwhile"; message: string; activeVersion: number | null }
  /** Missing, invalid, withdrawn or superseded. */
  | { kind: "notAnswerable"; message: string; status: DecisionStatus | null }
  /** Auto mode: the level does not allow committing this proposal, the user paused it, or not yet; match on
   * `reason`, never on `message` (T-INV-49, WB-22). */
  | { kind: "notEligible"; reason: DecisionIneligibleReason; message: string }
  /** The answer breaks the protocol's rules: every problem. */
  | { kind: "invalid"; problems: DecisionProblem[] }
  | { kind: "io"; message: string };

/** Why a proposal may not be committed (`kodare_core::decisions::auto::IneligibleReason`, T-INV-49): the level is
 * off, the decision is not pending, has a proposal already, requires a human, is blocking at level normal, was edited
 * after Kodare first showed it, the user paused the proposal, or it has not been shown for the whole countdown yet. */
export type DecisionIneligibleReason =
  | "off"
  | "notPending"
  | "hasProposal"
  | "requiresHuman"
  | "blocking"
  | "editedAfterSeen"
  | "paused"
  | "notYet";

/** How far Claude Code may answer by proposal (§7.1, D-165); `off` by default. */
export type DecisionAutoLevel = "off" | "normal" | "all_except_locked";

/** A project's auto mode, stored in Kodare's own config (D-166). */
export interface DecisionAutoSettings {
  level: DecisionAutoLevel;
  /** 3..120 seconds. */
  countdownSeconds: number;
}

/** A proposal the user paused (§7.3, F-M6-02): never committed automatically; kept in Kodare's own config. */
export interface DecisionPausedProposal {
  decisionId: string;
  proposalSha256: string;
  /** RFC 3339, UTC. */
  pausedAt: string;
}

// ---- The Decision Inbox window (T-M7-06) ----

/** An open project as the main window reports it to the Inbox window (`inbox_sync`). */
export interface InboxProject {
  /** Session id. */
  id: string;
  /** The tab label. */
  name: string;
  /** Canonical root. */
  root: string;
}

/** "Show this project" (the widget's button, `kodare --decisions [dir]`): acted on once per `seq`. */
export interface InboxRequest {
  seq: number;
  projectId: string | null;
  /** A canonical root from the command line; matched once that project is open. */
  root: string | null;
  /** The decision to select (an unsent answer named in the main window's close question, T-M7-07). */
  decisionId: string | null;
}

/** What the Inbox window's channel (`inbox_listen`) carries, whole, on every change. */
export interface InboxSnapshot {
  /** The main window's open projects in tab order. */
  projects: InboxProject[];
  /** The main window's active project. */
  active: string | null;
  request: InboxRequest | null;
  alwaysOnTop: boolean;
  reopenAtStart: boolean;
  /** Grows each time closing the window waits for the user (unsent answers, T-M7-07): ask once per value. */
  closeAsked: number;
}

/** A decision the Inbox window holds an unsent answer for (`inbox_drafts`, T-M7-07). */
export interface InboxDraft {
  projectId: string;
  decisionId: string;
  title: string;
}

/** What the main window's Inbox channel (`inbox_main_listen`, T-M7-07) carries. */
export type InboxMainEvent =
  | { kind: "drafts"; drafts: InboxDraft[] }
  | { kind: "openFile"; projectId: string; path: string; line: number | null }
  | { kind: "openDecision"; projectId: string; decisionId: string }
  /** The Inbox window's auto mode chip: Settings › Project › Decisions (T-INV-48). */
  | { kind: "openSettings"; projectId: string }
  /** A clicked notification that Claude Code asks or waits in the project (T-INV-19). */
  | { kind: "showProject"; projectId: string }
  /** A card of the Tasks window: open the task as its document (T-TASK-e). */
  | { kind: "openTask"; projectId: string; taskId: string };

// ---- The Tasks window (T-TASK-e) ----

/** "Show this project" (the widget's button, `kodare --tasks [dir]`): acted on once per `seq`. */
export interface TasksWindowRequest {
  seq: number;
  projectId: string | null;
  /** A canonical root from the command line; matched once that project is open. */
  root: string | null;
}

/** What the Tasks window's channel (`tasks_window_listen`) carries, whole, on every change. */
export interface TasksWindowSnapshot {
  /** The main window's open projects in tab order. */
  projects: InboxProject[];
  /** The main window's active project. */
  active: string | null;
  request: TasksWindowRequest | null;
  alwaysOnTop: boolean;
  reopenAtStart: boolean;
}

// ---- The Documents window (TASK-000090) ----

/** One tab of the Documents window, as the main window needs it (`documents_window_tabs`). */
export interface WindowTab {
  id: string;
  /** A file tab's wire path (null for an untitled document or a view). */
  path: string | null;
  root: RootKind;
  unsaved: boolean;
}

/** What the Documents window's channel (`documents_window_listen`) carries. A message's body is checked by the page
 * that takes it (src/documentsWindow/messages.ts). */
export type DocumentsWindowEvent =
  | {
      kind: "state";
      /** The main window's open projects in tab order. */
      projects: InboxProject[];
      /** The main window's active project. */
      active: string | null;
      /** The panel's tab ids per project. */
      panelTabs: Record<string, string[]>;
      alwaysOnTop: boolean;
      reopenAtStart: boolean;
      /** Grows each time the user asks to close the window while it holds unsaved documents. */
      closeAsked: number;
      /** Its terminal pane as last set (TASK-000100); the page takes it from the first state only. */
      terminal?: DocumentsTerminalState;
    }
  | { kind: "message"; projectId: string; body: unknown }
  /** Hand the unsaved documents of these projects back (`documentsWindowReturned` with `seq`). */
  | { kind: "return"; seq: number; projectIds: string[] };

/** What the main window's Documents-window channel (`documents_window_main_listen`) carries. */
export type DocumentsMainEvent =
  | { kind: "tabs"; projectId: string; tabs: WindowTab[] }
  | { kind: "message"; projectId: string; body: unknown };

/** A new pending decision for the desktop notification (`decision_desktop_notify`, D-187). */
export interface DesktopNote {
  projectId: string;
  decisionId: string;
  title: string | null;
  blocking: boolean;
  /** The project's name when it is not the active one. */
  project: string | null;
}

/** Claude Code started asking or waiting for the user (`claude_waiting_notify`, T-INV-19). */
export interface ClaudeWaitingNote {
  projectId: string;
  /** The project's name. */
  project: string;
  /** A question or permission dialog (true), or a finished turn (false). */
  asking: boolean;
}

/** Error raised by every IPC wrapper when a command fails. */
export class IpcError extends Error {
  readonly kind: AppErrorKind | "Unknown";
  constructor(kind: AppErrorKind | "Unknown", message: string) {
    super(message);
    this.name = "IpcError";
    this.kind = kind;
  }
}

/** A managed block's state in a file (ADR-0008, AC-M8-01; `managed::block::BlockState`). */
export type BlockState =
  | { kind: "notInstalled" }
  | { kind: "upToDate" }
  | { kind: "updateAvailable"; installed: number }
  | { kind: "userModified"; installed: number }
  | { kind: "newer"; installed: number }
  | { kind: "malformed"; reason: string }
  | { kind: "duplicate" };

/** Where a new managed block goes. */
export type BlockPlacement = "top" | "bottom";

/** `managed_block_plan`'s answer: the state, the text after the install, or why nothing would be written. */
export interface BlockPlan {
  state: BlockState;
  next: string | null;
  refused: string | null;
}
