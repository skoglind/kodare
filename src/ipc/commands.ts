// Typed wrappers for the backend commands. The only module that calls `invoke`.
import { Channel, invoke } from "@tauri-apps/api/core";
import { toIpcError } from "./errors";
import type {
  AgentId,
  EditorConfig,
  Look,
  CloseReason,
  ComputerView,
  DiffScope,
  FileDiff,
  FileBlame,
  Given,
  GitLog,
  WorktreeList,
  GithubInbox,
  InitStatus,
  LayoutShareStatus,
  PullRequestResult,
  GithubMarkRead,
  GithubRepoRead,
  GithubWrite,
  StatuslineStatus,
  RenderedPrompt,
  FollowersEvent,
  SaveEvent,
  SaveOutcome,
  UsageControlView,
  LimitResets,
  UsageSnapshot,
  NewsView,
  CommitDetail,
  CommitDiff,
  AppSession,
  AppStateLoaded,
  RecentProject,
  DirListing,
  ExitInfo,
  ExitMessage,
  FileContent,
  DropMessage,
  WatchBatch,
  DecisionDetail,
  DecisionsSummary,
  DecisionsUpdate,
  SentBack,
  TaskDetail,
  TaskEntry,
  TaskFields,
  TaskPosition,
  TaskStatus,
  TasksSummary,
  TasksUpdate,
  RootKind,
  FileList,
  PictureList,
  PictureVerdict,
  Copied,
  ImportResult,
  SearchDone,
  SearchHit,
  SearchQuery,
  Baseline,
  FileStat,
  WriteOutcome,
  OpenResult,
  ProjectState,
  SessionStatus,
  SettingsLoaded,
  SettingPatch,
  ProjectSettingPatch,
  GitChanges,
  GitStatus,
  TokenStatus,
  ProjectTrust,
  GateStatus,
  TerminalServiceView,
  AiToolStatus,
  JiraSearch,
  JiraTest,
  JiraIssueResult,
  JiraTransitions,
  JiraCommentResult,
  JiraCommentsResult,
  InterruptedChoice,
  ScreenMessage,
  ScreenSize,
  SpawnResult,
  TerminalRole,
  WorklogInfo,
  AiwsStatus,
  BlockPlacement,
  BlockPlan,
  AiwsInitReport,
  RuleUpdate,
  BackupInfo,
  Draft,
  RunStatus,
  DecisionAnswerForm,
  DecisionAnswerExpected,
  DecisionAnswerOutcome,
  SideProject,
  DesktopNote,
  LineKind,
  MemoryKill,
  InboxDraft,
  FormDraft,
  FormWindow,
  MainWindowEvent,
  TaskEditRef,
  InboxSnapshot,
  TasksWindowSnapshot,
  DocumentsWindowEvent,
  DocumentsMainEvent,
  WindowTab,
  UnsavedText,
} from "./types";

/** Output in order, then the exit once. */
export interface PtyHandlers {
  onData(bytes: Uint8Array): void;
  /** The next `onData` is the terminal's whole screen, for one of this size (0: as it is). */
  onScreen(size: ScreenSize): void;
  onExit(info: ExitInfo): void;
}

export interface PtyStart {
  cwd: string | null;
  cols: number;
  rows: number;
  /** The user asked for Claude Code to be installed when it is missing. */
  install?: boolean;
  /** Claude Code's first line. */
  prompt?: string | null;
  /** The user's answer about a session that was killed. */
  choice?: InterruptedChoice;
}

export interface FileWrite {
  /** What is there now, as it was read; null: nothing. */
  expected: Baseline | null;
  /** Whatever is there. */
  force?: boolean;
  root?: RootKind;
  noBackup?: boolean;
}

export { toIpcError };

/** Hit batches in order, then the end once. */
export interface SearchHandlers {
  onHits(hits: SearchHit[]): void;
  onDone(done: SearchDone): void;
}

/** "primary": select / middle click. */
type ClipboardKind = "clipboard" | "primary";

/** Raw bytes are output, `{ screen }` is what `onScreen` says, `{ exit }` is the exit. */
function routePtyMessage(message: unknown, handlers: PtyHandlers): void {
  if (message instanceof ArrayBuffer) handlers.onData(new Uint8Array(message));
  else if (message instanceof Uint8Array) handlers.onData(message);
  else if (Array.isArray(message)) handlers.onData(Uint8Array.from(message as number[]));
  else if (typeof message !== "object" || message === null) return;
  else if ("screen" in message) handlers.onScreen((message as ScreenMessage).screen);
  else if ("exit" in message) handlers.onExit((message as ExitMessage).exit);
}

function routeSearchMessage(message: unknown, handlers: SearchHandlers): void {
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

function channel<T>(onMessage: (message: T) => void): Channel<T> {
  const channel = new Channel<T>();
  channel.onmessage = onMessage;
  return channel;
}

export const tauriIpc = {
  projectOpen: (path: string) => call<OpenResult>("project_open", { path }),
  projectSave: (id: string, state: ProjectState) => call<void>("project_save", { id, state }),
  projectClose: (id: string) => call<void>("project_close", { id }),
  appStateLoad: () => call<AppStateLoaded>("app_state_load"),
  appStateSave: (session: AppSession) => call<void>("app_state_save", { session }),
  /** Whether the setup guide opens by itself now (a first start). */
  guideStatus: () => call<boolean>("guide_status"),
  guideDone: () => call<void>("guide_done"),
  /** Each with whether it still exists. */
  recentProjects: () => call<RecentProject[]>("recent_projects"),
  settingsLoad: (id?: string) => call<SettingsLoaded>("settings_load", { id: id ?? null }),
  /**
   * The window stays open until `windowCloseReady` (or the backend's timeout), so pending state can be written
   * first. `sessionEnd`: nothing can be asked; the backend closes after a short deadline.
   */
  windowCloseListen: (onClose: (reason: CloseReason) => void) =>
    call<void>("window_close_listen", {
      onClose: channel<CloseReason | null>((reason) =>
        onClose(reason === "sessionEnd" ? "sessionEnd" : "user"),
      ),
    }),
  windowCloseReady: () => call<void>("window_close_ready"),
  /** `true`: the user is being asked, and the backend's timeout waits. `false`: the timeout applies again. */
  windowCloseHold: (hold: boolean) => call<boolean>("window_close_hold", { hold }),
  windowCloseCancel: () => call<void>("window_close_cancel"),
  /** About once a second: a held close is forced only after these stop for 10 s. */
  windowHeartbeat: () => call<void>("window_heartbeat"),
  /**
   * Directories to open from `kodare [dir]`, also of later invocations handed over to this instance. Queued ones
   * arrive at once.
   */
  cliListen: (onOpen: (dir: string) => void) =>
    call<void>("cli_listen", { onOpen: channel(onOpen) }),
  /** `kodare --screenshot`, also from the icon beside the clock. */
  screenshotListen: (onAsk: () => void) =>
    call<void>("screenshot_listen", { onAsk: channel(onAsk) }),
  /**
   * Replaces a running one. `cwd` is relative to the root; null: the root. Refused behind the terminal gate.
   * `install`: the user chose the tool, so its installer may run when it is missing (never otherwise). `prompt`:
   * Claude Code's first prompt instead of the resume line, also with auto-start off. `choice`: the answer to
   * `SpawnResult.interrupted`.
   */
  ptySpawn: (
    id: string,
    role: TerminalRole,
    { cwd, cols, rows, install, prompt, choice }: PtyStart,
    handlers: PtyHandlers,
  ) =>
    call<SpawnResult>("pty_spawn", {
      id,
      role,
      cwd,
      cols,
      rows,
      install: install ?? null,
      prompt: prompt ?? null,
      choice: choice ?? null,
      onOutput: channel((m) => routePtyMessage(m, handlers)),
    }),
  /** The terminal that runs already, for a page that was loaded again: `ptySpawn`'s answer then; null: none runs. */
  ptyAttach: (id: string, role: TerminalRole, handlers: PtyHandlers) =>
    call<SpawnResult | null>("pty_attach", {
      id,
      role,
      onOutput: channel((m) => routePtyMessage(m, handlers)),
    }),
  terminalServiceRead: () => call<TerminalServiceView>("terminal_service_read"),
  /** At the close that follows, the terminals of these projects go on. */
  terminalServiceKeep: (projects: string[]) => call<void>("terminal_service_keep", { projects }),
  terminalServiceEnd: (sessions: string[]) => call<void>("terminal_service_end", { sessions }),
  terminalGateStatus: (id: string) => call<GateStatus>("terminal_gate_status", { id }),
  /** For this session, without trusting the project. */
  terminalGateStart: (id: string) => call<GateStatus>("terminal_gate_start", { id }),
  /** Installs nothing. */
  aiToolStatus: (id: string) => call<AiToolStatus>("ai_tool_status", { id }),
  /** Which of the agents that can be chosen are on this computer. */
  agentsInstalled: () => call<AgentId[]>("agents_installed"),
  ptyWrite: (sessionId: string, data: string) => call<void>("pty_write", { sessionId, data }),
  /**
   * Gives the Claude Code there a line of Kodare's and is answered when it has it, or why it cannot; that may take as
   * long as a turn. `name` is for `ptyCallOff`.
   */
  ptyGive: (sessionId: string, name: string, line: string, kind: LineKind) =>
    call<Given>("pty_give", { sessionId, name, line, kind }),
  /** The line is not wanted any more; asked again until `ptyGive` has answered. */
  ptyCallOff: (name: string) => call<void>("pty_call_off", { name }),
  /** xterm's binary mouse reports. */
  ptyWriteBinary: (sessionId: string, data: Uint8Array) =>
    call<void>("pty_write_binary", { sessionId, data: [...data] }),
  ptyResize: (sessionId: string, cols: number, rows: number) =>
    call<void>("pty_resize", { sessionId, cols, rows }),
  ptyKill: (sessionId: string) => call<void>("pty_kill", { sessionId }),
  /** Relative to the project root; null when unknown or outside it. */
  ptyCwd: (id: string, sessionId: string) => call<string | null>("pty_cwd", { id, sessionId }),
  ptyStatus: (sessionIds: string[]) => call<SessionStatus[]>("pty_status", { sessionIds }),
  terminalMemoryListen: (onKill: (kill: MemoryKill) => void) =>
    call<void>("terminal_memory_listen", { onKill: channel(onKill) }),
  /** xterm has written `bytes` more of the session's output (flow control). */
  ptyAck: (sessionId: string, bytes: number) => call<void>("pty_ack", { sessionId, bytes }),
  /** xterm was cleared: what is gone from it does not come back when the page is loaded again. */
  ptyClear: (sessionId: string) => call<void>("pty_clear", { sessionId }),
  /** Null when it holds no text. */
  clipboardRead: (which: ClipboardKind) => call<string | null>("clipboard_read", { which }),
  clipboardWrite: (which: ClipboardKind, text: string) =>
    call<void>("clipboard_write", { which, text }),
  settingsSetFontSize: (size: number) => call<string>("settings_set_font_size", { size }),
  /**
   * Keeps everything else in the file. `Changed` when the file is no longer the one read (`baseline`:
   * `SettingsLoaded.globalVersion`), `Invalid` for a value the settings would not accept.
   */
  settingsWriteGlobal: (patch: SettingPatch[], baseline: string | null) =>
    call<string>("settings_write_global", { patch, baseline }),
  /** The effective theme and the zoom, on every change; resolves to the look now. */
  appearanceListen: (onChange: (look: Look) => void) =>
    call<Look>("appearance_listen", { onChange: channel(onChange) }),
  /**
   * Each key goes into the file its value comes from, a shareable key set nowhere into `.kodare/config.json`;
   * resolves to the two files' new version.
   */
  settingsWriteProject: (id: string, patch: ProjectSettingPatch[], baseline: string | null) =>
    call<string>("settings_write_project", { id, patch, baseline }),
  /** `current`: the text the user saw. */
  projectGitignoreShare: (id: string, current: string | null) =>
    call<void>("project_gitignore_share", { id, current }),
  /** `current`: the text the user saw; `Changed` when it changed since. */
  projectLayoutShare: (id: string, shared: string[], current: string | null) =>
    call<LayoutShareStatus>("project_layout_share", { id, shared, current }),
  /** `Unavailable` when Git failed. */
  gitStatus: (id: string) => call<GitStatus>("git_status", { id }),
  gitChanges: (id: string) => call<GitChanges>("git_changes", { id }),
  gitDiff: (id: string, path: string, scope?: DiffScope) =>
    call<FileDiff>("git_diff", { id, path, scope }),
  gitBlame: (id: string, path: string) => call<FileBlame>("git_blame", { id, path }),
  /** `hash` is 4 to 64 hex digits. */
  gitCommit: (id: string, hash: string) => call<CommitDetail>("git_commit", { id, hash }),
  /** Against the commit's first parent; `path` / `from` are the commit file's `repoPath` / `repoFrom`. */
  gitCommitDiff: (id: string, hash: string, path: string, from: string | null) =>
    call<CommitDiff>("git_commit_diff", { id, hash, path, from }),
  /** `path` "": the project folder. Newest first, at most 500; a file's past its renames. */
  gitHistory: (id: string, path: string) => call<GitLog>("git_history", { id, path }),
  gitWorktrees: (id: string) => call<WorktreeList>("git_worktrees", { id }),
  /** `worktree`: its path as `gitWorktrees` names it. */
  gitWorktreeReveal: (id: string, worktree: string, path: string) =>
    call<void>("git_worktree_reveal", { id, worktree, path }),
  /** The project's github.com repositories only, through `gh`. */
  githubInbox: (id: string) => call<GithubInbox>("github_inbox", { id }),
  /** `id`: the project it opens in (its remotes decide file links). */
  githubPr: (id: string, repo: string, number: number) =>
    call<PullRequestResult>("github_pr", { id, repo, number }),
  /** On GitHub as the user: one `gh` run, never repeated. */
  githubReply: (thread: string, body: string) =>
    call<GithubWrite>("github_reply", { thread, body }),
  /** `subject`: the pull request's node id. One request. */
  githubComment: (subject: string, body: string) =>
    call<GithubWrite>("github_comment", { subject, body }),
  /** One `gh` run, never repeated. */
  githubResolve: (thread: string, resolved: boolean) =>
    call<GithubWrite>("github_resolve", { thread, resolved }),
  /** One request each, never resent. */
  githubMarkRead: (threads: string[]) => call<GithubMarkRead>("github_mark_read", { threads }),
  /** Each repository up to its `lastReadAt`; only the project's own. */
  githubMarkAllRead: (id: string, repos: GithubRepoRead[]) =>
    call<GithubMarkRead>("github_mark_all_read", { id, repos }),
  /** null: not found, or it did not say. */
  claudeVersion: () => call<string | null>("claude_version"),
  /**
   * Write-only; answers where the token now comes from. `host` is the site the user saw: refused when the site is
   * another one now, and before a project's site is confirmed.
   */
  jiraTokenSet: (token: string, host: string, projectId?: string) =>
    call<TokenStatus>("jira_token_set", { token, host, projectId: projectId ?? null }),
  jiraTokenDelete: (projectId?: string) =>
    call<TokenStatus>("jira_token_delete", { projectId: projectId ?? null }),
  jiraTokenStatus: (projectId?: string) =>
    call<TokenStatus>("jira_token_status", { projectId: projectId ?? null }),
  /** Refused when the site is another one than `host` now. */
  jiraSiteConfirm: (projectId: string, host: string) =>
    call<TokenStatus>("jira_site_confirm", { projectId, host }),
  /** At its current root. */
  projectTrustStatus: (id: string) => call<ProjectTrust>("project_trust_status", { id }),
  /** Only on the user's click. */
  projectTrustSet: (id: string, trusted: boolean) =>
    call<ProjectTrust>("project_trust_set", { id, trusted }),
  statuslineStatus: () => call<StatuslineStatus>("statusline_status"),
  /** Null without one. */
  usageRead: (agent: AgentId) => call<UsageSnapshot | null>("usage_read", { agent }),
  /** Null when the agent has told of none. */
  usageResets: (agent: AgentId) => call<LimitResets | null>("usage_resets", { agent }),
  /** Null: not known on this system. */
  computerRead: () => call<ComputerView | null>("computer_read"),
  /** Asks Anthropic's servers only while `claude.news` is on, and a few times a day at most. */
  claudeNews: () => call<NewsView>("claude_news"),
  /** The user has opened the list. */
  claudeNewsSeen: () => call<void>("claude_news_seen"),
  /** The user touched a key or the mouse in this window. */
  userHere: () => call<void>("user_here"),
  /** How each open project's Claude Code stands with what Kodare does by itself for it: all at once, then what changes. */
  followersListen: (onEvent: (event: FollowersEvent) => void) =>
    call<void>("followers_listen", { channel: channel(onEvent) }),
  /** Claude Code is not told what waits. */
  followersCancel: (id: string, undo: boolean) => call<void>("followers_cancel", { id, undo }),
  /** The work that the usage rules hold goes on now. */
  followersGoOn: (id: string) => call<Given>("followers_go_on", { id }),
  /**
   * Before a close: each Claude Code with something to save saves its status, and is told nothing else meanwhile. Answered
   * when all have, or after `followersSaveStop`.
   */
  followersSave: (ids: readonly string[], onEvent: (event: SaveEvent) => void) =>
    call<SaveOutcome[]>("followers_save", { ids, channel: channel(onEvent) }),
  followersSaveStop: () => call<void>("followers_save_stop"),
  /** Until the reset, or no longer. */
  usageControlIgnore: (id: string, ignore: boolean) =>
    call<UsageControlView>("usage_control_ignore", { id, ignore }),
  /** The work does not go on by itself after the reset. */
  usageControlCancel: (id: string) => call<UsageControlView>("usage_control_cancel", { id }),
  /** Only if `~/.claude/settings.json` is still at `version` (the preview's). */
  statuslineInstall: (version: string | null) =>
    call<StatuslineStatus>("statusline_install", { version }),
  statuslineUninstall: (version: string | null) =>
    call<StatuslineStatus>("statusline_uninstall", { version }),
  /** Into the project's `.kodare/prompts/workspace-init.md`. */
  initPromptRender: (id: string) => call<RenderedPrompt>("init_prompt_render", { id }),
  initStatus: (id: string) => call<InitStatus>("init_status", { id }),
  /** The initialization line reached Claude Code (`sent`) or started it (`started`). */
  initDelivered: (id: string, how: "sent" | "started" | "copied") =>
    call<InitStatus>("init_delivered", { id, how }),
  /** With project `projectId`'s filters when given; a failure is an answer (`failed`). */
  jiraSearch: (projectId?: string) =>
    call<JiraSearch>("jira_search", { projectId: projectId ?? null }),
  /** The account's display name, or why not. */
  jiraTest: (projectId?: string) => call<JiraTest>("jira_test", { projectId: projectId ?? null }),
  jiraIssue: (key: string, projectId?: string | null) =>
    call<JiraIssueResult>("jira_issue", { key, projectId: projectId ?? null }),
  /** Counted from the newest, `startAt` in. */
  jiraComments: (key: string, startAt: number, projectId?: string | null) =>
    call<JiraCommentsResult>("jira_comments", { key, startAt, projectId: projectId ?? null }),
  jiraTransitions: (key: string, projectId?: string | null) =>
    call<JiraTransitions>("jira_transitions", { key, projectId: projectId ?? null }),
  /** On Jira as the user: one POST, never retried. */
  jiraComment: (key: string, body: string, projectId?: string | null) =>
    call<JiraCommentResult>("jira_comment", { key, body, projectId: projectId ?? null }),
  /** Rendered as posted comments are; no request. */
  jiraCommentPreview: (body: string) => call<string>("jira_comment_preview", { body }),
  /** Through transition `id` with the Jira site of `projectId`; `to` is the target status's name. */
  jiraTransition: (key: string, id: string, projectId: string | null, to: string | null) =>
    call<JiraTransitions>("jira_transition", { key, id, projectId, to }),
  /* The fs commands' last `root` is what `path` is relative to: absent, the project; `aiWorkspace`, the AI
     workspace outside it, usable only when `aiwsStatus` says `ok` (`notWritable`: reading only). */
  /** `""` = the root; without the excluded entries. */
  fsListDir: (id: string, path: string, root?: RootKind) =>
    call<DirListing>("fs_list_dir", { id, path, root }),
  /**
   * `asText`: an SVG is read as text; other files ignore it. `knownSha256`: when the file is still that version,
   * the text comes back empty with the same baseline.
   */
  fsReadFile: (id: string, path: string, asText = false, root?: RootKind, knownSha256?: string) =>
    call<FileContent>("fs_read_file", { id, path, asText, root, knownSha256 }),
  fsReadImage: (id: string, path: string, root?: RootKind) =>
    call<ArrayBuffer>("fs_read_image", { id, path, root }),
  fsStat: (id: string, path: string, root?: RootKind) =>
    call<FileStat>("fs_stat", { id, path, root }),
  /**
   * With `expected` (the baseline) and without `force`, a file changed on disk is not overwritten: the outcome is
   * a conflict. `noBackup`: the one save the user confirmed after the backup failed.
   */
  fsWriteFile: (
    id: string,
    path: string,
    content: string,
    { expected, force = false, root, noBackup }: FileWrite,
  ) => call<WriteOutcome>("fs_write_file", { id, path, content, expected, force, root, noBackup }),
  /** The new entry's path. */
  fsCreateFile: (id: string, path: string, name: string, root?: RootKind) =>
    call<string>("fs_create_file", { id, path, name, root }),
  fsCreateDir: (id: string, path: string, name: string, root?: RootKind) =>
    call<string>("fs_create_dir", { id, path, name, root }),
  /** Creates the files where missing, only in an AI workspace that exists; else null. */
  worklogEnsure: (id: string) => call<WorklogInfo | null>("worklog_ensure", { id }),
  /**
   * The line for "Read the worklog", named from the AI workspace effective now. `cwd` as `ptySpawn` reported it.
   * Rejects with the reason when there is none.
   */
  worklogResumeLine: (id: string, cwd: string | null) =>
    call<string>("worklog_resume_line", { id, cwd }),
  /** Creates nothing. */
  aiwsStatus: (id: string) => call<AiwsStatus>("aiws_status", { id }),
  /** What installing the block into `text` would do. Pure: no file is read or written. */
  managedBlockPlan: (
    text: string,
    name: string,
    version: number,
    body: string,
    placement: BlockPlacement,
  ) => call<BlockPlan>("managed_block_plan", { text, name, version, body, placement }),
  /** `next` only where the text has no section of Kodare's. Pure. */
  kodareMdPlan: (id: string, text: string) => call<BlockPlan>("kodare_md_plan", { id, text }),
  /** Into the project's `.kodare/prompts/`. */
  kodareMdUpdateRender: (id: string, text: string) =>
    call<RenderedPrompt>("kodare_md_update_render", { id, text }),
  /** `next` only where that changes nothing but Kodare's own words. Pure. */
  agentMdPlan: (id: string, agent: AgentId, text: string) =>
    call<BlockPlan>("agent_md_plan", { id, agent, text }),
  /** For a block that may hold the user's text. */
  agentMdUpdateRender: (id: string, agent: AgentId, text: string) =>
    call<RenderedPrompt>("agent_md_update_render", { id, agent, text }),
  /** `path` as `aiwsStatus` returned it. Only `<aiws>/.kodare/owner.json` is rewritten. */
  aiwsTakeOwnership: (id: string, path: string) =>
    call<AiwsStatus>("aiws_take_ownership", { id, path }),
  /** The only way an AI workspace is created. Refused unless its state is `missing`. */
  aiwsCreate: (id: string, path: string) => call<AiwsStatus>("aiws_create", { id, path }),
  /** The folder is not touched. */
  aiwsDismissPrevious: (id: string, path: string) =>
    call<AiwsStatus>("aiws_dismiss_previous", { id, path }),
  /**
   * Creates folders and templates where missing in an `ok` AI workspace, never overwriting anything, and writes
   * its owner record.
   */
  aiwsInitStructure: (id: string, path: string) =>
    call<AiwsInitReport>("aiws_init_structure", { id, path }),
  /** Reads only. */
  aiwsRuleUpdates: (id: string) => call<RuleUpdate[]>("aiws_rule_updates", { id }),
  /** Into the project's `.kodare/prompts/`. */
  aiwsRuleUpdateRender: (id: string, path: string) =>
    call<RenderedPrompt>("aiws_rule_update_render", { id, path }),
  /** Newest first. */
  fsBackups: (id: string, path: string, root?: RootKind) =>
    call<BackupInfo[]>("fs_backups", { id, path, root }),
  /** `path` need not exist yet. */
  fsEditorConfig: (id: string, path: string, root?: RootKind) =>
    call<EditorConfig>("fs_editorconfig", { id, path, root }),
  fsBackupRead: (id: string, path: string, name: string, root?: RootKind) =>
    call<string>("fs_backup_read", { id, path, name, root }),
  /** Only while `documents.keepDrafts` is on. */
  draftsWrite: (id: string, draft: Draft) => call<void>("drafts_write", { id, draft }),
  /** Oldest first. */
  draftsList: (id: string) => call<Draft[]>("drafts_list", { id }),
  draftsDelete: (id: string, key: string) => call<void>("drafts_delete", { id, key }),
  /** Every project's: the setting was turned off. */
  draftsClear: () => call<void>("drafts_clear"),
  /** The previous run's end and this page's predecessor's are each told once per run. */
  runStatus: () => call<RunStatus>("run_status"),
  /** They are not kept as drafts: the next start says so. */
  runUnsavedLost: (count: number) => call<void>("run_unsaved_lost", { count }),
  /** `kodare-page://localhost/<token>`: the prefix of the project's pages in the rendered HTML view. */
  pageToken: (id: string) => call<string>("page_token", { id }),
  /** In the system's default application. */
  pageOpenExternal: (id: string, path: string) => call<void>("page_open_external", { id, path }),
  fsRename: (id: string, path: string, newName: string, root?: RootKind) =>
    call<string>("fs_rename", { id, path, newName, root }),
  /** `toRoot` absent: the project. Between the project and the AI workspace outside it: refused with `Invalid`. */
  fsMove: (id: string, path: string, toDir: string, root?: RootKind, toRoot?: RootKind) =>
    call<string>("fs_move", { id, path, toDir, root, toRoot }),
  fsCopy: (id: string, path: string, toDir: string, root?: RootKind, toRoot?: RootKind) =>
    call<Copied>("fs_copy", { id, path, toDir, root, toRoot }),
  fsDuplicate: (id: string, path: string, root?: RootKind) =>
    call<Copied>("fs_duplicate", { id, path, root }),
  /** Moves to the desktop trash; never deletes. */
  fsTrash: (id: string, path: string, root?: RootKind) =>
    call<void>("fs_trash", { id, path, root }),
  /** Those in `.kodare/pictures/`. */
  picturesList: (id: string) => call<PictureList>("pictures_list", { id }),
  picturesKeep: (id: string, path: string, keep: boolean) =>
    call<void>("pictures_keep", { id, path, keep }),
  /** `savedAt`: of the picture the user saw; null takes the verdict back. Its version. */
  picturesReview: (
    id: string,
    path: string,
    savedAt: number,
    verdict: PictureVerdict | null,
    comment: string,
  ) => call<number | null>("pictures_review", { id, path, savedAt, verdict, comment }),
  /** Saves the clipboard's picture there; its path. */
  picturesPaste: (id: string) => call<string>("pictures_paste", { id }),
  /**
   * Of the whole screen; null: the user said no to the desktop's question. The window comes to the front, also when it is
   * refused because `id`, the project, is null.
   */
  screenshotTake: (id: string | null) => call<string | null>("screenshot_take", { id }),
  /** Moves those older than the settings say to the trash; resolves to how many. */
  picturesSweep: (id: string) => call<number>("pictures_sweep", { id }),
  /** Breadth-first, following the Explorer filter; not the AI workspace outside the project. */
  fsListFiles: (id: string) => call<FileList>("fs_list_files", { id }),
  /**
   * Cancels the project's previous search; returns its id. A regular expression that is none, or that matches an empty
   * string, is refused with `Invalid`. `scope`: the wire path of the folder searched ("": the whole project); a link
   * is refused.
   */
  searchStart: (
    id: string,
    query: SearchQuery,
    handlers: SearchHandlers,
    scope = "",
    unsaved: UnsavedText[] = [],
  ) =>
    call<string>("search_start", {
      id,
      query,
      scope,
      unsaved,
      onHits: channel((m) => routeSearchMessage(m, handlers)),
    }),
  searchCancel: (searchId: string) => call<void>("search_cancel", { searchId }),
  watchListen: (onChange: (batch: WatchBatch) => void) =>
    call<void>("watch_listen", { onChange: channel(onChange) }),
  /**
   * Replaces the project's watch set; resolves to how many folders could not be watched (a system limit).
   * `aiWorkspace` has a set of its own.
   */
  watchSet: (id: string, dirs: string[], files: string[], root?: RootKind) =>
    call<number>("watch_set", { id, dirs, files, root }),
  decisionsListen: (onChange: (update: DecisionsUpdate) => void) =>
    call<void>("decisions_listen", { onChange: channel(onChange) }),
  /** `fresh`: derived from the folder now instead of the latest derivation. */
  decisionsList: (id: string, fresh?: boolean) =>
    call<DecisionsSummary>("decisions_list", { id, fresh: fresh || undefined }),
  /** `NotFound` when there is none, `Unavailable` when the folder cannot be read. */
  decisionShow: (id: string, decisionId: string) =>
    call<DecisionDetail>("decision_show", { id, decisionId }),
  decisionsArchived: (id: string) => call<DecisionsSummary>("decisions_archived", { id }),
  tasksListen: (onChange: (update: TasksUpdate) => void) =>
    call<void>("tasks_listen", { onChange: channel(onChange) }),
  /** `fresh`: derived from the folder now. */
  tasksList: (id: string, fresh?: boolean) =>
    call<TasksSummary>("tasks_list", { id, fresh: fresh || undefined }),
  taskShow: (id: string, taskId: string) => call<TaskDetail>("task_show", { id, taskId }),
  /** `Changed` when the file is no longer the version the edit started from (`expectedSha256`); nothing written. */
  taskUpdate: (id: string, taskId: string, expectedSha256: string, fields: TaskFields) =>
    call<TaskDetail>("task_update", { id, taskId, expectedSha256, fields }),
  /** `reason` is needed for `blocked`. */
  taskSetStatus: (id: string, taskId: string, status: TaskStatus, reason?: string) =>
    call<TaskDetail>("task_set_status", { id, taskId, status, reason }),
  /** Only `backlog.yaml` is written. */
  taskReorder: (id: string, taskId: string, position: TaskPosition) =>
    call<TasksSummary>("task_reorder", { id, taskId, position }),
  taskComment: (id: string, taskId: string, text: string) =>
    call<TaskDetail>("task_comment", { id, taskId, text }),
  /** To in progress with the comment, in one write; then the main window tells Claude Code. */
  taskSendBack: (id: string, taskId: string, comment: string) =>
    call<SentBack>("task_send_back", { id, taskId, comment }),
  /** Assigned to Claude, at the bottom of the backlog (`top`: at the top). */
  taskCreate: (id: string, title: string) => call<TaskDetail>("task_create", { id, title }),
  /** Refused unless done; with `undo` an archived task moves back. */
  taskArchive: (id: string, taskId: string, undo?: boolean) =>
    call<TasksSummary>("task_archive", { id, taskId, undo }),
  /** Its ID is never used again. `Changed` when the file is no longer the version confirmed. */
  taskDelete: (id: string, taskId: string, expectedSha256?: string) =>
    call<TasksSummary>("task_delete", { id, taskId, expectedSha256 }),
  /** Newest change first. */
  tasksArchived: (id: string) => call<TaskEntry[]>("tasks_archived", { id }),
  dropListen: (onDrop: (m: DropMessage) => void) =>
    call<void>("drop_listen", { onDrop: channel(onDrop) }),
  /** The backend knows the sources: outside paths never reach the page. */
  fsImportDrop: (id: string, token: string, toDir: string, root?: RootKind) =>
    call<ImportResult>("fs_import_drop", { id, token, toDir, root }),
  /** A drop that missed the tree. */
  dropDiscard: (token: string) => call<void>("drop_discard", { token }),
  revealInFileManager: (id: string, path: string, root?: RootKind) =>
    call<void>("reveal_in_file_manager", { id, path, root }),
  /** Into the idle lower terminal; `Unavailable` when it is busy. */
  terminalCd: (id: string, path: string) => call<void>("terminal_cd", { id, path }),
  /** http(s) and mailto only. */
  openUrl: (url: string) => call<void>("open_url", { url }),
  /** Redacted in the backend. */
  diagnosticsLog: (message: string) => call<void>("diagnostics_log", { message }),
  /** Redacted; `version` is the window's build line. */
  diagnosticsReport: (version: string) => call<string>("diagnostics_report", { version }),
  /**
   * A first answer, or a correction as a new version, only after the user confirmed it. `expected` is what the
   * form was opened with; anything else on disk refuses with nothing written. Never retried.
   */
  decisionAnswer: (
    id: string,
    decisionId: string,
    form: DecisionAnswerForm,
    expected: DecisionAnswerExpected,
  ) => call<DecisionAnswerOutcome>("decision_answer", { id, decisionId, form, expected }),
  inboxOpen: (projectId: string | null, decisionId: string | null = null) =>
    call<void>("inbox_open", { projectId, decisionId }),
  /** The Decision Inbox window's unsent answers (at once and on change) and its file links. */
  mainWindowListen: (onEvent: (event: MainWindowEvent) => void) =>
    call<void>("main_window_listen", { onEvent: channel(onEvent) }),
  /** In tab order. */
  projectsSync: (projects: SideProject[], active: string | null) =>
    call<void>("projects_sync", { projects, active }),
  /** The current ones at once. */
  inboxListen: (onChange: (snapshot: InboxSnapshot) => void) =>
    call<void>("inbox_listen", { onChange: channel(onChange) }),
  inboxOptionsSet: (alwaysOnTop: boolean) => call<void>("inbox_options_set", { alwaysOnTop }),
  /** With half-written text not known to be kept the backend asks the page first. */
  inboxClose: () => call<void>("inbox_close"),
  /** The whole list. */
  inboxDrafts: (drafts: InboxDraft[]) => call<void>("inbox_drafts", { drafts }),
  /** Shown while no Kodare window is focused; true when sent. */
  decisionDesktopNotify: (note: DesktopNote) => call<boolean>("decision_desktop_notify", { note }),
  /** In the main window's Documents. */
  inboxOpenFile: (projectId: string, path: string, line: number | null) =>
    call<void>("inbox_open_file", { projectId, path, line }),
  /** It follows the projects `projectsSync` reports. */
  tasksWindowOpen: (projectId: string | null) => call<void>("tasks_window_open", { projectId }),
  /** The current ones at once. */
  tasksWindowListen: (onChange: (snapshot: TasksWindowSnapshot) => void) =>
    call<void>("tasks_window_listen", { onChange: channel(onChange) }),
  tasksWindowOptionsSet: (alwaysOnTop: boolean) =>
    call<void>("tasks_window_options_set", { alwaysOnTop }),
  tasksWindowClose: () => call<void>("tasks_window_close"),
  /** The whole list. */
  tasksWindowEdited: (edits: TaskEditRef[]) => call<void>("tasks_window_edited", { edits }),
  /** In the main window. */
  tasksWindowOpenTask: (projectId: string, taskId: string) =>
    call<void>("tasks_window_open_task", { projectId, taskId }),
  documentsWindowOpen: () => call<void>("documents_window_open"),
  /** Opens the window if needed; `focus` brings it to the front. Null: only for a page that listens now, and the window
   * stays as it is, also closed or minimized. */
  documentsWindowSend: (projectId: string, body: unknown, focus: boolean | null) =>
    call<void>("documents_window_send", { projectId, body, focus }),
  /** The whole list. */
  documentsWindowPanelTabs: (projectId: string, ids: string[]) =>
    call<void>("documents_window_panel_tabs", { projectId, ids }),
  /** Its tabs at once. */
  documentsWindowMainListen: (onEvent: (event: DocumentsMainEvent) => void) =>
    call<void>("documents_window_main_listen", { onEvent: channel(onEvent) }),
  /** Before projects or Kodare close: the unsaved documents of `projectIds` are handed back. */
  documentsWindowReturn: (projectIds: string[]) =>
    call<unknown[]>("documents_window_return", { projectIds }),
  documentsWindowListen: (onEvent: (event: DocumentsWindowEvent) => void) =>
    call<void>("documents_window_listen", { onEvent: channel(onEvent) }),
  /** The main window watches this window's open files. */
  documentsWindowWatchListen: (onChange: (batch: WatchBatch) => void) =>
    call<void>("documents_window_watch_listen", { onChange: channel(onChange) }),
  /** The whole list. */
  documentsWindowTabs: (projectId: string, tabs: WindowTab[]) =>
    call<void>("documents_window_tabs", { projectId, tabs }),
  documentsWindowToMain: (projectId: string, body: unknown, focus: boolean) =>
    call<void>("documents_window_to_main", { projectId, body, focus }),
  /** The answer to hand-back `seq`; false when nobody waits for it any more (the window keeps the documents). */
  documentsWindowReturned: (seq: number, docs: unknown[]) =>
    call<boolean>("documents_window_returned", { seq, docs }),
  documentsWindowOptionsSet: (alwaysOnTop: boolean) =>
    call<void>("documents_window_options_set", { alwaysOnTop }),
  /** With unsaved documents the page asked first. */
  documentsWindowClose: () => call<void>("documents_window_close"),
  /** Of the calling window, at once: without it the backend asks natively after a few seconds. */
  sideWindowCloseHeard: () => call<void>("side_window_close_heard"),
  /** What the calling window holds half-written: the whole list, on every change. */
  sideWindowForms: (drafts: FormDraft[]) => call<void>("side_window_forms", { drafts }),
  /** The answer to `keepAsked`. */
  sideWindowKept: (seq: number, kept: boolean) => call<void>("side_window_kept", { seq, kept }),
  /** Those of the Decision Inbox and Tasks windows that have written what they hold of the project. */
  sideWindowsKeep: (projectId: string, discard: boolean) =>
    call<FormWindow[]>("side_windows_keep", { projectId, discard }),
  sideWindowsKeepDrafts: (on: boolean) => call<void>("side_windows_keep_drafts", { on }),
};

/** Injected, so state logic can be tested without Tauri. */
export type Ipc = typeof tauriIpc;
