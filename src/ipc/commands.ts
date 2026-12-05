// Typed wrappers for the backend commands. The only module that calls `invoke` (architecture.md "Boundaries").
import { Channel, invoke } from "@tauri-apps/api/core";
import { toIpcError } from "./errors";
import type {
  EditorConfig,
  DocumentsTerminalStatus,
  Look,
  CloseReason,
  DiffScope,
  FileDiff,
  FileBlame,
  GitLog,
  WorktreeList,
  GithubInbox,
  GithubRepos,
  InitStatus,
  LayoutShareStatus,
  RebuildPrompt,
  PullRequestResult,
  GithubMarkRead,
  GithubRepoRead,
  GithubWrite,
  GithubWriteOn,
  ActivityView,
  StatuslineStatus,
  InitPromptStatus,
  RenderedPrompt,
  UsageSnapshot,
  ChangelogView,
  CommitDetail,
  CommitDiff,
  AppSession,
  AppStateLoaded,
  RecentProject,
  DirListing,
  ExitInfo,
  FileContent,
  DropMessage,
  WatchBatch,
  DecisionDetail,
  DecisionsSummary,
  DecisionsUpdate,
  TaskDetail,
  TaskEntry,
  TaskFields,
  TaskPosition,
  TaskStatus,
  TasksSummary,
  TasksUpdate,
  RootKind,
  FileList,
  ImportResult,
  SearchDone,
  SearchHit,
  Baseline,
  FileStat,
  WriteOutcome,
  OpenResult,
  ProjectState,
  SessionStatus,
  SettingsLoaded,
  SettingsFileKind,
  SettingsFiles,
  ShareableSetting,
  SettingPatch,
  ProjectSettingPatch,
  GitStatus,
  ClaudeInfo,
  AgentsList,
  TokenStatus,
  ProjectTrust,
  GateStatus,
  AiToolStatus,
  JiraSearch,
  JiraTest,
  JiraIssueResult,
  JiraTransitions,
  JiraCommentResult,
  JiraCommentsResult,
  ClaudeTest,
  SpawnResult,
  TerminalFollow,
  TerminalRole,
  WorklogInfo,
  AiwsStatus,
  BlockPlacement,
  BlockPlan,
  AiwsInitReport,
  BackupInfo,
  Draft,
  RunStatus,
  DecisionAnswerForm,
  DecisionAnswerExpected,
  DecisionAnswerOutcome,
  DecisionAutoLevel,
  DecisionPausedProposal,
  DecisionAutoSettings,
  InboxProject,
  DesktopNote,
  ClaudeWaitingNote,
  InboxDraft,
  InboxMainEvent,
  InboxSnapshot,
  TasksWindowSnapshot,
  DocumentsWindowEvent,
  DocumentsMainEvent,
  WindowTab,
  UpdateCheck,
} from "./types";

/** Receivers for one terminal session's channel: output in order, then the exit once. */
export interface PtyHandlers {
  onData(bytes: Uint8Array): void;
  onExit(info: ExitInfo): void;
}

export { toIpcError };

/** The backend surface used by the frontend; injected so state logic can be tested without Tauri. */
export interface Ipc {
  projectOpen(path: string): Promise<OpenResult>;
  projectSave(id: string, state: ProjectState): Promise<void>;
  projectClose(id: string): Promise<void>;
  appStateLoad(): Promise<AppStateLoaded>;
  appStateSave(session: AppSession): Promise<void>;
  /** TASK-000087: whether the setup guide is offered by itself now (a first start). */
  guideStatus(): Promise<boolean>;
  /** The setup guide was finished or skipped. */
  guideDone(): Promise<void>;
  /** The recent folders the backend last saved, each with whether it still exists (T-INV-57, UX-03). */
  recentProjects(): Promise<RecentProject[]>;
  settingsLoad(id?: string): Promise<SettingsLoaded>;
  /**
   * Registers the handler the backend calls when the window is asked to close. The window stays open until
   * `windowCloseReady` (or the backend's timeout), so pending state can be written first (AC-M1-20). `sessionEnd`:
   * logout, shutdown or a signal (S-B5) — nothing can be asked; the backend closes after a short deadline.
   */
  windowCloseListen(onClose: (reason: CloseReason) => void): Promise<void>;
  windowCloseReady(): Promise<void>;
  /**
   * `true`: the user is being asked before the close (unsaved documents, running jobs): the backend's timeout waits.
   * `false`: the user answered and the close goes on: the timeout applies again to the flush.
   */
  windowCloseHold(hold: boolean): Promise<boolean>;
  /** The user cancelled the close: the window stays open. */
  windowCloseCancel(): Promise<void>;
  /** The page is alive (about once a second): a held close is forced only after these stop for 10 s (J2). */
  windowHeartbeat(): Promise<void>;
  /**
   * Registers the handler for directories to open from `kodare [dir]`: the first start's arguments and those of
   * later `kodare` invocations handed over to this instance (AC-M1-21, AC-M1-22). Queued ones arrive at once.
   */
  cliListen(onOpen: (dir: string) => void): Promise<void>;
  /**
   * Starts the project's `role` terminal (replacing a running one) in `cwd` (relative to the root) or the root.
   * Refused behind the terminal gate (T-INV-11). `install`: the user chose Claude Code in "Choose AI tool": the
   * upper terminal may run its installer when it is missing (never otherwise, D-023 amended).
   */
  ptySpawn(
    id: string,
    role: TerminalRole,
    cwd: string | null,
    cols: number,
    rows: number,
    handlers: PtyHandlers,
    install?: boolean,
    /** Claude Code's first prompt instead of the resume line: the initialization line the user chose to start it
     * with (TASK-000073, REQ-INIT-05); also with auto-start off. */
    prompt?: string,
  ): Promise<SpawnResult>;
  /** Whether project `id`'s terminals may start (T-INV-11, SEC-07). */
  terminalGateStatus(id: string): Promise<GateStatus>;
  /** "Start terminals": the user's click starts project `id`'s terminals for this session, without trusting it. */
  terminalGateStart(id: string): Promise<GateStatus>;
  /** Whether the upper terminal can start its AI tool or shows "Choose AI tool" (T-INV-11); installs nothing. */
  aiToolStatus(): Promise<AiToolStatus>;
  ptyWrite(sessionId: string, data: string): Promise<void>;
  /**
   * Kodare's own input into Claude Code (a line, its Enter): the backend writes it only while Claude Code is the
   * terminal's foreground program, checked in the same call (S-A2); rejects otherwise and nothing is written.
   */
  ptyWriteClaude(sessionId: string, data: string): Promise<void>;
  /** Input that is not text (xterm binary mouse reports). */
  ptyWriteBinary(sessionId: string, data: Uint8Array): Promise<void>;
  ptyResize(sessionId: string, cols: number, rows: number): Promise<void>;
  ptyKill(sessionId: string): Promise<void>;
  /** Whether a foreground job other than the shell runs. */
  ptyBusy(sessionId: string): Promise<boolean>;
  /** The shell's directory relative to the project root, or null when unknown or outside it. */
  ptyCwd(id: string, sessionId: string): Promise<string | null>;
  /** Foreground program and directory of many terminals in one call (the single status poller). */
  ptyStatus(sessionIds: string[]): Promise<SessionStatus[]>;
  /** xterm has written `bytes` more of the session's output (flow control). */
  ptyAck(sessionId: string, bytes: number): Promise<void>;
  /** Text of the clipboard or the primary selection (null when it holds no text). */
  clipboardRead(which: ClipboardKind): Promise<string | null>;
  clipboardWrite(which: ClipboardKind, text: string): Promise<void>;
  /** Stores the terminal font size in the global settings (REQ-TERM-14). */
  settingsSetFontSize(size: number): Promise<void>;
  /**
   * Writes Kodare-owned global keys, keeping everything else in the file (AC-M9-03). Refused with `Changed` when the
   * file is no longer the one read (`baseline`: `SettingsLoaded.globalVersion`), with `Invalid` for a value the
   * settings would not accept.
   */
  settingsWriteGlobal(patch: SettingPatch[], baseline: string | null): Promise<string>;
  /** T-THEME-c, T-INV-73: this page listens for the look — the effective light/dark theme (the setting or the desktop),
   * the zoom and the fonts — on every change; resolves to the look now. Every window. */
  appearanceListen(onChange: (look: Look) => void): Promise<Look>;
  /** Writes keys of project `id`'s settings (D-103): each into the file its value comes from, a shareable key set
   * nowhere into `.kodare/config.json` (Q2, D-147); resolves to the two files' new version. */
  settingsWriteProject(
    id: string,
    patch: ProjectSettingPatch[],
    baseline: string | null,
  ): Promise<string>;
  /** Moves shareable keys from project `id`'s `.kodare/settings.json` into its `.kodare/config.json` (Q2, D-147). */
  settingsShareProject(
    id: string,
    keys: ShareableSetting[],
    baseline: string | null,
  ): Promise<string>;
  /** Adds the `config.json` exception to `.kodare/.gitignore` after the user saw `current` (Q2, D-147). */
  projectGitignoreShare(id: string, current: string | null): Promise<void>;
  /** Shares exactly `shared` of `.kodare/` in Git, the Kodare layout (TASK-000078): rewrites `.kodare/.gitignore`
   * after the user saw `current`; `Changed` when it changed since. */
  projectLayoutShare(
    id: string,
    shared: string[],
    current: string | null,
  ): Promise<LayoutShareStatus>;
  /** Where the settings files are: the global one and, with `id`, that project's two (SET-05). */
  settingsFiles(id?: string): Promise<SettingsFiles>;
  /** Shows one of the settings files in the system file manager (SET-05); refused while it does not exist. */
  settingsReveal(which: SettingsFileKind, id?: string): Promise<void>;
  /** The project's Git status (read-only, REQ-GIT-03); `Unavailable` when Git failed. */
  gitStatus(id: string): Promise<GitStatus>;
  /** A project file's diff against HEAD (F14-12); `scope` picks the staged or unstaged part (T-INV-34). */
  gitDiff(id: string, path: string, scope?: DiffScope): Promise<FileDiff>;
  /** Who last changed each line of a project file (inline blame, D-097). */
  gitBlame(id: string, path: string): Promise<FileBlame>;
  /** One commit's full hash, message and changed files (T-INV-44); `hash` is 4 to 64 hex digits. */
  gitCommit(id: string, hash: string): Promise<CommitDetail>;
  /** One file's change in commit `hash` against its first parent (T-INV-36): `path` / `from` are the commit file's
   * `repoPath` / `repoFrom` (wire paths relative to the repository's top level). */
  gitCommitDiff(id: string, hash: string, path: string, from: string | null): Promise<CommitDiff>;
  /** The commits that changed a project file or folder (`path`, "" for the project folder), newest first, at most
   * 500; a file's past its renames (T-INV-36). */
  gitHistory(id: string, path: string): Promise<GitLog>;
  /** The project repository's worktrees (T-UX-02, D-195). */
  gitWorktrees(id: string): Promise<WorktreeList>;
  /** Shows an entry of a worktree outside the project in the file manager (`worktree` is its path as
   * `gitWorktrees` names it). */
  gitWorktreeReveal(id: string, worktree: string, path: string): Promise<void>;
  /** Project `id`'s review requests, mentions, own open pull requests and unread notifications, its github.com
   * repositories only, through `gh` (T-CHG-13, D-098, H9, D-145). */
  githubInbox(id: string): Promise<GithubInbox>;
  /** The github.com repositories of the Git repositories under project `id`, for its settings' checkboxes
   * (TASK-000031): remotes read, nothing sent to GitHub. */
  githubRepositories(id: string): Promise<GithubRepos>;
  /** One pull request for its document; `id` is the project it opens in (its remotes decide file links). */
  githubPr(id: string, repo: string, number: number): Promise<PullRequestResult>;
  /** Posts a reply in a review thread, on GitHub as the user: one `gh` run, never repeated (T-SAFE-04). `on`: the
   * document's project and pull request, where a reply that reached GitHub is recorded in the Activity (T-INV-54). */
  githubReply(thread: string, body: string, on?: GithubWriteOn): Promise<GithubWrite>;
  /** A conversation comment on the pull request whose node id is `subject` (T-INV-40): one request. */
  githubComment(subject: string, body: string, on?: GithubWriteOn): Promise<GithubWrite>;
  /** Resolves or unresolves a review thread on GitHub: one `gh` run, never repeated (T-SAFE-04); `on` as for a reply. */
  githubResolve(thread: string, resolved: boolean, on?: GithubWriteOn): Promise<GithubWrite>;
  /** Marks notification threads as read on GitHub (T-INV-39): one request each, on the user's click, never resent. */
  githubMarkRead(threads: string[]): Promise<GithubMarkRead>;
  /** "Mark all as read" for project `id`'s repositories, each up to its `lastReadAt` (T-INV-39); only the project's
   * own repositories. */
  githubMarkAllRead(id: string, repos: GithubRepoRead[]): Promise<GithubMarkRead>;
  /** The project's Activity: stored events, the last 100 commits, the worklog's place (T-M12-02). */
  activityRead(id: string): Promise<ActivityView>;
  /** The project's Changelog: the unreleased commits (`release` null) or those of a release tag, the tags to pick
   * from and the GitHub repository (T-M12-03, T-INV-44). Fails when Git fails. */
  changelogRead(id: string, release: string | null): Promise<ChangelogView>;
  /** Where `claude` is and its version (T-M10-01). */
  claudeInfo(): Promise<ClaudeInfo>;
  /** Runs `claude agents --json` once and says whether it works. */
  claudeTest(): Promise<ClaudeTest>;
  /** `claude agents --json` (`all`: with completed background jobs), matched to the open projects (T-M10-02). */
  agentsList(all: boolean): Promise<AgentsList>;
  /** Stores the Jira token in the credential store (write-only, T-M11-01); answers where the token now comes from.
   * The token of project `projectId`'s Jira site (D-111; the global file's site without one); `host` is the site the
   * user saw: refused when the site is another one now (TOCTOU, J4), and before a project's site is confirmed. */
  jiraTokenSet(token: string, host: string, projectId?: string): Promise<TokenStatus>;
  jiraTokenDelete(projectId?: string): Promise<TokenStatus>;
  jiraTokenStatus(projectId?: string): Promise<TokenStatus>;
  /** Confirms the Jira site `host` that project `projectId`'s own file names (J4, T-SAFE-06): refused when the site
   * is another one now. Answers the token status after it. */
  jiraSiteConfirm(projectId: string, host: string): Promise<TokenStatus>;
  /** Whether the user trusts project `id` at its current root (D-135, T-TRUST-01). */
  projectTrustStatus(id: string): Promise<ProjectTrust>;
  /** Trusts (or stops trusting) project `id`: only on the user's click (the notice, Settings › Project). */
  projectTrustSet(id: string, trusted: boolean): Promise<ProjectTrust>;
  /** Claude Code's statusline and Kodare's usage hook (T-M13-02). */
  statuslineStatus(): Promise<StatuslineStatus>;
  /** The latest usage snapshot; null without one (T-M13-03). */
  usageRead(): Promise<UsageSnapshot | null>;
  /** Installs / removes the hook if `~/.claude/settings.json` is still at `version` (the preview's). */
  statuslineInstall(version: string | null): Promise<StatuslineStatus>;
  statuslineUninstall(version: string | null): Promise<StatuslineStatus>;
  /** The workspace-initialization prompt's source: bundled or the user's copy (TASK-000072). */
  initPromptStatus(): Promise<InitPromptStatus>;
  /** "Customize": creates the user's copy from the bundled prompt when it is missing (never replaces one). */
  initPromptCustomize(): Promise<InitPromptStatus>;
  /** "Reset to bundled": moves the user's copy aside; where it was kept (null: there was none). */
  initPromptReset(): Promise<string | null>;
  /** Shows the user's copy in the system file manager; refused while there is none. */
  initPromptReveal(): Promise<void>;
  /** Renders the prompt for project `id` into its `.kodare/prompts/workspace-init.md` (AC-M8-12). */
  initPromptRender(id: string): Promise<RenderedPrompt>;
  /** Renders the rebuild prompt (TASK-000083) into `.kodare/prompts/`; refused in the Kodare layout. */
  rebuildPromptRender(id: string): Promise<RebuildPrompt>;
  /** The project's initialization status (TASK-000073, REQ-INIT-06). */
  initStatus(id: string): Promise<InitStatus>;
  /** The initialization line reached Claude Code (`sent`) or started it (`started`): `running`, and the Activity. */
  initDelivered(id: string, how: "sent" | "started" | "copied"): Promise<InitStatus>;
  /** The user's issues (T-M11-02); a failure is an answer (`failed`), each kind its own state. */
  /** The user's issues, with project `projectId`'s filters when given (D-109). */
  jiraSearch(projectId?: string): Promise<JiraSearch>;
  /** "Test connection": the account's display name, or why not. */
  jiraTest(projectId?: string): Promise<JiraTest>;
  /** One issue for its document (T-M11-04). */
  jiraIssue(key: string, projectId?: string | null): Promise<JiraIssueResult>;
  /** A page of the issue's comments counted from the newest, `startAt` in ("Load older comments", T-INV-41); a read. */
  jiraComments(
    key: string,
    startAt: number,
    projectId?: string | null,
  ): Promise<JiraCommentsResult>;
  /** The transitions the issue's workflow offers now (T-M11-05). */
  jiraTransitions(key: string, projectId?: string | null): Promise<JiraTransitions>;
  /** Moves the issue through transition `id`; `project` (the active project) records it in its Activity with the
   * target status `to` as its label (T-M12-01). */
  jiraTransition(
    key: string,
    id: string,
    project: string | null,
    to: string | null,
  ): Promise<JiraTransitions>;
  /** Posts a plain-text comment on the issue (T-CHG-14), on Jira as the user: one POST, never retried (T-SAFE-04). */
  jiraComment(key: string, body: string, projectId?: string | null): Promise<JiraCommentResult>;
  /** A comment as the issue will show it (escaped Markdown, as posted comments are rendered); no request. */
  jiraCommentPreview(body: string): Promise<string>;
  /*
   * The fs commands take an optional last `root` (D-114, T-M5-02): the root `path` is relative to — absent, the
   * project's; `aiWorkspace`, the AI workspace outside the project, usable only when `aiwsStatus` says it is `ok`
   * (`notWritable`: reading only); otherwise they fail with `Unavailable` (or `NotWritable`).
   */
  /** One directory of the project (`""` = the root); excluded entries only with `showExcluded` (AC-M3-06). */
  fsListDir(id: string, path: string, showExcluded: boolean, root?: RootKind): Promise<DirListing>;
  /** A file for Documents: text with its baseline, or why it is not shown as text (AC-M3-07). */
  /** `asText`: an SVG is read as text (its View / Edit modes, D-044); other files ignore it. */
  fsReadFile(id: string, path: string, asText?: boolean, root?: RootKind): Promise<FileContent>;
  /** The bytes of an image file, for a `blob:` URL (REQ-DOC-10). */
  fsReadImage(id: string, path: string, root?: RootKind): Promise<ArrayBuffer>;
  fsStat(id: string, path: string, root?: RootKind): Promise<FileStat>;
  /**
   * Saves `content` to `path`. With `expected` (the baseline it was read or last saved with) and without `force`, a
   * file changed on disk is not overwritten: the outcome is a conflict (AC-M3-08, ADR-0004).
   */
  fsWriteFile(
    id: string,
    path: string,
    content: string,
    expected: Baseline | null,
    force: boolean,
    root?: RootKind,
    /** The one save the user confirmed after the backup failed (J15, D-144): no backup is made. */
    noBackup?: boolean,
  ): Promise<WriteOutcome>;
  /** These return the new entry's path. */
  fsCreateFile(id: string, dir: string, name: string, root?: RootKind): Promise<string>;
  fsCreateDir(id: string, dir: string, name: string, root?: RootKind): Promise<string>;
  /**
   * Creates the project's `<aiws>/worklog/README.md` and `worklog.md` where missing (REQ-WLOG-02), only in an AI
   * workspace that exists: null, with nothing created, when it does not (D-118, AC-M5-04).
   */
  worklogEnsure(id: string): Promise<WorklogInfo | null>;
  /**
   * The resume line "Resume anyway" types into the project's Claude Code that started in `cwd` (as `ptySpawn` reported
   * it), named from the AI workspace that is effective now, not when the terminal started (TASK-000106). Rejects with
   * the reason when there is none.
   */
  worklogResumeLine(id: string, cwd: string | null): Promise<string>;
  /**
   * The project's effective AI workspace: value, source, path and state, and the location used before the setting
   * changed (D-119); creates nothing (REQ-AIW-04).
   */
  aiwsStatus(id: string): Promise<AiwsStatus>;
  /**
   * What installing managed block `name` (version, body) into `text` would do (ADR-0008, TASK-000069): its state, the
   * new text, or why nothing would be written. Pure: no file is read or written.
   */
  managedBlockPlan(
    text: string,
    name: string,
    version: number,
    body: string,
    placement: BlockPlacement,
    confirmed: boolean,
  ): Promise<BlockPlan>;
  /** Confirms the AI workspace at `path` (as `aiwsStatus` returned it) for this project (D-112). */
  aiwsConfirm(id: string, path: string): Promise<AiwsStatus>;
  /**
   * "Take ownership" (T-M5-03): the owner record of the AI workspace at `path` (as `aiwsStatus` returned it) names
   * this project from now on; only `<aiws>/.kodare/owner.json` is rewritten.
   */
  aiwsTakeOwnership(id: string, path: string): Promise<AiwsStatus>;
  /**
   * "Create" (T-M5-04): creates the missing AI workspace at `path` (as `aiwsStatus` returned it) and its owner
   * marker — the only way it is created. Refused unless its state is `missing`.
   */
  aiwsCreate(id: string, path: string): Promise<AiwsStatus>;
  /** Stops showing the previous location `path` (`aiwsStatus().previous`, D-119); the folder is not touched. */
  aiwsDismissPrevious(id: string, path: string): Promise<AiwsStatus>;
  /**
   * "Initialize structure" (T-M5-05): creates the standard folders and Kodare's templates where missing in the AI
   * workspace at `path` (as `aiwsStatus` returned it; it must be `ok` — a missing one is created by `aiwsCreate`
   * first), never overwriting anything, and writes its owner marker. Reports what was created and what was left
   * alone.
   */
  aiwsInitStructure(id: string, path: string): Promise<AiwsInitReport>;
  /** The backups of a file, newest first (REQ-DOC-25). */
  fsBackups(id: string, path: string, root?: RootKind): Promise<BackupInfo[]>;
  /** What the project's `.editorconfig` files say about document `path` (T-INV-77); `path` need not exist yet. */
  fsEditorConfig(id: string, path: string, root?: RootKind): Promise<EditorConfig>;
  /** One backup of a file, as text. */
  fsBackupRead(id: string, path: string, name: string, root?: RootKind): Promise<string>;
  /** Drafts of unsaved documents (J12, D-144): written while `documents.keepDrafts` is on. */
  draftsWrite(id: string, draft: Draft): Promise<void>;
  /** The project's drafts, oldest first. */
  draftsList(id: string): Promise<Draft[]>;
  draftsDelete(id: string, key: string): Promise<void>;
  /** Deletes every draft of every project (the setting was turned off). */
  draftsClear(): Promise<void>;
  /**
   * How the previous run ended and whether this page replaces one that stopped (T-INV-16): each told once per run;
   * and whether drafts were offered before.
   */
  runStatus(): Promise<RunStatus>;
  /** The session ends with `count` unsaved documents that are not kept as drafts: the next start says so. */
  runUnsavedLost(count: number): Promise<void>;
  /** Drafts were offered in a notice (DEC-000015: once). */
  runDraftsOffered(): Promise<void>;
  /** The project's token in the rendered HTML view's addresses (`kodare-page://localhost/<token>/…`, T-M4-12). */
  pageToken(id: string): Promise<string>;
  /** Opens a project's HTML or PDF file in the system's default application ("Open in browser"). */
  pageOpenExternal(id: string, path: string): Promise<void>;
  fsRename(id: string, path: string, newName: string, root?: RootKind): Promise<string>;
  /** `toDir` is under `toRoot` (absent = the project); a move or copy between the project and the AI workspace
   * outside it is refused with `Invalid` (D-116). */
  fsMove(
    id: string,
    path: string,
    toDir: string,
    root?: RootKind,
    toRoot?: RootKind,
  ): Promise<string>;
  fsCopy(
    id: string,
    path: string,
    toDir: string,
    root?: RootKind,
    toRoot?: RootKind,
  ): Promise<string>;
  fsDuplicate(id: string, path: string, root?: RootKind): Promise<string>;
  /** Moves to the desktop trash; never deletes (AC-M3-05). */
  fsTrash(id: string, path: string, root?: RootKind): Promise<void>;
  /** Every file under the project root (Ctrl+P), breadth-first, following the Explorer filter (AC-M3-32); not the
   * AI workspace outside it (D-115). */
  fsListFiles(id: string, showExcluded: boolean): Promise<FileList>;
  /**
   * Starts a content search (cancelling the project's previous one); returns its id. Hits stream to `handlers`
   * (AC-M3-31). A query that matches an empty string (`*`) is refused with `Invalid`. `scope`: the wire path of the
   * project folder searched ("" or absent = the whole project, TASK-000102); a path that is not a real folder inside
   * the project is refused (`NotFound`, `NotADirectory`, `OutsideRoot`, `Invalid` for a link).
   */
  searchStart(
    id: string,
    query: string,
    showExcluded: boolean,
    handlers: SearchHandlers,
    scope?: string,
  ): Promise<string>;
  searchCancel(searchId: string): Promise<void>;
  /** Receives batches of changed paths of watched directories (T-M4-02, ADR-0005). */
  watchListen(onBatch: (batch: WatchBatch) => void): Promise<void>;
  /** Replaces a project's watch set: expanded directories and open documents (relative wire paths). Resolves to how
   * many folders could not be watched (a system limit). `root: "aiWorkspace"`: the separate set of the AI workspace
   * outside the project (T-M5-02); its changes arrive with that `root`. */
  watchSet(id: string, dirs: string[], files: string[], root?: RootKind): Promise<number>;
  /** Receives every open project's new decisions summary whenever anything derived changed (T-M6-06). */
  decisionsListen(onUpdate: (update: DecisionsUpdate) => void): Promise<void>;
  /** A project's decisions summary: counts and entries (initial load, or re-sync). */
  /** `fresh`: derive from the folder now (the user's Refresh) instead of returning the latest derivation. */
  decisionsList(id: string, fresh?: boolean): Promise<DecisionsSummary>;
  /** One decision in full; `NotFound` when there is none, `Unavailable` when the folder cannot be read. */
  decisionShow(id: string, decisionId: string): Promise<DecisionDetail>;
  /** The project's archived decisions (T-INV-50): History's "Archived", read from `decisions/archive/` now. */
  decisionsArchived(id: string): Promise<DecisionsSummary>;
  /** Receives every open project's new tasks summary whenever anything derived changed (T-TASK-c). */
  tasksListen(onUpdate: (update: TasksUpdate) => void): Promise<void>;
  /** A project's tasks summary; `fresh`: derive from the folder now (the user's Refresh). */
  tasksList(id: string, fresh?: boolean): Promise<TasksSummary>;
  /** One task in full; `NotFound` when there is no such valid task. */
  taskShow(id: string, taskId: string): Promise<TaskDetail>;
  /** The user's edit of a task's fields, checked against `expectedSha256` (the `sha256` the edit started from):
   * `Changed` when the file changed since (nothing written). Logged as `user`. */
  taskUpdate(
    id: string,
    taskId: string,
    expectedSha256: string,
    fields: TaskFields,
  ): Promise<TaskDetail>;
  /** The user moves a task to `status` (`reason` needed for `blocked`); logged as `user`. */
  taskSetStatus(
    id: string,
    taskId: string,
    status: TaskStatus,
    reason?: string,
  ): Promise<TaskDetail>;
  /** The user moves an open task in the backlog's order; only `backlog.yaml` is written. */
  taskReorder(id: string, taskId: string, position: TaskPosition): Promise<TasksSummary>;
  /** The user's comment: one log line by `user`. */
  taskComment(id: string, taskId: string, text: string): Promise<TaskDetail>;
  /** Quick-add: a new todo task assigned to Claude, at the bottom of the backlog (`top`: at the top). */
  taskCreate(id: string, title: string, top?: boolean): Promise<TaskDetail>;
  /** TASK-000050: the user moves a done task into `tasks/archive/<year>/` (unchanged; refused unless done). */
  taskArchive(id: string, taskId: string): Promise<TasksSummary>;
  /** TASK-000050: the user deletes a task after confirming it; its ID is never used again. `expectedSha256`: the
   * version confirmed (`Changed` when the file changed since; nothing deleted). */
  taskDelete(id: string, taskId: string, expectedSha256?: string): Promise<TasksSummary>;
  /** TASK-000050: the archived tasks, read now from `tasks/archive/`, newest change first (read-only). */
  tasksArchived(id: string): Promise<TaskEntry[]>;
  /** Receives native drag positions and drops (AC-M3-30). */
  dropListen(onMessage: (m: DropMessage) => void): Promise<void>;
  /** Copies the files of a drop into `toDir` (relative); the backend knows the sources. */
  fsImportDrop(id: string, token: string, toDir: string, root?: RootKind): Promise<ImportResult>;
  /** Forgets a drop that missed the tree. */
  dropDiscard(token: string): Promise<void>;
  /** Shows the entry in the system file manager (D-Bus FileManager1, else its folder) (AC-M3-37). */
  revealInFileManager(id: string, path: string, root?: RootKind): Promise<void>;
  /** Types `cd` to folder `path` into the idle lower terminal (AC-M3-37); `Unavailable` when it is busy. */
  terminalCd(id: string, path: string): Promise<void>;
  /** Opens an http(s) / mailto link with the desktop's handler, after a click in a preview (REQ-SEC-06). */
  openUrl(url: string): Promise<void>;
  /** An unhandled window error into Kodare's local log, redacted there (REQ-DIAG-01). */
  diagnosticsLog(message: string): Promise<void>;
  /** The redacted "Copy diagnostics" text: `version` (the window's build line), the system, the newest log entries. */
  diagnosticsReport(version: string): Promise<string>;
  /**
   * Asks kodare.app for the latest version (T-INV-27): `manual` (About's "Check for updates") always asks; otherwise
   * the backend asks only while `updates.check` is on and at most once a day, else answers null.
   */
  updateCheck(manual: boolean): Promise<UpdateCheck | null>;
  /**
   * Saves the user's answer to decision `decisionId` (T-M6-04) — a first answer, or a correction of the active one
   * (D-163) — as a new answer version, only after the user confirmed it (AC-M7-10). `expected` is what the form was
   * opened with; anything else on disk refuses with nothing written. Never retried automatically.
   */
  decisionAnswer(
    id: string,
    decisionId: string,
    form: DecisionAnswerForm,
    expected: DecisionAnswerExpected,
  ): Promise<DecisionAnswerOutcome>;
  /**
   * Auto mode (D-165): commits Claude's proposal (its file's SHA-256 as shown) as the answer once the countdown ran
   * out without the user stepping in. The backend checks the level, the decision and the proposal again.
   */
  decisionCommitProposal(
    id: string,
    decisionId: string,
    proposalSha256: string,
  ): Promise<DecisionAnswerOutcome>;
  /** The project's auto mode (level and countdown) from Kodare's own config (D-166). */
  decisionAutoStatus(id: string): Promise<DecisionAutoSettings>;
  /** Sets the project's auto mode (Settings › Project, the user's choice); answers it as stored. */
  decisionAutoSet(
    id: string,
    level: DecisionAutoLevel,
    countdownSeconds: number,
  ): Promise<DecisionAutoSettings>;
  /** Pauses Claude's proposal (its file's SHA-256) for good: the user stepped in (§7.3, F-M6-02). The backend then
   * refuses to commit it. */
  decisionProposalPause(id: string, decisionId: string, proposalSha256: string): Promise<void>;
  /** The project's paused proposals (the countdown never starts for them). */
  decisionProposalsPaused(id: string): Promise<DecisionPausedProposal[]>;
  /** Main window: opens (or focuses) the Decision Inbox window on project `projectId`, else the active one (T-M7-06);
   * with `decisionId`, that decision selected (an unsent answer in the close question, T-M7-07). */
  inboxOpen(projectId: string | null, decisionId?: string | null): Promise<void>;
  /** Main window: the Inbox window's unsent answers (at once and on change) and its file links (T-M7-07). */
  inboxMainListen(onEvent: (event: InboxMainEvent) => void): Promise<void>;
  /** Main window: its open projects in tab order and the active one, for the Inbox window to follow. */
  inboxSync(projects: InboxProject[], active: string | null): Promise<void>;
  /** Inbox window: receives the projects, open requests and its options (the current ones at once). */
  inboxListen(onChange: (snapshot: InboxSnapshot) => void): Promise<void>;
  /** Inbox window: "Always on top" and "Open at start", applied and saved. */
  inboxOptionsSet(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  /** Inbox window: closes it (Ctrl+W); Kodare goes on. With unsent answers the backend asks the page first. */
  inboxClose(): Promise<void>;
  /** Main window: a new pending decision on the desktop while no Kodare window is focused (D-187); true when sent. */
  decisionDesktopNotify(note: DesktopNote): Promise<boolean>;
  /** Main window: Claude Code asks or waits for the user (T-INV-19, opt-in); shown while no Kodare window is focused,
   * at most one per project every 30 s; true when sent. */
  claudeWaitingNotify(note: ClaudeWaitingNote): Promise<boolean>;
  /** Inbox window: the decisions it holds an unsent answer for now (the whole list, T-M7-07). */
  inboxDrafts(drafts: InboxDraft[]): Promise<void>;
  /** Inbox window: opens a project file named in a decision in the main window's Documents (T-M7-07). */
  inboxOpenFile(projectId: string, path: string, line: number | null): Promise<void>;
  /** Inbox window: opens Settings › Project › Decisions (auto mode) of an open project in the main window (T-INV-48). */
  inboxOpenSettings(projectId: string): Promise<void>;
  /** Main window: opens (or focuses) the Tasks window on project `projectId`, else the active one (T-TASK-e). It
   * follows the projects `inboxSync` reports. */
  tasksWindowOpen(projectId: string | null): Promise<void>;
  /** Tasks window: receives the projects, open requests and its options (the current ones at once). */
  tasksWindowListen(onChange: (snapshot: TasksWindowSnapshot) => void): Promise<void>;
  /** Tasks window: "Always on top" and "Open at start", applied and saved. */
  tasksWindowOptionsSet(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  /** Tasks window: closes it (Ctrl+W); Kodare goes on. */
  tasksWindowClose(): Promise<void>;
  /** Tasks window: opens a card's task as its document in the main window. */
  tasksWindowOpenTask(projectId: string, taskId: string): Promise<void>;
  /** Main window: opens (or focuses) the Documents window (TASK-000090). */
  documentsWindowOpen(): Promise<void>;
  /** Main window: a message for the Documents window's page (an open request, a moved document); the window opens if
   * it is not open, and comes to the front when `focus`. */
  documentsWindowSend(projectId: string, body: unknown, focus: boolean): Promise<void>;
  /** Main window: the panel's tab ids of a project now (whole). */
  documentsWindowPanelTabs(projectId: string, ids: string[]): Promise<void>;
  /** Main window: receives the Documents window's tabs and messages (its tabs at once). */
  documentsWindowMainListen(onEvent: (event: DocumentsMainEvent) => void): Promise<void>;
  /** Main window, before projects or Kodare close: the window's unsaved documents of `projectIds`, handed back. */
  documentsWindowReturn(projectIds: string[]): Promise<unknown[]>;
  /** Documents window: receives its state, the main window's messages and hand-back requests. */
  documentsWindowListen(onEvent: (event: DocumentsWindowEvent) => void): Promise<void>;
  /** Documents window: the watcher's change batches (the main window watches its open files). */
  documentsWindowWatchListen(onChange: (batch: WatchBatch) => void): Promise<void>;
  /** Documents window: its tabs of a project now (whole). */
  documentsWindowTabs(projectId: string, tabs: WindowTab[]): Promise<void>;
  /** Documents window: a message for the main window (a document moved to the panel, "show this tab there"). */
  documentsWindowToMain(projectId: string, body: unknown, focus: boolean): Promise<void>;
  /** Documents window: its answer to hand-back `seq`. */
  documentsWindowReturned(seq: number, docs: unknown[]): Promise<void>;
  /** Documents window: "Always on top" and "Open at start", applied and saved. */
  documentsWindowOptionsSet(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  /**
   * Documents window: closes it (with unsaved documents its page asked first); Kodare goes on. `jobsConfirmed`: the
   * user confirmed ending the commands running in its terminals (TASK-000117).
   */
  documentsWindowClose(jobsConfirmed: boolean): Promise<void>;
  /** Documents window: its terminal pane shown or not, and its share of the height (TASK-000100), kept in app.json. */
  documentsWindowTerminalSet(visible: boolean, split: number): Promise<void>;
  /**
   * Documents window: starts its terminal of project `id` (replacing a running one) in `cwd` (relative to the root) or
   * the root; a plain shell behind the terminal gate (TASK-000100). Its other `documentsTerminal*` commands reach only
   * such sessions.
   */
  documentsTerminalSpawn(
    id: string,
    cwd: string | null,
    cols: number,
    rows: number,
    handlers: PtyHandlers,
  ): Promise<SpawnResult>;
  documentsTerminalWrite(sessionId: string, data: string): Promise<void>;
  documentsTerminalWriteBinary(sessionId: string, data: Uint8Array): Promise<void>;
  documentsTerminalResize(sessionId: string, cols: number, rows: number): Promise<void>;
  documentsTerminalAck(sessionId: string, bytes: number): Promise<void>;
  documentsTerminalKill(sessionId: string): Promise<void>;
  /** Foreground program and directory of the Documents window's terminals (its status poller). */
  documentsTerminalStatus(sessionIds: string[]): Promise<SessionStatus[]>;
  /**
   * Follows a document (DEC-000049): `cd` to folder `path` (a wire path, guarded) of project `id` in the Documents
   * window's terminal, typed only at an idle prompt; `busy` when a command runs (nothing typed).
   */
  documentsTerminalCd(id: string, path: string): Promise<TerminalFollow>;
  /**
   * Main window (TASK-000117): the Documents window's terminals of the open projects `ids` and what runs in them, for
   * the close questions about running jobs.
   */
  ptyDocumentsStatus(ids: string[]): Promise<DocumentsTerminalStatus[]>;
}

/** Receivers for one search's channel: hit batches in order, then the end once. */
export interface SearchHandlers {
  onHits(hits: SearchHit[]): void;
  onDone(done: SearchDone): void;
}

/** "clipboard" for Ctrl+Shift+C/V, "primary" for select / middle-click (REQ-TERM-05, -06). */
export type ClipboardKind = "clipboard" | "primary";

/** Routes a message of a terminal's output channel: raw bytes are output, `{ exit }` is the exit. */
export function routePtyMessage(message: unknown, handlers: PtyHandlers): void {
  if (message instanceof ArrayBuffer) handlers.onData(new Uint8Array(message));
  else if (message instanceof Uint8Array) handlers.onData(message);
  else if (Array.isArray(message)) handlers.onData(Uint8Array.from(message as number[]));
  else if (typeof message === "object" && message !== null && "exit" in message)
    handlers.onExit((message as { exit: ExitInfo }).exit);
}

/** Routes one message of a search channel (AC-M3-31). */
export function routeSearchMessage(message: unknown, handlers: SearchHandlers): void {
  if (typeof message !== "object" || message === null) return;
  if ("hits" in message) handlers.onHits((message as { hits: SearchHit[] }).hits);
  else if ("done" in message) handlers.onDone((message as { done: SearchDone }).done);
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw toIpcError(e);
  }
}

export const tauriIpc: Ipc = {
  projectOpen: (path) => call("project_open", { path }),
  projectSave: (id, state) => call("project_save", { id, state }),
  projectClose: (id) => call("project_close", { id }),
  appStateLoad: () => call("app_state_load"),
  appStateSave: (session) => call("app_state_save", { session }),
  guideStatus: () => call("guide_status"),
  guideDone: () => call("guide_done"),
  recentProjects: () => call("recent_projects"),
  settingsLoad: (id) => call("settings_load", { id: id ?? null }),
  windowCloseListen: (onClose) => {
    const channel = new Channel<CloseReason | null>();
    channel.onmessage = (reason) => onClose(reason === "sessionEnd" ? "sessionEnd" : "user");
    return call("window_close_listen", { onClose: channel });
  },
  windowCloseReady: () => call("window_close_ready"),
  windowCloseHold: (hold) => call("window_close_hold", { hold }),
  windowCloseCancel: () => call("window_close_cancel"),
  windowHeartbeat: () => call("window_heartbeat"),
  cliListen: (onOpen) => {
    const channel = new Channel<string>();
    channel.onmessage = (dir) => onOpen(dir);
    return call("cli_listen", { onOpen: channel });
  },
  ptySpawn: (id, role, cwd, cols, rows, handlers, install, prompt) => {
    const channel = new Channel<unknown>();
    channel.onmessage = (m) => routePtyMessage(m, handlers);
    return call("pty_spawn", {
      id,
      role,
      cwd,
      cols,
      rows,
      install: install ?? null,
      prompt: prompt ?? null,
      onOutput: channel,
    });
  },
  terminalGateStatus: (id) => call("terminal_gate_status", { id }),
  terminalGateStart: (id) => call("terminal_gate_start", { id }),
  aiToolStatus: () => call("ai_tool_status"),
  ptyWrite: (sessionId, data) => call("pty_write", { sessionId, data }),
  ptyWriteClaude: (sessionId, data) => call("pty_write_claude", { sessionId, data }),
  ptyWriteBinary: (sessionId, data) => call("pty_write_binary", { sessionId, data: [...data] }),
  ptyResize: (sessionId, cols, rows) => call("pty_resize", { sessionId, cols, rows }),
  ptyKill: (sessionId) => call("pty_kill", { sessionId }),
  ptyBusy: (sessionId) => call("pty_busy", { sessionId }),
  ptyCwd: (id, sessionId) => call("pty_cwd", { id, sessionId }),
  ptyStatus: (sessionIds) => call("pty_status", { sessionIds }),
  ptyAck: (sessionId, bytes) => call("pty_ack", { sessionId, bytes }),
  clipboardRead: (which) => call("clipboard_read", { which }),
  clipboardWrite: (which, text) => call("clipboard_write", { which, text }),
  settingsSetFontSize: (size) => call("settings_set_font_size", { size }),
  settingsWriteGlobal: (patch, baseline) => call("settings_write_global", { patch, baseline }),
  appearanceListen: (onChange) => {
    const channel = new Channel<Look>();
    channel.onmessage = onChange;
    return call("appearance_listen", { onChange: channel });
  },
  settingsWriteProject: (id, patch, baseline) =>
    call("settings_write_project", { id, patch, baseline }),
  settingsShareProject: (id, keys, baseline) =>
    call("settings_share_project", { id, keys, baseline }),
  projectGitignoreShare: (id, current) => call("project_gitignore_share", { id, current }),
  projectLayoutShare: (id, shared, current) =>
    call("project_layout_share", { id, shared, current }),
  settingsFiles: (id) => call("settings_files", { id: id ?? null }),
  settingsReveal: (which, id) => call("settings_reveal", { which, id: id ?? null }),
  gitStatus: (id) => call("git_status", { id }),
  gitDiff: (id, path, scope) => call("git_diff", { id, path, scope }),
  gitBlame: (id, path) => call("git_blame", { id, path }),
  gitCommit: (id, hash) => call("git_commit", { id, hash }),
  gitCommitDiff: (id, hash, path, from) => call("git_commit_diff", { id, hash, path, from }),
  gitHistory: (id, path) => call("git_history", { id, path }),
  gitWorktrees: (id) => call("git_worktrees", { id }),
  gitWorktreeReveal: (id, worktree, path) => call("git_worktree_reveal", { id, worktree, path }),
  githubInbox: (id) => call("github_inbox", { id }),
  githubRepositories: (id) => call("github_repositories", { id }),
  githubPr: (id, repo, number) => call("github_pr", { id, repo, number }),
  githubReply: (thread, body, on) => call("github_reply", { thread, body, on }),
  githubComment: (subject, body, on) => call("github_comment", { subject, body, on }),
  githubResolve: (thread, resolved, on) => call("github_resolve", { thread, resolved, on }),
  githubMarkRead: (threads) => call("github_mark_read", { threads }),
  githubMarkAllRead: (id, repos) => call("github_mark_all_read", { id, repos }),
  activityRead: (id) => call("activity_read", { id }),
  changelogRead: (id, release) => call("changelog_read", { id, release }),
  claudeInfo: () => call("claude_info"),
  claudeTest: () => call("claude_test"),
  agentsList: (all) => call("agents_list", { all }),
  jiraTokenSet: (token, host, projectId) =>
    call("jira_token_set", { token, host, projectId: projectId ?? null }),
  jiraTokenDelete: (projectId) => call("jira_token_delete", { projectId: projectId ?? null }),
  jiraTokenStatus: (projectId) => call("jira_token_status", { projectId: projectId ?? null }),
  jiraSiteConfirm: (projectId, host) => call("jira_site_confirm", { projectId, host }),
  projectTrustStatus: (id) => call("project_trust_status", { id }),
  projectTrustSet: (id, trusted) => call("project_trust_set", { id, trusted }),
  statuslineStatus: () => call("statusline_status"),
  usageRead: () => call("usage_read"),
  statuslineInstall: (version) => call("statusline_install", { version }),
  statuslineUninstall: (version) => call("statusline_uninstall", { version }),
  initPromptStatus: () => call("init_prompt_status"),
  initPromptCustomize: () => call("init_prompt_customize"),
  initPromptReset: () => call("init_prompt_reset"),
  initPromptReveal: () => call("init_prompt_reveal"),
  initPromptRender: (id) => call("init_prompt_render", { id }),
  rebuildPromptRender: (id) => call("rebuild_prompt_render", { id }),
  initStatus: (id) => call("init_status", { id }),
  initDelivered: (id, how) => call("init_delivered", { id, how }),
  jiraSearch: (projectId) => call("jira_search", { projectId: projectId ?? null }),
  jiraTest: (projectId) => call("jira_test", { projectId: projectId ?? null }),
  jiraIssue: (key, projectId) => call("jira_issue", { key, projectId: projectId ?? null }),
  jiraComments: (key, startAt, projectId) =>
    call("jira_comments", { key, startAt, projectId: projectId ?? null }),
  jiraTransitions: (key, projectId) =>
    call("jira_transitions", { key, projectId: projectId ?? null }),
  jiraComment: (key, body, projectId) =>
    call("jira_comment", { key, body, projectId: projectId ?? null }),
  jiraCommentPreview: (body) => call("jira_comment_preview", { body }),
  jiraTransition: (key, id, project, to) => call("jira_transition", { key, id, project, to }),
  // `root` undefined is left out of the message: the backend takes the project (D-114).
  fsListDir: (id, path, showExcluded, root) =>
    call("fs_list_dir", { id, path, showExcluded, root }),
  fsReadFile: (id, path, asText = false, root) => call("fs_read_file", { id, path, asText, root }),
  fsReadImage: (id, path, root) => call("fs_read_image", { id, path, root }),
  fsStat: (id, path, root) => call("fs_stat", { id, path, root }),
  fsWriteFile: (id, path, content, expected, force, root, noBackup) =>
    call("fs_write_file", { id, path, content, expected, force, root, noBackup }),
  fsCreateFile: (id, dir, name, root) => call("fs_create_file", { id, path: dir, name, root }),
  fsCreateDir: (id, dir, name, root) => call("fs_create_dir", { id, path: dir, name, root }),
  worklogEnsure: (id) => call("worklog_ensure", { id }),
  worklogResumeLine: (id, cwd) => call("worklog_resume_line", { id, cwd }),
  aiwsStatus: (id) => call("aiws_status", { id }),
  managedBlockPlan: (text, name, version, body, placement, confirmed) =>
    call("managed_block_plan", { text, name, version, body, placement, confirmed }),
  aiwsConfirm: (id, path) => call("aiws_confirm", { id, path }),
  aiwsTakeOwnership: (id, path) => call("aiws_take_ownership", { id, path }),
  aiwsCreate: (id, path) => call("aiws_create", { id, path }),
  aiwsDismissPrevious: (id, path) => call("aiws_dismiss_previous", { id, path }),
  aiwsInitStructure: (id, path) => call("aiws_init_structure", { id, path }),
  fsBackups: (id, path, root) => call("fs_backups", { id, path, root }),
  fsEditorConfig: (id, path, root) => call("fs_editorconfig", { id, path, root }),
  fsBackupRead: (id, path, name, root) => call("fs_backup_read", { id, path, name, root }),
  draftsWrite: (id, draft) => call("drafts_write", { id, draft }),
  draftsList: (id) => call("drafts_list", { id }),
  draftsDelete: (id, key) => call("drafts_delete", { id, key }),
  draftsClear: () => call("drafts_clear"),
  runStatus: () => call("run_status"),
  runUnsavedLost: (count) => call("run_unsaved_lost", { count }),
  runDraftsOffered: () => call("run_drafts_offered"),
  pageToken: (id) => call("page_token", { id }),
  pageOpenExternal: (id, path) => call("page_open_external", { id, path }),
  fsRename: (id, path, newName, root) => call("fs_rename", { id, path, newName, root }),
  fsMove: (id, path, toDir, root, toRoot) => call("fs_move", { id, path, toDir, root, toRoot }),
  fsCopy: (id, path, toDir, root, toRoot) => call("fs_copy", { id, path, toDir, root, toRoot }),
  fsDuplicate: (id, path, root) => call("fs_duplicate", { id, path, root }),
  fsTrash: (id, path, root) => call("fs_trash", { id, path, root }),
  fsListFiles: (id, showExcluded) => call("fs_list_files", { id, showExcluded }),
  searchStart: (id, query, showExcluded, handlers, scope = "") => {
    const channel = new Channel<unknown>();
    channel.onmessage = (m) => routeSearchMessage(m, handlers);
    return call("search_start", { id, query, showExcluded, scope, onHits: channel });
  },
  searchCancel: (searchId) => call("search_cancel", { searchId }),
  watchListen: (onBatch) => {
    const channel = new Channel<WatchBatch>();
    channel.onmessage = onBatch;
    return call("watch_listen", { onChange: channel });
  },
  watchSet: (id, dirs, files, root) => call("watch_set", { id, dirs, files, root }),
  decisionsListen: (onUpdate) => {
    const channel = new Channel<DecisionsUpdate>();
    channel.onmessage = onUpdate;
    return call("decisions_listen", { onChange: channel });
  },
  decisionsList: (id, fresh) => call("decisions_list", { id, fresh: fresh || undefined }),
  decisionShow: (id, decisionId) => call("decision_show", { id, decisionId }),
  decisionsArchived: (id) => call("decisions_archived", { id }),
  tasksListen: (onUpdate) => {
    const channel = new Channel<TasksUpdate>();
    channel.onmessage = onUpdate;
    return call("tasks_listen", { onChange: channel });
  },
  tasksList: (id, fresh) => call("tasks_list", { id, fresh: fresh || undefined }),
  taskShow: (id, taskId) => call("task_show", { id, taskId }),
  taskUpdate: (id, taskId, expectedSha256, fields) =>
    call("task_update", { id, taskId, expectedSha256, fields }),
  taskSetStatus: (id, taskId, status, reason) =>
    call("task_set_status", { id, taskId, status, reason }),
  taskReorder: (id, taskId, position) => call("task_reorder", { id, taskId, position }),
  taskComment: (id, taskId, text) => call("task_comment", { id, taskId, text }),
  taskCreate: (id, title, top) => call("task_create", { id, title, top: top || undefined }),
  taskArchive: (id, taskId) => call("task_archive", { id, taskId }),
  taskDelete: (id, taskId, expectedSha256) => call("task_delete", { id, taskId, expectedSha256 }),
  tasksArchived: (id) => call("tasks_archived", { id }),
  dropListen: (onMessage) => {
    const channel = new Channel<DropMessage>();
    channel.onmessage = onMessage;
    return call("drop_listen", { onDrop: channel });
  },
  fsImportDrop: (id, token, toDir, root) => call("fs_import_drop", { id, token, toDir, root }),
  dropDiscard: (token) => call("drop_discard", { token }),
  revealInFileManager: (id, path, root) => call("reveal_in_file_manager", { id, path, root }),
  terminalCd: (id, path) => call("terminal_cd", { id, path }),
  openUrl: (url) => call("open_url", { url }),
  diagnosticsLog: (message) => call("diagnostics_log", { message }),
  diagnosticsReport: (version) => call("diagnostics_report", { version }),
  updateCheck: (manual) => call("update_check", { manual }),
  decisionAnswer: (id, decisionId, form, expected) =>
    call("decision_answer", { id, decisionId, form, expected }),
  decisionCommitProposal: (id, decisionId, proposalSha256) =>
    call("decision_commit_proposal", { id, decisionId, proposalSha256 }),
  decisionAutoStatus: (id) => call("decision_auto_status", { id }),
  decisionAutoSet: (id, level, countdownSeconds) =>
    call("decision_auto_set", { id, level, countdownSeconds }),
  decisionProposalPause: (id, decisionId, proposalSha256) =>
    call("decision_proposal_pause", { id, decisionId, proposalSha256 }),
  decisionProposalsPaused: (id) => call("decision_proposals_paused", { id }),
  inboxOpen: (projectId, decisionId = null) => call("inbox_open", { projectId, decisionId }),
  inboxMainListen: (onEvent) => {
    const channel = new Channel<InboxMainEvent>();
    channel.onmessage = onEvent;
    return call("inbox_main_listen", { onEvent: channel });
  },
  inboxSync: (projects, active) => call("inbox_sync", { projects, active }),
  inboxListen: (onChange) => {
    const channel = new Channel<InboxSnapshot>();
    channel.onmessage = onChange;
    return call("inbox_listen", { onChange: channel });
  },
  inboxOptionsSet: (alwaysOnTop, reopenAtStart) =>
    call("inbox_options_set", { alwaysOnTop, reopenAtStart }),
  inboxClose: () => call("inbox_close"),
  inboxDrafts: (drafts) => call("inbox_drafts", { drafts }),
  decisionDesktopNotify: (note) => call("decision_desktop_notify", { note }),
  claudeWaitingNotify: (note) => call("claude_waiting_notify", { note }),
  inboxOpenFile: (projectId, path, line) => call("inbox_open_file", { projectId, path, line }),
  inboxOpenSettings: (projectId) => call("inbox_open_settings", { projectId }),
  tasksWindowOpen: (projectId) => call("tasks_window_open", { projectId }),
  tasksWindowListen: (onChange) => {
    const channel = new Channel<TasksWindowSnapshot>();
    channel.onmessage = onChange;
    return call("tasks_window_listen", { onChange: channel });
  },
  tasksWindowOptionsSet: (alwaysOnTop, reopenAtStart) =>
    call("tasks_window_options_set", { alwaysOnTop, reopenAtStart }),
  tasksWindowClose: () => call("tasks_window_close"),
  tasksWindowOpenTask: (projectId, taskId) => call("tasks_window_open_task", { projectId, taskId }),
  documentsWindowOpen: () => call("documents_window_open"),
  documentsWindowSend: (projectId, body, focus) =>
    call("documents_window_send", { projectId, body, focus }),
  documentsWindowPanelTabs: (projectId, ids) =>
    call("documents_window_panel_tabs", { projectId, ids }),
  documentsWindowMainListen: (onEvent) => {
    const channel = new Channel<DocumentsMainEvent>();
    channel.onmessage = onEvent;
    return call("documents_window_main_listen", { onEvent: channel });
  },
  documentsWindowReturn: (projectIds) => call("documents_window_return", { projectIds }),
  documentsWindowListen: (onEvent) => {
    const channel = new Channel<DocumentsWindowEvent>();
    channel.onmessage = onEvent;
    return call("documents_window_listen", { onEvent: channel });
  },
  documentsWindowWatchListen: (onChange) => {
    const channel = new Channel<WatchBatch>();
    channel.onmessage = onChange;
    return call("documents_window_watch_listen", { onChange: channel });
  },
  documentsWindowTabs: (projectId, tabs) => call("documents_window_tabs", { projectId, tabs }),
  documentsWindowToMain: (projectId, body, focus) =>
    call("documents_window_to_main", { projectId, body, focus }),
  documentsWindowReturned: (seq, docs) => call("documents_window_returned", { seq, docs }),
  documentsWindowOptionsSet: (alwaysOnTop, reopenAtStart) =>
    call("documents_window_options_set", { alwaysOnTop, reopenAtStart }),
  documentsWindowClose: (jobsConfirmed) => call("documents_window_close", { jobsConfirmed }),
  documentsWindowTerminalSet: (visible, split) =>
    call("documents_window_terminal_set", { visible, split }),
  documentsTerminalSpawn: (id, cwd, cols, rows, handlers) => {
    const channel = new Channel<unknown>();
    channel.onmessage = (m) => routePtyMessage(m, handlers);
    return call("documents_terminal_spawn", { id, cwd, cols, rows, onOutput: channel });
  },
  documentsTerminalWrite: (sessionId, data) =>
    call("documents_terminal_write", { sessionId, data }),
  documentsTerminalWriteBinary: (sessionId, data) =>
    call("documents_terminal_write_binary", { sessionId, data: [...data] }),
  documentsTerminalResize: (sessionId, cols, rows) =>
    call("documents_terminal_resize", { sessionId, cols, rows }),
  documentsTerminalAck: (sessionId, bytes) => call("documents_terminal_ack", { sessionId, bytes }),
  documentsTerminalKill: (sessionId) => call("documents_terminal_kill", { sessionId }),
  documentsTerminalStatus: (sessionIds) => call("documents_terminal_status", { sessionIds }),
  ptyDocumentsStatus: (ids) => call("pty_documents_status", { ids }),
  documentsTerminalCd: (id, path) => call("documents_terminal_cd", { id, path }),
};
