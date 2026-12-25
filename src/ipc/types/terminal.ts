import type { UsageSnapshot } from "./usage";

export type TerminalRole = "claude" | "personal";

/** The terminals start when the project is trusted, its folder is known, or the user started them in this session. */
export interface GateStatus {
  allowed: boolean;
  trusted: boolean;
}

/** Where the terminals run: in Kodare itself, or in a service that outlives its window. */
export interface TerminalServiceView {
  /** This system can have one. */
  offered: boolean;
  place:
    | { state: "here" | "later" }
    /** `apart`: what ends Kodare does not end it. */
    | { state: "service"; build: string; pid: number; apart: boolean }
    | { state: "failed"; why: string };
  /** In the service, of projects that are not open here. `doing`: in words. */
  unseen: { folder: string; sessions: string[]; doing: string }[];
}

export interface AiTool {
  id: AgentId;
  name: string;
  installed: boolean;
  /** Kodare may run its official installer on the user's click (`claude.autoInstall`). */
  canInstall: boolean;
  installCommand: string;
}

/** Of the agent that the project's upper terminal starts. `off`: none is started in the user's shell. */
export interface AiToolStatus {
  state: "ready" | "missing" | "off";
  tools: AiTool[];
}

/** `code` for a normal exit, `signal` when killed. */
export interface ExitInfo {
  code: number | null;
  signal: string | null;
}

/**
 * The screen of a terminal that runs already: the next raw bytes draw it in a terminal of this size (0: as the page's
 * is).
 */
export interface ScreenMessage {
  screen: ScreenSize;
}

export interface ScreenSize {
  cols: number;
  rows: number;
}

/** The last message on the output channel; output itself arrives as raw bytes. */
export interface ExitMessage {
  exit: ExitInfo;
}

/** The kernel ended programs in a terminal for lack of memory (Linux). */
export interface MemoryKill {
  sessionId: string;
  /** The project's id. */
  project: string;
  role: TerminalRole;
  /** Empty when not known. */
  programs: string[];
}

/** The agent in the upper terminal; `unknown`: of a later version of Kodare. */
export type AgentId =
  "claude" | "codex" | "copilot" | "opencode" | "qwen" | "antigravity" | "unknown";

/** What Kodare can do with an agent; what is missing is not shown. The meanings: `kodare-core/src/agent.rs`. */
export interface Abilities {
  state: boolean;
  told: boolean;
  seesPrompt: boolean;
  usage: boolean;
  model: boolean;
  compacts: boolean;
  limitsAgents: boolean;
  installs: boolean;
}

/** What an agent reads by itself when it starts. */
export interface InstructionFile {
  /** Also its path from the project's root, but for `inLayout`. */
  name: "CLAUDE.md" | "AGENTS.md";
  /** Its path in the Kodare layout. */
  inLayout: string;
}

export interface AgentInfo {
  id: AgentId;
  name: string;
  abilities: Abilities;
  /** Null: Kodare knows none, and points it nowhere. */
  instructions: InstructionFile | null;
}

export interface SpawnResult {
  sessionId: string;
  agent: AgentId;
  /** Relative to the project root ("." for the root). */
  cwd: string;
  /** Set when the recorded directory could not be used. */
  notice: string | null;
  /**
   * The resume line Claude Code was not started with (untrusted project). "Read the worklog" types the line of that
   * moment (`worklogResumeLine`), not this one.
   */
  resumeWithheld: string | null;
  /** Only a shell was started; the pane asks whether to go on. */
  interrupted: Interrupted | null;
  /** Claude Code goes on in the project's last session, which Kodare closed or the user chose to go on in. */
  resumed: boolean;
  /** Claude Code was started without Kodare's hooks: it is too old for them. */
  outdated: OutdatedClaude | null;
}

export interface OutdatedClaude {
  version: string;
  /** The oldest that Kodare supports. */
  needed: string;
}

export interface Interrupted {
  /** It worked, or its agents did; else it waited for the user. */
  working: boolean;
}

/** On in that session, or a new one as at any start. */
export type InterruptedChoice = "goOn" | "fresh";

export type Foreground = "shell" | "claude" | "other" | "exited";

/**
 * From the hooks. `asking`: a permission or elicitation dialog is open. `unknown`: no event yet, or the user ended the
 * turn (`Interrupt`), after which a queued prompt may still go on.
 */
export type ClaudeState = "idle" | "busy" | "asking" | "ended" | "unknown";

/** A line of Kodare's: what it may say, and how it goes. */
export type LineKind =
  /** What Kodare tells it. */
  | { kind: "tell"; idleOnly: boolean }
  /** The worklog's line. */
  | { kind: "resume" }
  /** `patient`: waits for as long as a tool call that may ask is under way. */
  | { kind: "command"; idleOnly: boolean; patient: boolean }
  | { kind: "prompt" };

export interface Given {
  /** Null: Claude Code has it. */
  why: string | null;
  /** The text is in the prompt without its Enter. */
  textTyped: boolean;
  /** The hooks may still give it, so it is not to be given again. */
  mayBeTold?: boolean;
}

/** What was typed to the Claude Code in a terminal. */
export interface Typed {
  /** The prompt may hold text that was not sent. */
  unsent: boolean;
  /** As `ClaudeInput.answered`. */
  answered: boolean;
  /** Ms since the epoch; null when nothing was typed or Claude Code does not run. */
  lastInput: number | null;
}

export interface ClaudeStatus {
  state: ClaudeState;
  /** Null before the first. */
  event: string | null;
  /**
   * The notification type, the start source, the end reason, `background` for a turn that ended with background
   * tasks still running, or `draft` for one that Kodare began while the prompt may have held a text.
   */
  detail: string | null;
  sessionId: string | null;
  /** Running when its last turn ended; null when the last event was not the end of a turn. */
  backgroundTasks: number | null;
  /** Its last turn left a wake-up or a schedule of its own. */
  scheduled: boolean;
  /** Of its session so far, without Kodare's own that ask for no work. */
  prompts: number;
  /** Ms since the epoch. */
  at: number | null;
  /** This terminal's own (model, effort, context), never account limits. */
  usage: UsageSnapshot | null;
  /**
   * The Claude Code in the foreground is not the one the hooks came from (started by hand): `state` is `unknown`
   * and the event fields are null.
   */
  unhooked: boolean;
  /** Ms since the epoch, to the second; null when none runs there. */
  startedAt: number | null;
  /** Kodare's Claude Code was killed here, and its session can be gone on in. */
  interrupted?: Interrupted | null;
}

export interface SessionStatus {
  sessionId: string;
  foreground: Foreground;
  /** Relative to the project root; null when unknown or outside it. */
  cwd: string | null;
  /** The shell's folder wherever it is (absolute); null when unknown. */
  dir: string | null;
  /** Null without Kodare's hooks. */
  claude: ClaudeStatus | null;
  /** Null in a terminal that is not for Claude Code. */
  typed: Typed | null;
}
