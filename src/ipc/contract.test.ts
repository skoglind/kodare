// IPC contract (review F-T-M1-05-05): the JSON the Rust backend produces (src/ipc/contract.sample.json, generated
// and checked by src-tauri/tests/ipc_contract.rs) must have exactly the keys and value types the TypeScript types
// declare. The references below are typed with `satisfies`, so tsc rejects missing or extra keys on the TS side;
// this test then compares their shape with the backend sample.
import { describe, expect, it } from "vitest";
import sample from "./contract.sample.json";
import { KINDS } from "./errors";
import type {
  BlockPlan,
  BlockState,
  RootKind,
  TextEncoding,
  WatchBatch,
  DecisionDetail,
  DecisionsSummary,
  DecisionsUpdate,
  TaskAssignee,
  TaskDetail,
  TaskFileProblem,
  TaskLogEntry,
  TaskStatus,
  TasksSummary,
  TasksUpdate,
  ActivityView,
  ChangelogView,
  CommitDetail,
  CommitDiff,
  StatuslineStatus,
  InitPromptStatus,
  RenderedPrompt,
  UsageSnapshot,
  GitLog,
  AgentsList,
  AppSession,
  ClaudeInfo,
  ClaudeTest,
  GitStatus,
  TokenStatus,
  JiraSearch,
  JiraTest,
  JiraIssueResult,
  JiraCommentsResult,
  FileBlame,
  WorktreeList,
  GithubInbox,
  GithubRepos,
  PullRequestResult,
  GithubMarkRead,
  GithubWrite,
  JiraCommentResult,
  JiraTransitions,
  AppStateLoaded,
  RecentProject,
  InboxMainEvent,
  DocumentsWindowEvent,
  DocumentsMainEvent,
  InboxSnapshot,
  TasksWindowSnapshot,
  DirListing,
  ExitMessage,
  FileContent,
  Baseline,
  DropMessage,
  FileList,
  FileStat,
  EditorConfig,
  ImportResult,
  SearchMessage,
  WriteOutcome,
  OpenResult,
  SessionStatus,
  SettingsLoaded,
  SettingsFileKind,
  SettingsFiles,
  GitignoreStatus,
  SpawnResult,
  WorklogInfo,
  AiwsHeldBy,
  AiwsOwner,
  AiwsSource,
  AiwsState,
  AiwsStatus,
  AiwsInitKept,
  AiwsInitReport,
  BackupInfo,
  Draft,
  RunStatus,
  ProjectTrust,
  GateStatus,
  AiToolStatus,
  DecisionAnswerOutcome,
  DecisionAutoLevel,
  DecisionIneligibleReason,
  Theme,
  CursorStyle,
  Look,
  TextMode,
  IndentWith,
  ThemePreference,
  DecisionPausedProposal,
  DecisionAutoSettings,
  InstallKind,
  UpdateCheck,
} from "./types";

const openResult = {
  id: "",
  root: "",
  name: "",
  projectId: "",
  persistent: true,
  alreadyOpen: false,
  state: {
    layout: {
      explorerWidth: 0,
      documentsWidth: 0,
      terminalSplit: 0,
      explorerVisible: true,
      documentsVisible: true,
      zoomedTerminal: "personal",
    },
    explorer: { expanded: [""], showExcluded: false, aiwsExpanded: [""] },
    documents: {
      tabs: [
        {
          path: "",
          mode: "",
          scrollTop: 0,
          preview: true,
          tree: { all: false, flip: [""], top: 0 },
          view: "",
          root: "aiWorkspace",
        },
      ],
      active: 0,
    },
    terminals: { claude: { cwd: "" }, personal: { cwd: "" } },
    quickOpen: { recents: [""] },
    workspace: { tab: "", collapsed: [""], activityShown: "" },
    settingsView: { advanced: [""] },
  },
  notices: [""],
} satisfies OpenResult;

const appStateLoaded = {
  state: {
    version: 1,
    projects: [""],
    active: 0,
    window: { width: 0, height: 0, maximized: false, fullscreen: false },
    recent: [""],
    inbox: {
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      monitor: "",
      maximized: false,
      open: false,
      reopen: false,
      alwaysOnTop: false,
    },
    tasksWindow: {
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      monitor: "",
      maximized: false,
      open: false,
      reopen: false,
      alwaysOnTop: false,
    },
    documentsWindow: {
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      monitor: "",
      maximized: false,
      open: false,
      reopen: false,
      alwaysOnTop: false,
    },
    documentsTerminal: { visible: false, split: 0 },
    guideSeen: false,
  },
  notices: [""],
  homes: [""],
} satisfies AppStateLoaded;
const recentProjects = [{ root: "", exists: false }] satisfies RecentProject[];

// The Decision Inbox window's channel (T-M7-06).
const inboxSnapshot = {
  projects: [{ id: "", name: "", root: "" }],
  active: "",
  request: { seq: 0, projectId: "", root: "", decisionId: "" },
  alwaysOnTop: false,
  reopenAtStart: false,
  closeAsked: 0,
} satisfies InboxSnapshot;

// The main window's Inbox channel (T-M7-07).
const inboxMainDrafts = {
  kind: "drafts",
  drafts: [{ projectId: "", decisionId: "", title: "" }],
} satisfies InboxMainEvent;
const inboxMainOpenDecision = {
  kind: "openDecision",
  projectId: "",
  decisionId: "",
} satisfies InboxMainEvent;
const inboxMainShowProject = {
  kind: "showProject",
  projectId: "",
} satisfies InboxMainEvent;
// A card of the Tasks window (T-TASK-e).
const inboxMainOpenTask = {
  kind: "openTask",
  projectId: "",
  taskId: "",
} satisfies InboxMainEvent;
// The Tasks window's channel (T-TASK-e).
const tasksWindowSnapshot = {
  projects: [{ id: "", name: "", root: "" }],
  active: "",
  request: { seq: 0, projectId: "", root: "" },
  alwaysOnTop: false,
  reopenAtStart: false,
} satisfies TasksWindowSnapshot;
// The Documents window's channel and the main window's side of it (TASK-000090).
const documentsWindowState = {
  kind: "state",
  projects: [{ id: "", name: "", root: "" }],
  active: "",
  panelTabs: { "session-1": [""] },
  alwaysOnTop: false,
  reopenAtStart: false,
  closeAsked: 0,
  terminal: { visible: false, split: 0 },
} satisfies DocumentsWindowEvent;
const documentsWindowMessage = {
  kind: "message",
  projectId: "",
  body: { kind: "", id: "" },
} satisfies DocumentsWindowEvent;
const documentsWindowReturn = {
  kind: "return",
  seq: 0,
  projectIds: [""],
} satisfies DocumentsWindowEvent;
const documentsMainTabs = {
  kind: "tabs",
  projectId: "",
  tabs: [{ id: "", path: "", root: "aiWorkspace", unsaved: false }],
} satisfies DocumentsMainEvent;
const documentsMainMessage = {
  kind: "message",
  projectId: "",
  body: { kind: "", id: "" },
} satisfies DocumentsMainEvent;
const inboxMainOpenFile = {
  kind: "openFile",
  projectId: "",
  path: "",
  line: 0,
} satisfies InboxMainEvent;

const appSession = { projects: [""], active: 0, recent: [""] } satisfies AppSession;

const backupInfo: BackupInfo = { name: "1.bak", timeMs: 1, size: 1 };

const draft: Draft = {
  key: "file:project:a.md",
  kind: "file",
  path: "a.md",
  root: "project",
  title: "a.md",
  text: "t",
  baseline: { mtimeNs: "1", size: 1, sha256: "a" },
  savedMs: 1,
};
const draftKinds: Draft["kind"][] = ["file", "untitled"];

const runStatus: RunStatus = {
  previous: { end: "sessionEnd", startedMs: 1, version: "1", lostUnsaved: 2 },
  pageEnd: { reason: "crashed", atMs: 1 },
  draftsOffered: true,
};
const previousEnds: NonNullable<RunStatus["previous"]>["end"][] = ["unclean", "sessionEnd"];

const blockPlan: BlockPlan = {
  state: { kind: "updateAvailable", installed: 1 },
  next: "",
  refused: null,
};
const blockPlanRefused: BlockPlan = {
  state: { kind: "userModified", installed: 1 },
  next: null,
  refused: "",
};
const blockKinds: BlockState["kind"][] = [
  "notInstalled",
  "upToDate",
  "updateAvailable",
  "userModified",
  "newer",
  "malformed",
  "duplicate",
];

const worklogInfo: WorklogInfo = {
  root: "aiWorkspace",
  dir: "worklog",
  created: ["worklog/README.md"],
  promptDir: "/a/worklog",
};

const aiwsStatus = {
  configured: "",
  source: "project",
  path: "",
  wirePath: "",
  homePath: "",
  insideRoot: false,
  state: "notWritable",
  needsConfirmation: true,
  caution: "",
  owner: { kind: "other", projectId: "", projectRoot: "", name: "" },
  previous: { path: "", state: "ok", entries: 0 },
  heldBy: { projectRoot: "", name: "", pid: 0, thisProject: false },
} satisfies AiwsStatus;

// T-M5-09 (M5 review): every state and source, in the backend's order, and a holder whose record is unknown.
const aiwsStates: AiwsState[] = [
  "ok",
  "missing",
  "notADirectory",
  "inaccessible",
  "notWritable",
  "unconfirmed",
  "refused",
];
const aiwsSources: AiwsSource[] = ["project", "global", "builtin"];
const aiwsHeldByUnknown = {
  projectRoot: null,
  name: null,
  pid: null,
  thisProject: true,
} satisfies AiwsHeldBy;

// T-M5-03: every owner outcome, in the backend's order.
const aiwsOwners: AiwsOwner[] = [
  { kind: "none" },
  { kind: "self" },
  { kind: "moved", previousRoot: "" },
  { kind: "other", projectId: "", projectRoot: "", name: "" },
  { kind: "unreadable", reason: "" },
];

// T-M5-05: what "Initialize structure" did, with every reason a path was left alone, in the backend's order.
const aiwsInitKept: AiwsInitKept[] = ["differs", "link", "notAFile", "notAFolder", "unreadable"];
const aiwsInitReport = {
  root: "project",
  createdDirs: [""],
  createdFiles: [""],
  existing: [""],
  userFiles: [{ path: "", reason: "differs" }],
  newerAvailable: [{ path: "", onDisk: 0, bundled: 0 }],
} satisfies AiwsInitReport;

// T-M5-02 (D-114): the `root` argument's values, and a change batch under the AI workspace.
const rootKinds: RootKind[] = ["project", "aiWorkspace"];
const watchBatch = {
  projects: [{ id: "", root: "aiWorkspace", paths: [""] }],
  globalSettings: false,
  rescan: false,
} satisfies WatchBatch;

// T-M6-06: `decision_show` (a superseded decision with answer, proposal and closure), `decisions_list` and
// `decisions_listen`'s update.
const problem = { code: "too_large", path: "", message: "", line: 0, column: 0 };
const questionAnswer = { question_id: "", other_text: "" };
const decisionDetail = {
  revision: 0,
  id: "",
  status: "superseded",
  was: "answered",
  file: "",
  sha256: "",
  title: "",
  category: "product",
  priority: "normal",
  createdAt: "",
  requiresHuman: false,
  blockedTasks: [],
  unansweredRequired: 0,
  activeVersion: 0,
  answers: [
    {
      version: 0,
      file: "",
      sha256: "",
      state: "active",
      answeredBy: "claude_auto",
      answeredAt: "",
      problems: [problem],
      reasons: [],
      answer: {
        schema_version: 0,
        decision_id: "",
        decision_sha256: "",
        answered_at: "",
        answer_version: 0,
        answered_by: "claude_auto",
        proposal_sha256: "",
        countdown_seconds: 0,
        answers: [questionAnswer],
      },
    },
  ],
  proposal: {
    file: "",
    sha256: "",
    state: "accepted",
    problems: [],
    reasons: [],
    proposal: {
      schema_version: 0,
      decision_id: "",
      decision_sha256: "",
      proposed_at: "",
      answers: [questionAnswer],
      rationale: "",
    },
  },
  closure: {
    file: "",
    sha256: "",
    applied: true,
    problems: [],
    reasons: [],
    closure: {
      schema_version: 0,
      decision_id: "",
      decision_sha256: "",
      closed_at: "",
      status: "superseded",
      superseded_by: "",
      reason: "",
    },
  },
  // T-INV-50: Claude's used mark, and the archived flag.
  used: {
    file: "",
    sha256: "",
    current: true,
    answerVersion: 0,
    problems: [],
    reasons: [],
    used: {
      schema_version: 0,
      decision_id: "",
      decision_sha256: "",
      answer_sha256: "",
      used_at: "",
      note: "",
    },
  },
  archived: true,
  supersededBy: [""],
  supersedes: [],
  related: [],
  referencedBy: [],
  reasons: [],
  warnings: [],
  editedAfterSeen: false,
  firstSeen: "",
  lastEventAt: "",
  decision: {
    schema_version: 0,
    id: "",
    created_at: "",
    title: "",
    category: "product",
    priority: "normal",
    blocking: [],
    context: {
      description: "",
      why_human_input: "",
      impact: "",
      files: [{ path: "", line: 0, note: "" }],
    },
    questions: [
      {
        id: "",
        header: "",
        prompt: "",
        required: true,
        type: "single",
        options: [{ id: "", label: "", preview: { kind: "markdown", content: "" } }],
        allow_other: true,
      },
    ],
    recommendation: [{ question_id: "", option_ids: [""], rationale: "" }],
    supersedes: [],
    related: [],
    requires_human: false,
  },
  provenance: [{ version: 0, provenance: "kodare", recordedAt: "" }],
  missingFiles: [""],
  recordedAnswersLost: [{ version: 0, file: "", recordedAt: "", changed: false }],
  files: [
    {
      name: "",
      decisionId: "",
      kind: "answer",
      version: 0,
      status: "active",
      sha256: "",
      problems: [problem],
      reasons: [],
      detail: "",
    },
  ],
} satisfies DecisionDetail;
const decisionsSummary = {
  revision: 0,
  unavailable: null,
  counts: {
    pending: 0,
    blocking: 0,
    answered: 0,
    superseded: 0,
    withdrawn: 0,
    invalid: 0,
    incomplete: 0,
    archived: 0,
  },
  entries: [
    {
      id: "",
      status: "withdrawn",
      was: "answered",
      sha256: "",
      title: "",
      category: "data_model",
      priority: "blocking",
      createdAt: "",
      requiresHuman: true,
      blockedTasks: [""],
      unansweredRequired: 0,
      activeVersion: 0,
      versions: 0,
      answeredBy: "claude_auto",
      provenance: "external",
      proposal: "not_used",
      editedAfterSeen: false,
      firstSeen: "",
      lastEventAt: "",
      reasons: ["decision_edited"],
      warnings: 0,
      recordedAnswersLost: 0,
      used: true,
      archived: true,
    },
  ],
} satisfies DecisionsSummary;
const decisionsUnavailable = {
  revision: 0,
  unavailable: { reason: "noFolder", detail: "" },
  counts: decisionsSummary.counts,
  entries: [],
} satisfies DecisionsSummary;
const decisionsUpdate = { id: "", summary: decisionsSummary } satisfies DecisionsUpdate;

// T-TASK-c: `task_show`, `tasks_list` and `tasks_listen`'s update; the status, assignee and file-status values.
const taskStatuses: TaskStatus[] = ["todo", "in_progress", "in_review", "blocked", "done"];
const taskAssignees: TaskAssignee[] = ["claude", "user", "none"];
const taskFileStatuses: TaskFileProblem["status"][] = ["invalid", "incomplete", "unreadable"];
const taskLog = { at: "", by: "", text: "" } satisfies TaskLogEntry;
const taskDetail = {
  revision: 0,
  archived: false,
  file: "",
  sha256: "",
  schemaVersion: 0,
  id: "",
  title: "",
  status: "blocked",
  createdAt: "",
  updatedAt: "",
  createdBy: "user",
  assignee: "claude",
  labels: [""],
  blockedReason: "",
  blockedFrom: "in_progress",
  refs: [""],
  description: "",
  doneWhen: "",
  sections: [{ heading: "", text: "" }],
  log: [taskLog],
} satisfies TaskDetail;
const tasksSummary = {
  revision: 0,
  unavailable: null,
  counts: {
    todo: 0,
    inProgress: 0,
    inReview: 0,
    blocked: 0,
    done: 0,
    invalid: 0,
    incomplete: 0,
    archived: 0,
  },
  entries: [
    {
      id: "",
      title: "",
      status: "blocked",
      assignee: "claude",
      labels: [""],
      blockedReason: "",
      refs: [""],
      createdBy: "user",
      createdAt: "",
      updatedAt: "",
      lastLog: taskLog,
      rank: 0,
      sha256: "",
    },
  ],
  files: [{ name: "", status: "invalid", problems: [problem], detail: "" }],
  backlogProblems: [problem],
} satisfies TasksSummary;
const tasksUnavailable = {
  revision: 0,
  unavailable: { reason: "noFolder", detail: null },
  counts: tasksSummary.counts,
  entries: [],
  files: [],
  backlogProblems: [],
} satisfies TasksSummary;
const tasksUpdate = { id: "", summary: tasksSummary } satisfies TasksUpdate;

const settingsLoaded = {
  settings: {
    terminal: {
      fontSize: 0,
      scrollback: 0,
      shell: "",
      prompt: "> ",
      focusReturn: true,
      fontFamily: "",
      cursorStyle: "block",
      cursorBlink: true,
    },
    explorer: { exclude: [""], showExcluded: false, showKodareFolder: false },
    search: { includeIgnored: false },
    aiWorkspace: { defaultDirectory: "", projectDirectory: "" },
    claude: {
      autoStart: true,
      autoInstall: true,
      path: "",
      args: [""],
      argsEditable: true,
      resumeFromWorklog: true,
      pollSeconds: 0,
      pollUnfocusedSeconds: 0,
      notifyWaiting: false,
      followTheme: true,
      models: [""],
      efforts: [""],
    },
    workspace: {
      widgets: [{ id: "git", visible: true }],
      agents: { max: 0, showCompleted: false },
      github: { notifications: true, showOwner: true, repos: null },
    },
    jira: {
      url: "",
      email: "",
      statusCategories: [""],
      projects: [""],
      refreshMinutes: 0,
      jql: null,
    },
    keyboard: { shortcuts: { toggleExplorer: "" } },
    documents: {
      keepDrafts: false,
      fontFamily: "",
      fontSize: 0,
      defaultMode: "view",
      indentWith: "auto",
      tabWidth: 0,
      inlineBlame: false,
      scrollPastEnd: false,
      minimap: false,
      openIn: "panel",
    },
    appearance: { theme: "dark", zoom: 0 },
    updates: { check: false },
    integration: { autoInstall: false },
    rendering: { safe: false },
    decisions: { archiveAfterDays: 30, tellClaude: true },
    tasks: { archiveAfterDays: 30 },
  },
  notices: [""],
  globalVersion: "",
  projectVersion: "",
  shared: {
    sources: { "aiWorkspace.directory": "local", "jira.url": "shared" },
    movable: ["aiWorkspace.directory"],
    exclude: [""],
    documents: { indentWith: "tabs", tabWidth: null },
    gitignore: { state: "offer", current: "", proposed: "" },
    layout: { items: [{ name: "", folder: true, shared: true }], current: "", problem: null },
  },
} satisfies SettingsLoaded;
const gitignoreShared = { state: "shared" } satisfies GitignoreStatus;
const gitignoreUnavailable = { state: "unavailable", reason: "" } satisfies GitignoreStatus;

const error = { kind: "", message: "" };

const gitStatus = {
  kind: "repository",
  branch: "",
  head: "",
  upstream: "",
  ahead: 0,
  behind: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  paths: [{ display: "", path: "", state: "staged", code: "", from: "" }],
  more: 0,
  lastCommit: { hash: "", subject: "", author: "", time: 0 },
  operation: "cherry-pick",
  unpushed: [{ hash: "", subject: "", author: "", time: 0 }],
  stashes: [{ hash: "", subject: "", author: "", time: 0 }],
  moreStashes: true,
  slow: true,
  untrackedSkipped: true,
} satisfies GitStatus;
const gitNotRepository = { kind: "notRepository" } satisfies GitStatus;
const claudeInfo = {
  discovery: { kind: "found", path: "", source: "installer" },
  version: "",
  problem: "",
} satisfies ClaudeInfo;
const claudeNotFound = { kind: "notFound", configured: "" } satisfies ClaudeInfo["discovery"];
const claudeTest = { ok: true, message: "" } satisfies ClaudeTest;
const agentsList = {
  kind: "sessions",
  sessions: [
    {
      id: "",
      sessionId: "",
      pid: 0,
      cwd: "",
      kind: "",
      startedAt: 0,
      name: "",
      state: "",
      status: "",
      waitingFor: "",
      projects: [""],
      canonicalCwd: "",
    },
  ],
} satisfies AgentsList;
const agentsCliMissing = { kind: "cliMissing" } satisfies AgentsList;
const activityView = {
  events: [{ version: 0, ts: 0, source: "session", kind: "", data: { observed: true } }],
  skipped: 0,
  otherVersion: 0,
  git: {
    kind: "commits",
    commits: [{ hash: "", subject: "", author: "", time: 0 }],
    more: true,
    tag: "",
  },
  gitError: "",
  worklog: { root: "project", path: "" },
} satisfies ActivityView;
const gitLogNotRepository = { kind: "notRepository" } satisfies GitLog;
const usageSnapshot = {
  capturedAt: 0,
  sessionId: "",
  fiveHour: { usedPercentage: 0, resetsAt: 0 },
  sevenDay: null,
  model: "",
  effort: null,
  contextUsed: 0,
} satisfies UsageSnapshot;
const statuslineStatus = {
  path: "",
  note: "",
  backupDir: "",
  installed: true,
  otherPath: false,
  restores: "",
  recordMissing: false,
  current: "",
  proposed: "",
  version: "",
  problem: "",
} satisfies StatuslineStatus;
const initPromptStatus = {
  bundledVersion: 0,
  copyPath: "",
  customized: true,
  copyVersion: 0,
  newerBundled: true,
  problem: "",
} satisfies InitPromptStatus;
const renderedPrompt = {
  path: "",
  source: "copy",
  version: 0,
  unknown: [""],
} satisfies RenderedPrompt;
const changelogView = {
  git: {
    kind: "commits",
    commits: [{ hash: "", subject: "", author: "", time: 0 }],
    more: false,
    tag: "",
  },
  release: "",
  tags: [{ name: "", time: 0 }],
  github: "",
} satisfies ChangelogView;
const commitDetail = {
  kind: "commit",
  hash: "",
  message: "",
  author: "",
  email: "",
  time: 0,
  committer: "",
  commitTime: 0,
  parents: [""],
  files: [{ code: "", display: "", path: "", from: "", repoPath: "", repoFrom: "" }],
  more: false,
  github: "",
} satisfies CommitDetail;
const commitNotFound = { kind: "notFound" } satisfies CommitDetail;
const commitDiff = { kind: "diff", text: "", truncated: false } satisfies CommitDiff;
const commitDiffNotFound = { kind: "notFound" } satisfies CommitDiff;
const tokenKeyring = { kind: "keyring" } satisfies TokenStatus;
const jiraIssues = {
  kind: "issues",
  issues: [
    {
      key: "",
      summary: "",
      status: "",
      category: "",
      issueType: "",
      priority: "",
      updated: "",
      url: "",
    },
  ],
  truncated: false,
} satisfies JiraSearch;
const jiraFailed = {
  kind: "failed",
  error: { kind: "rejected", status: 0, message: "" },
  message: "",
} satisfies JiraSearch;
const jiraTestOk = { kind: "ok", displayName: "" } satisfies JiraTest;
const jiraTransitions = {
  kind: "transitions",
  transitions: [{ id: "", name: "", to: "", toCategory: "", requiredFields: [""] }],
} satisfies JiraTransitions;
const jiraTransitionNotMoved = {
  kind: "notMoved",
  message: "",
  status: "",
} satisfies JiraTransitions;
const jiraTransitionMoved = { kind: "movedAfterFailure", message: "" } satisfies JiraTransitions;
const jiraIssue = {
  kind: "issue",
  issue: {
    key: "",
    summary: "",
    status: "",
    category: "",
    description: "",
    url: "",
    issueType: "",
    priority: "",
    assignee: "",
    reporter: "",
    labels: [""],
    parent: { key: "", summary: "", status: "", category: "" },
    subtasks: [{ key: "", summary: "", status: "", category: "" }],
    links: [{ relation: "", issue: { key: "", summary: "", status: "", category: "" } }],
    attachments: [{ name: "", size: 0, url: "" }],
    due: "",
    created: "",
    updated: "",
    comments: [{ id: "", author: "", created: "", body: "" }],
    moreComments: false,
    commentsTotal: 0,
    commentsFailed: "",
  },
} satisfies JiraIssueResult;
const jiraComments = {
  kind: "comments",
  page: { comments: [{ id: "", author: "", created: "", body: "" }], total: 0, more: false },
} satisfies JiraCommentsResult;
const gitBlame = {
  kind: "blame",
  commits: [{ hash: "", author: "", time: 0, summary: "", uncommitted: false }],
  lines: [0],
} satisfies FileBlame;
const gitWorktrees = {
  kind: "worktrees",
  worktrees: [
    {
      path: "",
      branch: "",
      head: "",
      detached: false,
      bare: false,
      main: false,
      locked: "",
      prunable: null,
      current: false,
      inside: "",
      browsable: false,
    },
  ],
  limited: false,
} satisfies WorktreeList;
const prItem = {
  repo: "",
  number: 0,
  title: "",
  url: "",
  author: "",
  draft: false,
  updatedAt: "",
  pullRequest: false,
  unread: false,
  unreadThreads: [{ threadId: "", updatedAt: "" }],
};
const githubInbox = {
  kind: "items",
  repos: [""],
  reviewRequests: [prItem],
  totalReviewRequests: 0,
  mentions: [prItem],
  totalMentions: 0,
  mine: [prItem],
  totalMine: 0,
  moreNotifications: false,
  notifications: [
    {
      threadId: "",
      repo: "",
      title: "",
      subjectType: "",
      reason: "",
      updatedAt: "",
      prNumber: 0,
      url: "",
    },
  ],
} satisfies GithubInbox;
const prComment = { author: "", body: "", createdAt: "", url: "" };
const githubPr = {
  kind: "pullRequest",
  repo: "",
  number: 0,
  title: "",
  body: "",
  url: "",
  state: "",
  draft: false,
  author: "",
  headRef: "",
  baseRef: "",
  cloneUrl: "",
  sshUrl: "",
  inProject: true,
  reviews: [{ author: "", state: "", body: "", submittedAt: "", url: "" }],
  comments: [prComment],
  threads: [
    {
      id: "",
      resolved: false,
      outdated: false,
      path: "",
      line: 0,
      diffHunk: "",
      comments: [prComment],
      totalComments: 0,
    },
  ],
  totalReviews: 0,
  totalComments: 0,
  totalThreads: 0,
  id: "",
  headOid: "",
  reviewDecision: "",
  mergeable: "",
  checks: {
    rollup: "",
    checks: [{ name: "", state: "failed", outcome: "", url: "" }],
    total: 0,
  },
  commits: [{ oid: "", headline: "", author: "", committedAt: "" }],
  totalCommits: 0,
  files: [
    {
      path: "",
      previousPath: "",
      status: "",
      additions: 0,
      deletions: 0,
      patch: "",
      patchCut: false,
    },
  ],
  totalFiles: 0,
  additions: 0,
  deletions: 0,
  filesError: "",
} satisfies PullRequestResult;
const githubNoRepository = { kind: "noRepository" } satisfies GithubInbox;
const githubNoneChosen = { kind: "noneChosen" } satisfies GithubInbox;
const githubRepos = {
  kind: "found",
  repos: [{ repo: "", folders: [""], root: false }],
  truncated: false,
  unreadable: 0,
} satisfies GithubRepos;
const githubReposGitMissing = { kind: "gitMissing" } satisfies GithubRepos;
const githubGitFailed = { kind: "gitFailed", message: "" } satisfies GithubInbox;
const githubRateLimited = { kind: "rateLimited", resetAt: 0 } satisfies GithubInbox;
const githubWriteUnknown = { kind: "unknown", message: "" } satisfies GithubWrite;
const githubMarkReadRateLimited = { kind: "rateLimited", resetAt: 0 } satisfies GithubMarkRead;
const githubMarkReadUnknown = { kind: "unknown", message: "" } satisfies GithubMarkRead;
const jiraCommentUnknown = { kind: "unknown", message: "" } satisfies JiraCommentResult;
const tokenUnavailable = { kind: "unavailable", reason: "" } satisfies TokenStatus;
const tokenUnconfirmed = { kind: "unconfirmed", host: "" } satisfies TokenStatus;
const jiraUnconfirmed = { kind: "unconfirmed", host: "" } satisfies JiraSearch;
// TASK-000060 (F-M11-R-08): refused settings named as refused.
const jiraNotConfigured = {
  kind: "notConfigured",
  missing: [""],
  refused: [{ key: "", reason: "" }],
} satisfies JiraTest;
const projectTrust: ProjectTrust = { trusted: false, root: "" };
// T-INV-11: the terminal gate and the upper pane's AI tool.
const gateStatus: GateStatus = { allowed: false, trusted: false };
const aiToolStates: AiToolStatus["state"][] = ["ready", "missing", "off"];
const aiToolStatus: AiToolStatus = {
  state: "missing",
  tools: [{ id: "", name: "", installed: false, canInstall: false, installCommand: "" }],
};

// T-M6-04: every outcome of `decision_answer` / `decision_commit_proposal`, in the backend's order.
const decisionOutcomes: DecisionAnswerOutcome[] = [
  { kind: "answered", decisionId: "", answerFile: "", answerVersion: 0, answerSha256: "" },
  { kind: "gate", message: "" },
  { kind: "changed", message: "" },
  { kind: "answeredMeanwhile", message: "", activeVersion: 0 },
  { kind: "correctedMeanwhile", message: "", activeVersion: 0 },
  { kind: "notAnswerable", message: "", status: "superseded" },
  { kind: "notEligible", reason: "notYet", message: "" },
  {
    kind: "invalid",
    problems: [{ code: "", path: "", message: "", line: 0, column: 0 }],
  },
  { kind: "io", message: "" },
];
const decisionAuto: DecisionAutoSettings = { level: "normal", countdownSeconds: 0 };
const decisionAutoLevels: DecisionAutoLevel[] = ["off", "normal", "all_except_locked"];
const decisionIneligibleReasons: DecisionIneligibleReason[] = [
  "off",
  "notPending",
  "hasProposal",
  "requiresHuman",
  "blocking",
  "editedAfterSeen",
  "paused",
  "notYet",
];
const appearanceThemes: Theme[] = ["dark", "light"];
const themePreferences: ThemePreference[] = ["dark", "light", "system"];
const appearanceLook = {
  theme: "dark",
  zoom: 0,
  terminal: { fontFamily: "", cursorStyle: "bar", cursorBlink: true },
  editor: { fontFamily: "", fontSize: 0 },
} satisfies Look;
const cursorStyles: CursorStyle[] = ["block", "bar", "underline"];
// T-INV-55 (SET-05): `settings_files` and the files `settings_reveal` takes.
const settingsFiles = {
  global: { path: "", exists: true },
  project: { path: "", exists: false },
  shared: null,
} satisfies SettingsFiles;
const settingsFileKinds: SettingsFileKind[] = ["global", "project", "shared"];
const textModes: TextMode[] = ["view", "edit"];
const indentWiths: IndentWith[] = ["auto", "tabs", "spaces"];
const updateCheck = {
  current: "",
  latest: "",
  available: true,
  development: false,
  url: "",
  install: "deb",
} satisfies UpdateCheck;
const installKinds: InstallKind[] = [
  "appImage",
  "dnfRepository",
  "rpm",
  "deb",
  "flatpak",
  "macApp",
  "homebrew",
  "other",
];
const decisionPaused: DecisionPausedProposal = {
  decisionId: "",
  proposalSha256: "",
  pausedAt: "",
};

const sessionStatus = {
  sessionId: "",
  foreground: "claude",
  cwd: "",
  dir: "",
  claude: {
    state: "busy",
    event: "",
    detail: null,
    sessionId: "",
    backgroundTasks: 0,
    at: 0,
    usage: {
      capturedAt: 0,
      sessionId: "",
      fiveHour: null,
      sevenDay: null,
      model: "",
      effort: "",
      contextUsed: 0,
    },
    unhooked: false,
    startedAt: 0,
  },
} satisfies SessionStatus;

const spawnResult = {
  sessionId: "",
  cwd: "",
  notice: "",
  resumeWithheld: "",
} satisfies SpawnResult;
const exitMessage = { exit: { code: 0, signal: "" } } satisfies ExitMessage;

const dirListing = {
  entries: [
    {
      name: "",
      path: "",
      kind: "dir",
      symlink: false,
      outsideRoot: false,
      broken: false,
      excluded: false,
    },
  ],
  limited: false,
} satisfies DirListing;
const fileText = {
  kind: "text",
  text: "",
  editable: true,
  baseline: { mtimeNs: "", size: 0, sha256: "" },
} satisfies FileContent;
const fileTextReadOnly = {
  kind: "text",
  text: "",
  editable: true,
  baseline: { mtimeNs: "", size: 0, sha256: "" },
  readOnly: true,
} satisfies FileContent;
const fileTextDecision = {
  kind: "text",
  text: "",
  editable: false,
  baseline: { mtimeNs: "", size: 0, sha256: "" },
  decision: "",
} satisfies FileContent;
const fileTextEncoded = {
  kind: "text",
  text: "",
  editable: false,
  baseline: { mtimeNs: "", size: 0, sha256: "" },
  encoding: "windows-1252",
} satisfies FileContent;
const fileTextTruncated = {
  kind: "text",
  text: "",
  editable: false,
  baseline: { mtimeNs: "", size: 0, sha256: "" },
  truncated: 0,
} satisfies FileContent;
const fileEncodings: TextEncoding[] = ["utf-16le", "utf-16be", "utf-8-invalid", "windows-1252"];
const fileImage = { kind: "image", mime: "", size: 0 } satisfies FileContent;
const fileTooLarge = { kind: "tooLarge", size: 0 } satisfies FileContent;
const fileBinary = { kind: "binary", size: 0 } satisfies FileContent;
const fileStat = { kind: "file", size: 0, mtimeNs: "" } satisfies FileStat;
const editorConfig = {
  indentStyle: "space",
  indentSize: 0,
  tabWidth: 0,
  endOfLine: "lf",
  insertFinalNewline: true,
  trimTrailingWhitespace: true,
  charset: "",
  files: [""],
  problems: [""],
} satisfies EditorConfig;
const editorConfigValues: NonNullable<EditorConfig["indentStyle"]>[] = ["tab", "space"];
const editorConfigEndOfLine: NonNullable<EditorConfig["endOfLine"]>[] = ["lf", "crlf", "cr"];
const expectedBaseline = { mtimeNs: "", size: 0, sha256: "" } satisfies Baseline;
const writeSaved = { kind: "saved", baseline: expectedBaseline } satisfies WriteOutcome;
const writeConflict = { kind: "conflict", current: null } satisfies WriteOutcome;
const fileList = { files: [""], limited: false } satisfies FileList;
const point = { x: 0, y: 0 };
const dropEnter = { enter: { position: point } } satisfies DropMessage;
const dropOver = { over: { position: point } } satisfies DropMessage;
const dropDrop = { drop: { token: "", names: [""], position: point } } satisfies DropMessage;
const dropProgress = { progress: { token: "", copied: 0, total: 0 } } satisfies DropMessage;
const importResult = { copied: [""], failed: [""] } satisfies ImportResult;
const searchHits = {
  hits: [
    {
      path: "",
      line: 0,
      column: [0, 0],
      snippet: "",
      highlights: [[0, 0]],
      cutStart: false,
      cutEnd: false,
    },
  ],
} satisfies SearchMessage;
const searchDone = {
  done: { limited: false, cancelled: false, filesSearched: 0 },
} satisfies SearchMessage;

/** Keys and JSON value types, recursively; arrays are described by their first element. */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) return [v.length > 0 ? shape(v[0]) : "empty"];
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, shape(x)]),
    );
  }
  return v === null ? "null" : typeof v;
}

describe("IPC contract", () => {
  it.each([
    ["openResult", openResult, sample.openResult],
    ["appStateLoaded", appStateLoaded, sample.appStateLoaded],
    ["recentProjects", recentProjects, sample.recentProjects],
    ["appSession", appSession, sample.appSession],
    ["settingsLoaded", settingsLoaded, sample.settingsLoaded],
    ["settingsFiles", settingsFiles, sample.settingsFiles],
    ["appearanceLook", appearanceLook, sample.appearanceLook],
    ["gitignoreShared", gitignoreShared, sample.gitignoreShared],
    ["gitignoreUnavailable", gitignoreUnavailable, sample.gitignoreUnavailable],
    ["worklogInfo", worklogInfo, sample.worklogInfo],
    ["aiwsStatus", aiwsStatus, sample.aiwsStatus],
    ["blockPlan", blockPlan, sample.blockPlan],
    ["blockPlanRefused", blockPlanRefused, sample.blockPlanRefused],
    ["aiwsInitReport", aiwsInitReport, sample.aiwsInitReport],
    ["watchBatch", watchBatch, sample.watchBatch],
    ["decisionDetail", decisionDetail, sample.decisionDetail],
    ["decisionsSummary", decisionsSummary, sample.decisionsSummary],
    ["decisionsUnavailable", decisionsUnavailable, sample.decisionsUnavailable],
    ["decisionsUpdate", decisionsUpdate, sample.decisionsUpdate],
    ["taskDetail", taskDetail, sample.taskDetail],
    ["tasksSummary", tasksSummary, sample.tasksSummary],
    ["tasksUnavailable", tasksUnavailable, sample.tasksUnavailable],
    ["tasksUpdate", tasksUpdate, sample.tasksUpdate],
    ["backupInfo", backupInfo, sample.backupInfo],
    ["draft", draft, sample.draft],
    ["runStatus", runStatus, sample.runStatus],
    ["error", error, sample.error],
    ["sessionStatus", sessionStatus, sample.sessionStatus],
    ["spawnResult", spawnResult, sample.spawnResult],
    ["exitMessage", exitMessage, sample.exitMessage],
    ["dirListing", dirListing, sample.dirListing],
    ["fileText", fileText, sample.fileText],
    ["fileTextReadOnly", fileTextReadOnly, sample.fileTextReadOnly],
    ["fileTextDecision", fileTextDecision, sample.fileTextDecision],
    ["fileTextEncoded", fileTextEncoded, sample.fileTextEncoded],
    ["fileTextTruncated", fileTextTruncated, sample.fileTextTruncated],
    ["fileImage", fileImage, sample.fileImage],
    ["fileTooLarge", fileTooLarge, sample.fileTooLarge],
    ["fileBinary", fileBinary, sample.fileBinary],
    ["fileStat", fileStat, sample.fileStat],
    ["editorConfig", editorConfig, sample.editorConfig],
    ["expectedBaseline", expectedBaseline, sample.expectedBaseline],
    ["writeSaved", writeSaved, sample.writeSaved],
    ["writeConflict", writeConflict, sample.writeConflict],
    ["fileList", fileList, sample.fileList],
    ["searchHits", searchHits, sample.searchHits],
    ["searchDone", searchDone, sample.searchDone],
    ["dropEnter", dropEnter, sample.dropEnter],
    ["dropOver", dropOver, sample.dropOver],
    ["dropDrop", dropDrop, sample.dropDrop],
    ["dropProgress", dropProgress, sample.dropProgress],
    ["importResult", importResult, sample.importResult],
    ["gitStatus", gitStatus, sample.gitStatus],
    ["gitNotRepository", gitNotRepository, sample.gitNotRepository],
    ["claudeInfo", claudeInfo, sample.claudeInfo],
    ["claudeNotFound", claudeNotFound, sample.claudeNotFound],
    ["claudeTest", claudeTest, sample.claudeTest],
    ["agentsList", agentsList, sample.agentsList],
    ["agentsCliMissing", agentsCliMissing, sample.agentsCliMissing],
    ["activityView", activityView, sample.activityView],
    ["gitLogNotRepository", gitLogNotRepository, sample.gitLogNotRepository],
    ["statuslineStatus", statuslineStatus, sample.statuslineStatus],
    ["initPromptStatus", initPromptStatus, sample.initPromptStatus],
    ["renderedPrompt", renderedPrompt, sample.renderedPrompt],
    ["usageSnapshot", usageSnapshot, sample.usageSnapshot],
    ["changelogView", changelogView, sample.changelogView],
    ["commitDetail", commitDetail, sample.commitDetail],
    ["commitNotFound", commitNotFound, sample.commitNotFound],
    ["commitDiff", commitDiff, sample.commitDiff],
    ["commitDiffNotFound", commitDiffNotFound, sample.commitDiffNotFound],
    ["tokenKeyring", tokenKeyring, sample.tokenKeyring],
    ["jiraIssues", jiraIssues, sample.jiraIssues],
    ["jiraFailed", jiraFailed, sample.jiraFailed],
    ["jiraTestOk", jiraTestOk, sample.jiraTestOk],
    ["jiraIssue", jiraIssue, sample.jiraIssue],
    ["jiraComments", jiraComments, sample.jiraComments],
    ["gitBlame", gitBlame, sample.gitBlame],
    ["updateCheck", updateCheck, sample.updateCheck],
    ["gitWorktrees", gitWorktrees, sample.gitWorktrees],
    ["githubInbox", githubInbox, sample.githubInbox],
    ["githubNoRepository", githubNoRepository, sample.githubNoRepository],
    ["githubNoneChosen", githubNoneChosen, sample.githubNoneChosen],
    ["githubRepos", githubRepos, sample.githubRepos],
    ["githubReposGitMissing", githubReposGitMissing, sample.githubReposGitMissing],
    ["githubGitFailed", githubGitFailed, sample.githubGitFailed],
    ["githubRateLimited", githubRateLimited, sample.githubRateLimited],
    ["githubPr", githubPr, sample.githubPr],
    ["githubWriteUnknown", githubWriteUnknown, sample.githubWriteUnknown],
    ["githubMarkReadRateLimited", githubMarkReadRateLimited, sample.githubMarkReadRateLimited],
    ["githubMarkReadUnknown", githubMarkReadUnknown, sample.githubMarkReadUnknown],
    ["jiraCommentUnknown", jiraCommentUnknown, sample.jiraCommentUnknown],
    ["jiraTransitions", jiraTransitions, sample.jiraTransitions],
    ["jiraTransitionNotMoved", jiraTransitionNotMoved, sample.jiraTransitionNotMoved],
    ["jiraTransitionMoved", jiraTransitionMoved, sample.jiraTransitionMoved],
    ["tokenUnavailable", tokenUnavailable, sample.tokenUnavailable],
    ["tokenUnconfirmed", tokenUnconfirmed, sample.tokenUnconfirmed],
    ["jiraUnconfirmed", jiraUnconfirmed, sample.jiraUnconfirmed],
    ["jiraNotConfigured", jiraNotConfigured, sample.jiraNotConfigured],
    ["projectTrust", projectTrust, sample.projectTrust],
    ["gateStatus", gateStatus, sample.gateStatus],
    ["aiToolStatus", aiToolStatus, sample.aiToolStatus],
    ["decisionAuto", decisionAuto, sample.decisionAuto],
    ["decisionPaused", decisionPaused, sample.decisionPaused[0]],
    ["inboxSnapshot", inboxSnapshot, sample.inboxSnapshot],
    ["inboxMainDrafts", inboxMainDrafts, sample.inboxMainDrafts],
    ["inboxMainOpenFile", inboxMainOpenFile, sample.inboxMainOpenFile],
    ["inboxMainShowProject", inboxMainShowProject, sample.inboxMainShowProject],
    ["inboxMainOpenDecision", inboxMainOpenDecision, sample.inboxMainOpenDecision],
    ["inboxMainOpenTask", inboxMainOpenTask, sample.inboxMainOpenTask],
    ["tasksWindowSnapshot", tasksWindowSnapshot, sample.tasksWindowSnapshot],
    ["documentsWindowState", documentsWindowState, sample.documentsWindowState],
    ["documentsWindowMessage", documentsWindowMessage, sample.documentsWindowMessage],
    ["documentsWindowReturn", documentsWindowReturn, sample.documentsWindowReturn],
    ["documentsMainTabs", documentsMainTabs, sample.documentsMainTabs],
    ["documentsMainMessage", documentsMainMessage, sample.documentsMainMessage],
  ])("%s has the same keys and value types as the backend sample", (_, ts, rust) => {
    expect(shape(rust)).toEqual(shape(ts));
  });

  it("tags file contents and entry kinds with the values the TypeScript unions use", () => {
    expect([
      sample.fileText.kind,
      sample.fileImage.kind,
      sample.fileTooLarge.kind,
      sample.fileBinary.kind,
    ]).toEqual([fileText.kind, fileImage.kind, fileTooLarge.kind, fileBinary.kind]);
    expect([sample.dirListing.entries[0]?.kind, sample.fileStat.kind]).toEqual(["dir", "file"]);
    expect([sample.writeSaved.kind, sample.writeConflict.kind]).toEqual(["saved", "conflict"]);
    expect([sample.editorConfigValues, sample.editorConfigEndOfLine]).toEqual([
      editorConfigValues,
      editorConfigEndOfLine,
    ]);
    expect(sample.dropLeave).toBe("leave" satisfies DropMessage);
    expect([
      sample.githubInbox.kind,
      sample.githubNoRepository.kind,
      sample.githubNoneChosen.kind,
      sample.githubGitFailed.kind,
      sample.githubRateLimited.kind,
      sample.githubRepos.kind,
      sample.githubReposGitMissing.kind,
    ]).toEqual([
      githubInbox.kind,
      githubNoRepository.kind,
      githubNoneChosen.kind,
      githubGitFailed.kind,
      githubRateLimited.kind,
      githubRepos.kind,
      githubReposGitMissing.kind,
    ]);
    expect([sample.githubWriteUnknown.kind, sample.jiraCommentUnknown.kind]).toEqual([
      githubWriteUnknown.kind,
      jiraCommentUnknown.kind,
    ]);
    expect([sample.githubMarkReadRateLimited.kind, sample.githubMarkReadUnknown.kind]).toEqual([
      githubMarkReadRateLimited.kind,
      githubMarkReadUnknown.kind,
    ]);
    expect([sample.tokenUnconfirmed.kind, sample.jiraUnconfirmed.kind]).toEqual([
      tokenUnconfirmed.kind,
      jiraUnconfirmed.kind,
    ]);
  });

  it("tags Git statuses and operations with the values the TypeScript unions use", () => {
    expect([sample.gitStatus.kind, sample.gitNotRepository.kind]).toEqual([
      gitStatus.kind,
      gitNotRepository.kind,
    ]);
    expect(sample.gitStatus.operation).toBe(gitStatus.operation);
  });

  it("tags AI workspace sources and states with the values the TypeScript unions use", () => {
    expect([
      sample.aiwsStatus.source,
      sample.aiwsStatus.state,
      sample.aiwsStatus.previous.state,
    ]).toEqual([aiwsStatus.source, aiwsStatus.state, aiwsStatus.previous.state]);
    expect(sample.aiwsStates).toEqual(aiwsStates);
    expect(sample.aiwsSources).toEqual(aiwsSources);
    expect(sample.aiwsHeldByUnknown).toEqual(aiwsHeldByUnknown);
  });

  it("tags and shapes the AI workspace's owner outcomes as the TypeScript union does (T-M5-03)", () => {
    expect(sample.aiwsOwners.map((o) => o.kind)).toEqual(aiwsOwners.map((o) => o.kind));
    expect(sample.aiwsOwners.map(shape)).toEqual(aiwsOwners.map(shape));
    expect(sample.aiwsStatus.owner.kind).toBe(aiwsStatus.owner.kind);
  });

  it("names the roots with the values the TypeScript union uses (T-M5-02)", () => {
    expect(sample.rootKinds).toEqual(rootKinds);
    // T-INV-63: the encodings a non-UTF-8 text is decoded from.
    expect(sample.fileEncodings).toEqual(fileEncodings);
    expect(sample.fileTextEncoded.encoding).toBe(fileTextEncoded.encoding);
    expect(sample.aiwsInitReport.userFiles.map((u) => u.reason)).toEqual(aiwsInitKept);
    expect(sample.watchBatch.projects[0]?.root).toBe(watchBatch.projects[0]?.root);
  });

  it("tags the decisions payloads with the values the TypeScript unions use (T-M6-06)", () => {
    const d = sample.decisionDetail;
    expect([d.status, d.was, d.category, d.priority]).toEqual([
      decisionDetail.status,
      decisionDetail.was,
      decisionDetail.category,
      decisionDetail.priority,
    ]);
    expect(d.answers[0]?.state).toBe("active");
    expect(d.answers[0]?.answeredBy).toBe("claude_auto");
    expect(d.proposal?.state).toBe("accepted");
    expect(d.decision?.questions[0]?.type).toBe("single");
    expect(d.files.map((f) => [f.kind, f.status])).toEqual([
      ["answer", "active"],
      ["closed", "applied"],
      ["decision", "valid"],
      ["proposed", "accepted"],
    ]);
    expect(d.provenance[0]?.provenance).toBe("kodare");
    const e = sample.decisionsSummary.entries[0];
    expect([e?.status, e?.was, e?.category, e?.priority, e?.provenance, e?.proposal]).toEqual([
      "withdrawn",
      "answered",
      "data_model",
      "blocking",
      "external",
      "not_used",
    ]);
    expect(e?.reasons).toEqual(["decision_edited"]);
    expect(sample.decisionsUnavailable.unavailable?.reason).toBe("noFolder");
  });

  it("names the task statuses, assignees and file statuses with the values the TypeScript unions use (T-TASK-c)", () => {
    expect(sample.taskStatuses).toEqual(taskStatuses);
    expect(sample.taskAssignees).toEqual(taskAssignees);
    expect(sample.taskFileStatuses).toEqual(taskFileStatuses);
    expect(sample.taskDetail.status).toBe(taskDetail.status);
    expect(sample.taskDetail.blockedFrom).toBe(taskDetail.blockedFrom);
    expect(sample.tasksSummary.entries[0]?.createdBy).toBe("user");
    expect(sample.tasksUnavailable.unavailable?.reason).toBe("noFolder");
  });

  it("tags and shapes the decision answer outcomes and auto levels as the TypeScript unions do (T-M6-04)", () => {
    expect(sample.decisionOutcomes.map((o) => o.kind)).toEqual(decisionOutcomes.map((o) => o.kind));
    expect(sample.decisionOutcomes.map(shape)).toEqual(decisionOutcomes.map(shape));
    expect(sample.decisionAutoLevels).toEqual(decisionAutoLevels);
    expect(sample.decisionIneligibleReasons).toEqual(decisionIneligibleReasons);
    expect(sample.decisionAuto.level).toBe(decisionAuto.level);
  });

  it("names the themes and the theme setting's values as the TypeScript unions do (T-THEME-c)", () => {
    expect(sample.appearanceThemes).toEqual(appearanceThemes);
    expect(sample.themePreferences).toEqual(themePreferences);
    expect(sample.cursorStyles).toEqual(cursorStyles);
    expect(sample.settingsFileKinds).toEqual(settingsFileKinds);
    expect(sample.textModes).toEqual(textModes);
    expect(sample.indentWiths).toEqual(indentWiths);
    expect(sample.settingsLoaded.settings.appearance.theme).toBe("light");
  });

  it("names the install kinds and the update check's fields as the TypeScript types do (T-INV-27)", () => {
    expect(sample.installKinds).toEqual(installKinds);
    expect(sample.updateCheck.install).toBe("deb");
    expect(sample.settingsLoaded.settings.updates).toEqual({ check: false });
  });

  it("names the AI tool states with the values the TypeScript union uses (T-INV-11)", () => {
    expect(sample.aiToolStates).toEqual(aiToolStates);
  });

  it("names the draft kinds with the values the TypeScript union uses (T-P10-03)", () => {
    expect(sample.draftKinds).toEqual(draftKinds);
  });

  it("names the previous run's ends with the values the TypeScript union uses (T-INV-16)", () => {
    expect(sample.previousEnds).toEqual(previousEnds);
  });

  it("names the managed-block states as the TypeScript union does (TASK-000069)", () => {
    const kinds = [
      ...sample.blockStates.map((b) => b.kind),
      sample.blockPlan.state.kind,
      sample.blockPlanRefused.state.kind,
    ];
    expect([...new Set(kinds)].sort()).toEqual([...blockKinds].sort());
    expect(sample.blockStates.find((b) => b.kind === "malformed")).toHaveProperty("reason");
    expect(sample.blockStates.find((b) => b.kind === "newer")).toHaveProperty("installed");
  });

  it("knows exactly the backend's error kinds (F-M2-A-07)", () => {
    expect([...KINDS]).toEqual(sample.errorKinds);
  });
});
