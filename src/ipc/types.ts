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
  /** The left panel's selected tab and the collapsed widgets (REQ-WS-01, -02). Untrusted: the tab may be anything. */
  workspace: { tab: string; collapsed: string[] };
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
export type RootKind = "project" | "aiWorkspace";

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
}

export interface EffectiveSettings {
  /** `prompt`: what new shells show (`PS1`); empty: the shell's own (D-106). */
  terminal: { fontSize: number; scrollback: number; shell: string | null; prompt: string };
  /** `showExcluded`: global only (F14-10). */
  explorer: { exclude: string[]; showExcluded: boolean };
  /** Search and Ctrl+P (H9, D-137): Git-ignored files included; per project (its `.kodare/settings.json`), off by
   * default and without a project. */
  search: { includeIgnored: boolean };
  aiWorkspace: { defaultDirectory: string; projectDirectory: string | null };
  integration: { autoInstall: boolean };
  /** Claude Code in the upper terminal (REQ-TERM-17/-18); applied by the backend when a session starts. */
  claude: {
    autoStart: boolean;
    autoInstall: boolean;
    path: string | null;
    resumeFromWorklog: boolean;
    /** The Agents source's interval while shown: focused / not focused (AC-M10-04). */
    pollSeconds: number;
    pollUnfocusedSeconds: number;
  };
  /** The Workspace panel's widgets: every known one once, in the configured order (REQ-WS-04, AC-M9-01). */
  workspace: {
    widgets: WidgetSetting[];
    /** The Agents widget: at most `max` sessions listed; finished ones only with `showCompleted` (F14-07, -14). */
    agents: { max: number; showCompleted: boolean };
    /** The GitHub widget (D-102): notifications listed; repositories named with their owner ("octo/hello"). Per
     * project (D-103): from the project's `.kodare/settings.json`, the defaults without a project. */
    github: { notifications: boolean; showOwner: boolean };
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
  };
  /** The keyboard shortcuts the user changed (D-108): action → keys; "" turns one off. */
  keyboard: { shortcuts: Record<string, string> };
  /** Drafts of unsaved documents for crash recovery (J12, D-144): opt-in, global only. */
  documents: { keepDrafts: boolean };
}

export type WidgetId =
  "decisions" | "jira" | "github" | "git" | "agents" | "claude" | "activity" | "changelog";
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
  /** `document.saved`, `jira.transition`, `session.appeared`, `session.changed`, `session.disappeared`, … */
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

/** One file's uncommitted change (`git_diff`, F14-12): working tree against HEAD; an untracked file as added. */
export type FileDiff =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | { kind: "diff"; text: string; untracked: boolean; truncated: boolean };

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
}

/** An unread GitHub notification. */
export interface GithubNotification {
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
      /** Review requests first, then mentions, then the rest. */
      notifications: GithubNotification[];
      /** GitHub may have more unread notifications than were fetched. */
      moreNotifications: boolean;
    }
  /** The project has no remote on github.com: nothing is shown. */
  | { kind: "noRepository" }
  | { kind: "ghMissing" }
  | { kind: "notLoggedIn" };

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
}

/** What a reply or a (un)resolve came to (`github_reply`, `github_resolve`, T-SAFE-04). */
export type GithubWrite =
  | { kind: "done" }
  /** `gh` ended without a clear answer, but the thread shows it done: not to be sent again. */
  | { kind: "foundAfterFailure"; message: string }
  /** No clear answer and the thread does not show it: check on GitHub before trying again. */
  | { kind: "unknown"; message: string }
  /** Refused or not sent. */
  | { kind: "failed"; message: string };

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

/** What the Changelog widget shows (`changelog_read`, T-M12-03). */
export interface ChangelogView {
  /** `<aiws>/changelog/changelog.md` with its root (authored text, T-M5-06); null: there is none. */
  changelog: FileRef | null;
  /** The AI workspace folder: its path in the project, else its absolute path (named in the hint). */
  aiws: string;
  /** Commits since the most recent tag reachable from HEAD (all, at most 200, without a tag). */
  git: GitLog | null;
  gitError: string | null;
}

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
}

export type AgentsList = { kind: "sessions"; sessions: AgentSession[] } | { kind: "cliMissing" };

/** One issue of the Jira list (REQ-JIRA-02). */
export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  /** "new" | "indeterminate" | "done" (the colour), or "". */
  category: string;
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

export type JiraSearch =
  | { kind: "issues"; issues: JiraIssue[]; truncated: boolean }
  | { kind: "notConfigured"; missing: string[] }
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
  /** The newest comments, oldest first (T-CHG-14). */
  comments: JiraComment[];
  /** The issue has more comments than are shown. */
  moreComments: boolean;
}

/** A comment on a Jira issue (T-CHG-14). */
export interface JiraComment {
  author: string;
  /** ISO 8601. */
  created: string;
  /** Escaped, restricted Markdown from the comment's ADF. */
  body: string;
}

export type JiraIssueResult =
  | { kind: "issue"; issue: JiraIssueDetail }
  | { kind: "notConfigured"; missing: string[] }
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
  | { kind: "notConfigured"; missing: string[] }
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

/** What posting a comment came to (`jira_comment`, T-SAFE-04). */
export type JiraCommentResult =
  | { kind: "posted" }
  /** The POST failed after it left, but the comment is on the issue now: not to be sent again. */
  | { kind: "foundAfterFailure"; message: string }
  /** The POST failed after it left and the comment was not found: check the issue before posting again. */
  | { kind: "unknown"; message: string }
  | { kind: "notConfigured"; missing: string[] }
  /** The site only this project's file names, waiting for the user's confirmation (J4): nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  /** Refused or not sent: nothing was posted. */
  | { kind: "failed"; error: JiraError; message: string };

export type JiraTest =
  | { kind: "ok"; displayName: string }
  | { kind: "notConfigured"; missing: string[] }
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

/** The keys `.kodare/config.json` may hold (D-137); mirrors `settings::SHAREABLE`. */
export const SHAREABLE_SETTINGS = [
  "jira.url",
  "jira.projects",
  "workspace.widgets",
  "aiWorkspace.directory",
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
  gitignore: GitignoreStatus;
}

/** Global keys the Settings view may write (the backend refuses others, D-077); `null` removes a key. */
export type WritableSetting =
  | "terminal.fontSize"
  | "terminal.scrollback"
  | "terminal.prompt"
  | "explorer.exclude"
  | "explorer.showExcluded"
  | "aiWorkspace.defaultDirectory"
  | "claude.autoStart"
  | "claude.resumeFromWorklog"
  | "claude.pollSeconds"
  | "claude.pollUnfocusedSeconds"
  | "workspace.widgets"
  | "workspace.agents.max"
  | "workspace.agents.showCompleted"
  | "jira.url"
  | "jira.email"
  | "jira.statusCategories"
  | "jira.projects"
  | "jira.refreshMinutes"
  | "keyboard.shortcuts"
  | "documents.keepDrafts";
export interface SettingPatch {
  key: WritableSetting;
  value: unknown;
}

/** Keys of a project's `.kodare/settings.json` the Settings view may write (D-103). */
/** Keys a project's file may set (D-103, D-109): the widgets' choices. */
export type ProjectWritableSetting =
  | "aiWorkspace.directory"
  | "workspace.github.notifications"
  | "workspace.github.showOwner"
  | "search.includeIgnored"
  | "workspace.widgets"
  | "workspace.agents.max"
  | "workspace.agents.showCompleted"
  | "jira.url"
  | "jira.email"
  | "jira.statusCategories"
  | "jira.projects"
  | "jira.refreshMinutes";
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
}

/** One terminal's status from `pty_status` (the frontend's single poller). */
export interface SessionStatus {
  sessionId: string;
  foreground: Foreground;
  /** Directory relative to the project root; null when unknown or outside the root. */
  cwd: string | null;
  /** Claude Code's hook state, in a Claude terminal Kodare started it in with hooks; null otherwise. */
  claude: ClaudeStatus | null;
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
  | "BackupFailed";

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

export type FileContent =
  | {
      kind: "text";
      text: string;
      editable: boolean;
      baseline: Baseline;
      /** Set for a decision protocol file in the AI workspace's `decisions/` (its decision ID): read-only, opened
       * in its decision view (T-M6-08, F-M6-03). */
      decision?: string;
    }
  | { kind: "image"; mime: string; size: number }
  | { kind: "tooLarge"; size: number }
  | { kind: "binary"; size: number };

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
  | "decision_edited";
export type DecisionWarningCode =
  "unknown_supersedes" | "unknown_related" | "unknown_superseded_by";
export type DecisionFileKind = "decision" | "answer" | "closed" | "proposed";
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
  | "duplicate_id";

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
  /** Auto mode: the level does not allow committing this proposal. */
  | { kind: "notEligible"; message: string }
  /** The answer breaks the protocol's rules: every problem. */
  | { kind: "invalid"; problems: DecisionProblem[] }
  | { kind: "io"; message: string };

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
  | { kind: "openDecision"; projectId: string; decisionId: string };

/** A new pending decision for the desktop notification (`decision_desktop_notify`, D-187). */
export interface DesktopNote {
  projectId: string;
  decisionId: string;
  title: string | null;
  blocking: boolean;
  /** The project's name when it is not the active one. */
  project: string | null;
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
