import type { Untold } from "./decisions";
import type { AgentId } from "./terminal";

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
  /** As Claude Code gave them; the context in percent used. */
  model: string | null;
  effort: string | null;
  contextUsed: number | null;
}

/** Times in milliseconds since the epoch. */
export interface LimitReset {
  left: number;
  /** The last moment it can be used; null: not said. */
  untilMs: number | null;
  /** Which windows it clears. */
  fiveHour: boolean;
  sevenDay: boolean;
}
/** As Claude Code last saved them. Only to be shown: the user uses one in Claude Code. */
export interface LimitResets {
  /** Never empty; the one that ends first comes first. */
  resets: LimitReset[];
}
/** What the usage box and the Usage widget show. */
export interface UsageData {
  snapshot: UsageSnapshot | null;
  resets?: LimitResets | null;
}

/** An entry of Claude Code's changelog or of the Claude articles, as plain text. */
export interface NewsItem {
  /** `https`, on one of Anthropic's sites. */
  url: string;
  title: string;
  /** Milliseconds since the epoch; null: the feed gave none that can be used. */
  dateMs: number | null;
  unread: boolean;
}
export interface NewsView {
  items: NewsItem[];
  /** The last attempt gave nothing; `readMs`: when what is shown was read, null for never. */
  failed: { reason: string; readMs: number | null } | null;
}

/** The most agents at once beside the main session. */
export type MaxAgents = number | "none";

/** Minutes (1 to 240). */
export type PauseAfter = number | "off";

/** `advise`: Claude Code is told. `enforce`: new agents and tasks are refused too. */
export type UsageMode = "off" | "advise" | "enforce";
export type UsageAfterReset = "resume" | "ask" | "nothing";
/** As `/model`, `/effort` and an agent's start take them; left out: nothing is changed. */
export interface UsageRuns {
  model?: string;
  effort?: string;
}
/** From `from` percent used. What a row leaves out holds on from the rows before it. */
export interface UsageRow {
  from: number;
  maxAgents: number;
  main?: UsageRuns;
  agents?: UsageRuns;
}
/** Each action names the `from` of the row it begins at, and holds from there up. */
export interface UsageQuotaRules {
  rows: UsageRow[];
  noNewAgents: number;
  agentsFinish: number;
  noNewTask: number;
  mainStops: number;
  afterReset: UsageAfterReset;
}
export interface UsageRules {
  mode: UsageMode;
  /** Claude Code is held back while the computer is short of memory or processor. */
  computer: boolean;
  fiveHour: UsageQuotaRules;
  sevenDay: UsageQuotaRules;
}
export type UsageQuota = "fiveHour" | "sevenDay";
/** `resetsAt` in ms since the epoch; null: unknown, or passed since the figures came. */
export interface UsageQuotaNow {
  percent: number;
  resetsAt: number | null;
  row: number;
}
/** A model or an effort in force, and the row that names it. */
export interface UsageChoice {
  value: string;
  quota: UsageQuota;
  from: number;
}
export interface UsageChoices {
  model: UsageChoice | null;
  effort: UsageChoice | null;
}
/**
 * Why a quiet Claude Code is asked to go on, or not: it is too soon or the user is here (`notYet`), it did nothing but
 * answer the last time, it was asked as often as it may be, the usage or the computer holds it, no task list, no task
 * left for it.
 */
export type KeepGoingWhy =
  "ask" | "off" | "notYet" | "nothingCame" | "most" | "usage" | "noTasks" | "done";
export interface KeepGoing {
  why: KeepGoingWhy;
  /** With `ask`. */
  line: string | null;
  /** Ms since the epoch; null since the user was here. */
  askedAt: number | null;
  inRow: number;
}
export type UsageSwitchKind = "model" | "effort";
/** Times in ms since the epoch. */
export interface UsageControlView {
  /** Whose figures and rules these are. */
  agent: AgentId;
  mode: UsageMode;
  /** Null without any figures. */
  capturedAt: number | null;
  inForce: {
    fiveHour: UsageQuotaNow | null;
    sevenDay: UsageQuotaNow | null;
    maxAgents: number | null;
    noNewAgents: boolean;
    agentsFinish: boolean;
    noNewTask: boolean;
    mainStops: boolean;
    main: UsageChoices;
    agents: UsageChoices;
    because: UsageQuota[];
  };
  until: number | null;
  /** The user lets Claude Code go past the rules until then. */
  ignoreUntil: number | null;
  /**
   * The project's work is held back; `due`: it can go on. `computer`: it waited for the computer, not for a quota.
   */
  held: { until: number | null; action: UsageAfterReset; due: boolean; computer: boolean } | null;
  /** Running in the project's Claude terminal. */
  agents: number;
  /** Whatever the usage; null: none. */
  ownMax: number | null;
  /**
   * The computer is short of `resource`: no new agents; with `stops` the main session waits, too. `ignored`: the
   * user lets Claude Code go past it until it is over. Null: there is room, or the rule is off.
   */
  computer: { resource: "memory" | "processor"; stops: boolean; ignored: boolean } | null;
  /** To type into the main session once it is idle: `/model <to>` or `/effort <to>`. */
  switch: { kind: UsageSwitchKind; to: string } | null;
  /** What the user changed by hand although a row chooses it: it stands until another row does. */
  kept: UsageSwitchKind[];
}

export interface StatuslineStatus {
  /** Claude Code's `settings.json`. */
  path: string;
  /** Why `CLAUDE_CONFIG_DIR` was ignored (not an absolute path). */
  note: string | null;
  /** Where a copy of the file is kept before every change; null: no config folder. */
  backupDir: string | null;
  /** This Kodare's hook is the statusline. */
  installed: boolean;
  /** Kodare's hook for another path (moved, an older install): Install repairs it. */
  otherPath: boolean;
  /** What a removal puts back (pretty JSON); null: it removes the key. */
  restores: string | null;
  /** The record of the previous statusline is missing: a removal can only remove the key. */
  recordMissing: boolean;
  /** Pretty JSON; null: not set. */
  current: string | null;
  /** Pretty JSON. */
  proposed: string;
  /** The baseline of an install or removal; null: no file. */
  version: string | null;
  /** Why nothing can be installed. */
  problem: string | null;
}

/** How Rust's follower of one project's Claude Code stands. */
export interface Shown {
  usage: UsageControlView | null;
  /** The usage rules stopped it, and it goes on by itself. */
  goesOn: boolean;
  /** `ClaudeStatus.at` of the stop that `goesOn` was looked at for. */
  stop: number | null;
  /** Null: off, or not looked at yet. */
  keepGoing: KeepGoing | null;
  untold: Untold[];
  /** The answers it was told of since the project was opened. */
  told: Untold[];
  /** What it does now is the idle pause's. */
  pausing: boolean;
  /** ms since the epoch: a pause saved its status, and nothing was done since. */
  saved: number | null;
}

/** While each Claude Code saves its status before a close. */
export type SaveEvent =
  /** These are asked. Not sent when none is. */
  { kind: "asked"; ids: string[] } | { kind: "saved"; id: string };

export interface SaveOutcome {
  projectId: string;
  /** `notWritten`: asked, but the worklog was not written. */
  state: "saved" | "notWritten" | "notAsked";
  /** Why it was not asked. */
  reason: string | null;
}

export type FollowersEvent =
  | { kind: "shown"; id: string; shown: Shown }
  /** `stays`: until the user, who may be away, has seen it. */
  | { kind: "say"; text: string; stays: boolean };
