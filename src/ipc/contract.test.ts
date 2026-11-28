// IPC contract (review F-T-M1-05-05): the JSON the Rust backend produces (src/ipc/contract.sample.json, generated
// and checked by src-tauri/tests/ipc_contract.rs) must have exactly the keys and value types the TypeScript types
// declare. The references below are typed with `satisfies`, so tsc rejects missing or extra keys on the TS side;
// this test then compares their shape with the backend sample.
import { describe, expect, it } from "vitest";
import sample from "./contract.sample.json";
import { KINDS } from "./errors";
import type {
  RootKind,
  WatchBatch,
  DecisionDetail,
  DecisionsSummary,
  DecisionsUpdate,
  ActivityView,
  ChangelogView,
  StatuslineStatus,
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
  FileBlame,
  GithubInbox,
  PullRequestResult,
  GithubWrite,
  JiraCommentResult,
  JiraTransitions,
  AppStateLoaded,
  InboxMainEvent,
  InboxSnapshot,
  DirListing,
  ExitMessage,
  FileContent,
  Baseline,
  DropMessage,
  FileList,
  FileStat,
  ImportResult,
  SearchMessage,
  WriteOutcome,
  OpenResult,
  SessionStatus,
  SettingsLoaded,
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
  ProjectTrust,
  DecisionAnswerOutcome,
  DecisionAutoLevel,
  DecisionPausedProposal,
  DecisionAutoSettings,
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
    workspace: { tab: "", collapsed: [""] },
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
  },
  notices: [""],
} satisfies AppStateLoaded;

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

const settingsLoaded = {
  settings: {
    terminal: { fontSize: 0, scrollback: 0, shell: "", prompt: "> " },
    explorer: { exclude: [""], showExcluded: false },
    search: { includeIgnored: false },
    aiWorkspace: { defaultDirectory: "", projectDirectory: "" },
    integration: { autoInstall: false },
    claude: {
      autoStart: true,
      autoInstall: true,
      path: "",
      resumeFromWorklog: true,
      pollSeconds: 0,
      pollUnfocusedSeconds: 0,
    },
    workspace: {
      widgets: [{ id: "git", visible: true }],
      agents: { max: 0, showCompleted: false },
      github: { notifications: true, showOwner: true },
    },
    jira: { url: "", email: "", statusCategories: [""], projects: [""], refreshMinutes: 0 },
    keyboard: { shortcuts: { toggleExplorer: "" } },
    documents: { keepDrafts: false },
  },
  notices: [""],
  globalVersion: "",
  projectVersion: "",
  shared: {
    sources: { "aiWorkspace.directory": "local", "jira.url": "shared" },
    movable: ["aiWorkspace.directory"],
    gitignore: { state: "offer", current: "", proposed: "" },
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
const changelogView = {
  changelog: { root: "aiWorkspace", path: "" },
  aiws: "",
  git: { kind: "gitMissing" },
  gitError: "",
} satisfies ChangelogView;
const tokenKeyring = { kind: "keyring" } satisfies TokenStatus;
const jiraIssues = {
  kind: "issues",
  issues: [{ key: "", summary: "", status: "", category: "" }],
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
const jiraIssue = {
  kind: "issue",
  issue: {
    key: "",
    summary: "",
    status: "",
    category: "",
    description: "",
    url: "",
    comments: [{ author: "", created: "", body: "" }],
    moreComments: false,
  },
} satisfies JiraIssueResult;
const gitBlame = {
  kind: "blame",
  commits: [{ hash: "", author: "", time: 0, summary: "", uncommitted: false }],
  lines: [0],
} satisfies FileBlame;
const prItem = {
  repo: "",
  number: 0,
  title: "",
  url: "",
  author: "",
  draft: false,
  updatedAt: "",
  pullRequest: false,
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
} satisfies PullRequestResult;
const githubNoRepository = { kind: "noRepository" } satisfies GithubInbox;
const githubWriteUnknown = { kind: "unknown", message: "" } satisfies GithubWrite;
const jiraCommentUnknown = { kind: "unknown", message: "" } satisfies JiraCommentResult;
const tokenUnavailable = { kind: "unavailable", reason: "" } satisfies TokenStatus;
const tokenUnconfirmed = { kind: "unconfirmed", host: "" } satisfies TokenStatus;
const jiraUnconfirmed = { kind: "unconfirmed", host: "" } satisfies JiraSearch;
const projectTrust: ProjectTrust = { trusted: false, root: "" };

// T-M6-04: every outcome of `decision_answer` / `decision_commit_proposal`, in the backend's order.
const decisionOutcomes: DecisionAnswerOutcome[] = [
  { kind: "answered", decisionId: "", answerFile: "", answerVersion: 0, answerSha256: "" },
  { kind: "gate", message: "" },
  { kind: "changed", message: "" },
  { kind: "answeredMeanwhile", message: "", activeVersion: 0 },
  { kind: "correctedMeanwhile", message: "", activeVersion: 0 },
  { kind: "notAnswerable", message: "", status: "superseded" },
  { kind: "notEligible", message: "" },
  {
    kind: "invalid",
    problems: [{ code: "", path: "", message: "", line: 0, column: 0 }],
  },
  { kind: "io", message: "" },
];
const decisionAuto: DecisionAutoSettings = { level: "normal", countdownSeconds: 0 };
const decisionAutoLevels: DecisionAutoLevel[] = ["off", "normal", "all_except_locked"];
const decisionPaused: DecisionPausedProposal = {
  decisionId: "",
  proposalSha256: "",
  pausedAt: "",
};

const sessionStatus = {
  sessionId: "",
  foreground: "claude",
  cwd: "",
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
  },
} satisfies SessionStatus;

const spawnResult = { sessionId: "", cwd: "", notice: "" } satisfies SpawnResult;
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
const fileTextDecision = {
  kind: "text",
  text: "",
  editable: false,
  baseline: { mtimeNs: "", size: 0, sha256: "" },
  decision: "",
} satisfies FileContent;
const fileImage = { kind: "image", mime: "", size: 0 } satisfies FileContent;
const fileTooLarge = { kind: "tooLarge", size: 0 } satisfies FileContent;
const fileBinary = { kind: "binary", size: 0 } satisfies FileContent;
const fileStat = { kind: "file", size: 0, mtimeNs: "" } satisfies FileStat;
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
    ["appSession", appSession, sample.appSession],
    ["settingsLoaded", settingsLoaded, sample.settingsLoaded],
    ["gitignoreShared", gitignoreShared, sample.gitignoreShared],
    ["gitignoreUnavailable", gitignoreUnavailable, sample.gitignoreUnavailable],
    ["worklogInfo", worklogInfo, sample.worklogInfo],
    ["aiwsStatus", aiwsStatus, sample.aiwsStatus],
    ["aiwsInitReport", aiwsInitReport, sample.aiwsInitReport],
    ["watchBatch", watchBatch, sample.watchBatch],
    ["decisionDetail", decisionDetail, sample.decisionDetail],
    ["decisionsSummary", decisionsSummary, sample.decisionsSummary],
    ["decisionsUnavailable", decisionsUnavailable, sample.decisionsUnavailable],
    ["decisionsUpdate", decisionsUpdate, sample.decisionsUpdate],
    ["backupInfo", backupInfo, sample.backupInfo],
    ["draft", draft, sample.draft],
    ["error", error, sample.error],
    ["sessionStatus", sessionStatus, sample.sessionStatus],
    ["spawnResult", spawnResult, sample.spawnResult],
    ["exitMessage", exitMessage, sample.exitMessage],
    ["dirListing", dirListing, sample.dirListing],
    ["fileText", fileText, sample.fileText],
    ["fileTextDecision", fileTextDecision, sample.fileTextDecision],
    ["fileImage", fileImage, sample.fileImage],
    ["fileTooLarge", fileTooLarge, sample.fileTooLarge],
    ["fileBinary", fileBinary, sample.fileBinary],
    ["fileStat", fileStat, sample.fileStat],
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
    ["usageSnapshot", usageSnapshot, sample.usageSnapshot],
    ["changelogView", changelogView, sample.changelogView],
    ["tokenKeyring", tokenKeyring, sample.tokenKeyring],
    ["jiraIssues", jiraIssues, sample.jiraIssues],
    ["jiraFailed", jiraFailed, sample.jiraFailed],
    ["jiraTestOk", jiraTestOk, sample.jiraTestOk],
    ["jiraIssue", jiraIssue, sample.jiraIssue],
    ["gitBlame", gitBlame, sample.gitBlame],
    ["githubInbox", githubInbox, sample.githubInbox],
    ["githubNoRepository", githubNoRepository, sample.githubNoRepository],
    ["githubPr", githubPr, sample.githubPr],
    ["githubWriteUnknown", githubWriteUnknown, sample.githubWriteUnknown],
    ["jiraCommentUnknown", jiraCommentUnknown, sample.jiraCommentUnknown],
    ["jiraTransitions", jiraTransitions, sample.jiraTransitions],
    ["tokenUnavailable", tokenUnavailable, sample.tokenUnavailable],
    ["tokenUnconfirmed", tokenUnconfirmed, sample.tokenUnconfirmed],
    ["jiraUnconfirmed", jiraUnconfirmed, sample.jiraUnconfirmed],
    ["projectTrust", projectTrust, sample.projectTrust],
    ["decisionAuto", decisionAuto, sample.decisionAuto],
    ["decisionPaused", decisionPaused, sample.decisionPaused[0]],
    ["inboxSnapshot", inboxSnapshot, sample.inboxSnapshot],
    ["inboxMainDrafts", inboxMainDrafts, sample.inboxMainDrafts],
    ["inboxMainOpenFile", inboxMainOpenFile, sample.inboxMainOpenFile],
    ["inboxMainOpenDecision", inboxMainOpenDecision, sample.inboxMainOpenDecision],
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
    expect(sample.dropLeave).toBe("leave" satisfies DropMessage);
    expect([sample.githubInbox.kind, sample.githubNoRepository.kind]).toEqual([
      githubInbox.kind,
      githubNoRepository.kind,
    ]);
    expect([sample.githubWriteUnknown.kind, sample.jiraCommentUnknown.kind]).toEqual([
      githubWriteUnknown.kind,
      jiraCommentUnknown.kind,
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

  it("tags and shapes the decision answer outcomes and auto levels as the TypeScript unions do (T-M6-04)", () => {
    expect(sample.decisionOutcomes.map((o) => o.kind)).toEqual(decisionOutcomes.map((o) => o.kind));
    expect(sample.decisionOutcomes.map(shape)).toEqual(decisionOutcomes.map(shape));
    expect(sample.decisionAutoLevels).toEqual(decisionAutoLevels);
    expect(sample.decisionAuto.level).toBe(decisionAuto.level);
  });

  it("names the draft kinds with the values the TypeScript union uses (T-P10-03)", () => {
    expect(sample.draftKinds).toEqual(draftKinds);
  });

  it("knows exactly the backend's error kinds (F-M2-A-07)", () => {
    expect([...KINDS]).toEqual(sample.errorKinds);
  });
});
