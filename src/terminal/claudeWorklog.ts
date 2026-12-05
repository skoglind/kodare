// The rolling worklog seen from the Claude terminals (T-M4-15, REQ-WLOG-04, D-063, D-069), and every line Kodare
// itself types into Claude Code (safe-send v1, T-SAFE-02, D-131 interim rule). Each Claude-role terminal reports its
// output, its foreground program, what its screen shows and the user's own input here.
// - Resume (REQ-WLOG-03) is not typed: the backend starts Claude Code with the resume line as its first prompt
//   (`claude "<line>"`), which Claude Code takes once it is ready, after its own trust question (F-T-M4-15-02). In a
//   project the user does not trust the backend withholds the line (T-INV-30, DEC-000013 `resume_trusted`); the
//   pane's "Resume anyway" asks the backend for the line again, named from the AI workspace effective at that moment
//   (`worklogResumeLine`, TASK-000106), and types it here (`resume`), under the safe-send rules below.
// - The worklog folder in a typed line is named from where Claude Code runs: relative to the terminal's directory
//   when the AI workspace is inside the project (`..` up from a subfolder, STAB-17), else absolute.
// - Save: after the user confirmed a close (closeFlow.ts), a line asking Claude to bring the worklog up to date is
//   typed into every Claude terminal of the closing projects where Claude Code runs; the close waits until each such
//   project's `worklog.md` has changed and its terminals have been quiet for 3 s, at most 120 s. The file is checked
//   under its own root (an AI workspace outside the project too, T-M5-06); the line names the folder as the backend
//   gave it for Claude (relative inside the project, absolute outside, plain names only, D-122). The result per
//   project is saved, timed out or not asked (with the reason), so the close dialog can say which.
// - Safe-send rules for every line (the save line, the Claude widget's slash commands): typed only when Claude Code is
//   the foreground program (checked again by the backend in the same call as each write, `pty_write_claude`), the
//   terminal has been quiet for TYPE_QUIET_MS (no exception for a busy Claude Code: D-126's was withdrawn by D-131),
//   no question of Claude Code's own is on the screen (a permission or trust dialog would take the Enter as "Yes",
//   F-T-M4-15-02), and the user has no unsent input in its prompt. That last one is a proxy (§5.2 of the gap
//   assessment supplement): Kodare forwards every keystroke, so any typed byte since the user's last Enter marks the
//   prompt dirty; anything uncertain counts as dirty. An Enter makes it clean only when no question of Claude Code's
//   was on the screen as it was typed (RV-02): an Enter that answers a dialog leaves the draft in the prompt; and,
//   while Kodare's hooks report on that Claude Code, only once they confirm a prompt was submitted (a `\` + Enter is
//   a new line in the prompt; D-152 residual, T-INV-31) — except for `/` commands and `!` shell mode, which fire no
//   UserPromptSubmit. The
//   text goes as a bracketed paste when the terminal asked for that mode, and the Enter a moment later as a separate
//   write, after the same checks once more.
// - Claude Code's hooks (T-HOOK-02, J3): when Kodare started Claude Code with its hooks, the status poller reports
//   their state too. `busy` (a turn or tool runs) makes the line wait like output does, and it is not typed when that
//   lasts; `asking` (a permission or elicitation dialog) stops it like a question on the screen; `idle` adds nothing
//   (every other rule still applies). Without hook data — no hooks (an older Claude Code, a `claude` started by hand),
//   no event yet, `ended`, or `unknown` after an Esc / Ctrl+C (an interrupt fires no hook) — the rules above apply
//   as they did before hooks: the hooks never make typing more permissive.
// - A decision answered (T-DEC-07, DEC-000014 `tell_claude` = auto, D-293): `tell` types one line of Kodare's
//   ("Kodare: DEC-000012 answered — …", `state/decisionTell.ts`) under the same rules, but never waits on a busy
//   Claude Code (busy by the hooks, a draft, a question: refused at once; the caller tries again later) and says
//   whether the text reached the prompt even when its Enter did not (then it is not typed again).
// - A prompt line (M8 delivery, AC-M8-13 / -20): `sendPrompt` types one plain line of the caller's (the init
//   instruction naming its rendered file) under the same rules as `send`, after checking that every path it names is
//   plain (`promptPath`) and in the line. `upperState` says what runs in the project's upper (Claude-role) terminal —
//   Claude Code, an idle shell, another program — so a delivery can choose: send, offer to start Claude Code with the
//   line, or explain. This module is the framework-free controller of the upper terminal addressed by project
//   (F-M2-A-05, TASK-000067, D-305); `TerminalPane` only attaches its session.
// - Nothing else is typed: no `/exit`. A confirmed close ends Claude Code with the terminal (SIGHUP).
import type { ClaudeStatus, FileRef, SessionStatus, WorklogInfo } from "../ipc/types";
import { CLAUDE_NEWLINE } from "./keys";

/** The save is done when the worklog changed and the terminals were quiet this long. */
export const SAVE_QUIET_MS = 3000;
/** The longest a close waits for the save. */
export const SAVE_MAX_MS = 120_000;
/** How often the worklog is checked for a change while a close waits. */
export const SAVE_POLL_MS = 500;
/** Between the text of a line and its Enter. */
export const ENTER_DELAY_MS = 150;
/** How long the Claude terminal must have been quiet before the save line is typed (F-M4-S-04). */
export const TYPE_QUIET_MS = 1000;
/** The longest wait for that quiet. */
export const TYPE_WAIT_MAX_MS = 10_000;

export const saveLine = (dir: string): string =>
  `Kodare is about to close: bring ${dir}/worklog.md up to date now (rewrite "Current state", append an entry ` +
  `saying how to resume), then stop and wait.`;

/** How many non-empty lines at the bottom of the screen a question of Claude Code's is looked for in. */
const QUESTION_LINES = 20;

/** How many non-empty lines at the bottom a dialog's "Esc to cancel" footer is looked for in. */
const FOOTER_LINES = 3;

/**
 * Whether the visible screen shows one of Claude Code's own questions (its trust, permission, plan, question and MCP
 * dialogs), where typed text and Enter would answer it, near the bottom of the screen: a numbered choice with the
 * cursor on it (`❯ 1. Yes`) and at least one more numbered choice; or a choice with the cursor on it (`❯ No, exit`,
 * `❯ Accept    Decline`) above a dialog footer that says "Esc to cancel" — Claude Code 2.1.332's folder-trust and
 * MCP-input dialogs have no numbers (T-INV-31). Words such as "Do you want …" are not enough: Claude's own answer
 * above the input box often asks just that (F-M4-R-01), and the save line must still be typed then; the input box's
 * own `❯` line has no such footer (its hints say "? for shortcuts", "esc to interrupt").
 */
/**
 * Whether `screen` shows Claude Code's prompt box empty (TASK-000086): the `❯` line between the two rules around it,
 * with nothing after the `❯` and no other line of text in the box. An Enter on an empty prompt submits nothing, so the
 * hooks never confirm it; this lets a prompt that is visibly empty count as clean. Anything else — text, a greyed
 * suggestion, no box found — is not "empty" (the dirty mark stays, fail-safe).
 */
export const showsEmptyPrompt = (screen: string): boolean => {
  const lines = screen.split("\n");
  const rule = (l: string) => /^\s*─{8,}\s*$/.test(l);
  let at = lines.length - 1;
  while (at >= 0 && !/^\s*❯/.test(lines[at]!)) at--;
  if (at < 0) return false;
  let top = at - 1;
  while (top >= 0 && !rule(lines[top]!)) top--;
  let bottom = at + 1;
  while (bottom < lines.length && !rule(lines[bottom]!)) bottom++;
  if (top < 0 || bottom >= lines.length || bottom - top > 12) return false;
  const box = lines
    .slice(top + 1, bottom)
    .map((l, i) => (i === at - top - 1 ? l.replace(/^\s*❯/, "") : l));
  return box.every((l) => l.trim() === "");
};

export const showsQuestion = (screen: string): boolean => {
  const lines = screen
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(-QUESTION_LINES);
  const cursor = lines.findIndex((l) => /^\s*[❯>]\s*\d+\.\s/.test(l));
  if (cursor >= 0 && lines.some((l, i) => i !== cursor && /^\s*\d+\.\s/.test(l))) return true;
  const footer = lines.slice(-FOOTER_LINES).some((l) => /\bEsc to cancel\b/.test(l));
  return footer && lines.some((l) => /^\s*❯\s*\S/.test(l));
};

/**
 * Whether a worklog folder can be typed: relative, or absolute with a leading `/`, of plain names only — the backend
 * only gives such paths (F-T-M4-15-01, D-122); checked again here. A relative one may start with `..` steps or be
 * `.`, as [`lineDir`] makes it for a terminal in a subfolder.
 */
export const typeable = (dir: string): boolean =>
  /^(\/?[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*|\.\.(\/\.\.)*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*|\.)$/.test(
    dir,
  );

/**
 * The worklog folder `dir` (the backend's `promptDir`: relative to the project root, or absolute) as a Claude Code
 * running in `cwd` (relative to the project root, as the status poller reports it) finds it (STAB-17): an absolute
 * one as it is; a relative one up (`..`) out of the part of `cwd` it does not share, then the rest of `dir`. An
 * unknown `cwd` (null, outside the root) leaves `dir` as it is. The backend names the resume line the same way.
 */
export const lineDir = (dir: string, cwd: string | null | undefined): string => {
  if (dir.startsWith("/") || !cwd || cwd.startsWith("/")) return dir;
  const from = cwd.split("/").filter((p) => p !== "" && p !== ".");
  if (from.includes("..")) return dir;
  const target = dir.split("/").filter((p) => p !== "");
  let shared = 0;
  while (shared < from.length && shared < target.length && from[shared] === target[shared])
    shared++;
  const parts = [
    ...Array.from({ length: from.length - shared }, () => ".."),
    ...target.slice(shared),
  ];
  return parts.length === 0 ? "." : parts.join("/");
};

/** A resume line the backend withheld, as "Resume anyway" may type it: one line of Kodare's, no control characters. */
export const resumable = (line: string): boolean =>
  /^Kodare: [^\x00-\x1f\x7f-\x9f]{1,4000}$/.test(line);

/** A line Kodare tells Claude Code (T-DEC-07): one line of Kodare's, no control characters, at most 1000 more. */
export const tellable = (line: string): boolean =>
  /^Kodare: [^\x00-\x1f\x7f-\x9f]{1,1000}$/.test(line);

/** How `tell` went: typed with its Enter, or not and why — `textTyped` when the text is in the prompt without it. */
export type TellResult = { typed: true } | { typed: false; reason: string; textTyped: boolean };

/** The project's worklog as the close step needs it. */
export type WorklogRef = Pick<WorklogInfo, "root" | "dir" | "promptDir">;

export interface ClaudeWorklogDeps {
  /** The project's worklog folder (with its root); null or undefined while unknown or when it has none. */
  worklog(projectId: string): WorklogRef | null | undefined;
  /** A fingerprint of the file (mtime and size), null when it cannot be read; it changes when the file is written. */
  fingerprint(projectId: string, file: FileRef): Promise<string | null>;
  /**
   * A Claude terminal of the project reported its status, or ended: `hookStatus(projectId)` may say something else now
   * (the waiting marker, T-INV-19).
   */
  changed?(projectId: string): void;
  now?(): number;
}

export interface ClaudeTracker {
  /** Output arrived from the terminal. */
  output(): void;
  /** The foreground program and Claude Code's hook state (null without hooks), from the status poller. */
  status(foreground: SessionStatus["foreground"], claude?: ClaudeStatus | null): void;
  /** The user's own input on its way to the terminal (keys, pastes, Shift+Enter, terminal reports). */
  input(data: string): void;
  dispose(): void;
}

/** How one project's save ended: saved; typed but not done within SAVE_MAX_MS; or not asked, and why. */
export interface SaveOutcome {
  projectId: string;
  state: "saved" | "timeout" | "notAsked";
  reason?: string;
}

export interface ClaudeSave {
  /** The projects whose Claude Code runs and has a worklog. */
  projectIds: string[];
  /** Settles when every project is saved or was not asked, after SAVE_MAX_MS, or on `stop`. */
  done: Promise<SaveOutcome[]>;
  /** Stops waiting (Close now, Cancel): nothing more is typed. */
  stop(): void;
}

export interface ClaudeWorklog {
  /**
   * Starts tracking a Claude-role terminal; `write` types into it (only while Claude Code is its foreground program:
   * `pty_write_claude`), `screen` is its visible text, `bracketed` whether the program asked for bracketed paste,
   * `cwd` its directory relative to the project root (null when unknown), for the folder a typed line names.
   */
  attach(
    sessionId: string,
    projectId: string,
    write: (data: string) => Promise<unknown>,
    screen: () => string,
    bracketed?: () => boolean,
    cwd?: () => string | null,
  ): ClaudeTracker;
  /**
   * Types the resume line the backend withheld in an untrusted project (T-INV-30) and, a moment later, Enter into the
   * Claude Code of `sessionId`, under the safe-send rules above: the user chose "Resume anyway". Rejects with the
   * reason when anything stops it.
   */
  resume(sessionId: string, line: string): Promise<void>;
  /**
   * Types the save line into the Claude terminals of `projectIds` where Claude Code runs (as last reported) and the
   * project has a worklog folder. Null when there is none (the close goes on at once).
   */
  save(projectIds: readonly string[]): Promise<ClaudeSave | null>;
  /**
   * Types a slash command (`/model sonnet`, `/effort high`, `/compact`) and, a moment later, Enter into the project's Claude terminal
   * (F14-18), under the safe-send rules above. Rejects with the reason when anything stops it; `signal` aborted
   * while it waits for Claude Code to be idle (the widget's Cancel, WB-10) stops it with `NOT_TYPED.cancelled`.
   */
  send(projectId: string, line: string, signal?: AbortSignal): Promise<void>;
  /**
   * Types a prompt line (`promptable`) and Enter into the project's Claude Code under the safe-send rules, waiting like
   * `send` (M8 delivery, AC-M8-20). Every path in `paths` must be plain (`promptPath`) and appear in the line. Rejects
   * with the reason when anything stops it — a question on the screen, another foreground program, a path that is not
   * plain — with nothing written.
   */
  sendPrompt(
    projectId: string,
    line: string,
    paths?: readonly string[],
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * What runs in the project's upper terminal now, as last reported (AC-M8-13): `claude`, `shell` (idle at its
   * prompt), `other` (another program), `exited`, or `none` before its first report or without a session.
   */
  upperState(projectId: string): UpperState;
  /** The Claude terminals' last inputs and what they did to the prompt's state (diagnosis, TASK-000086). */
  inputTrace?(): string[];
  /**
   * The upper terminal's pane registers how it starts Claude Code again with a first prompt (TASK-000073): ends the
   * idle shell's session and starts a new one whose Claude Code gets the line as its first prompt — the line is never
   * typed into the user's shell (D-305). Returns the unregistration.
   */
  registerStarter(projectId: string, start: (line: string) => boolean): () => void;
  /**
   * Starts Claude Code in the project's upper terminal with `line` as its first prompt (REQ-INIT-05): only while that
   * terminal's shell is idle at its prompt, `line` is `promptable` and every path in `paths` plain and in the line.
   * Rejects with the reason, nothing done.
   */
  startWithPrompt(projectId: string, line: string, paths?: readonly string[]): Promise<void>;
  /**
   * Types one line of Kodare's (`tellable`) and Enter into the project's Claude Code (T-DEC-07) under the safe-send
   * rules, but only when it is idle now: a busy (by its hooks), dirty or asking Claude Code is refused at once, and
   * the caller tries again later. Never rejects.
   */
  tell(projectId: string, line: string): Promise<TellResult>;
  /**
   * The hook status of the project's Claude terminal while Claude Code runs there; null when it does not run or was
   * not started with Kodare's hooks.
   */
  hookStatus(projectId: string): ClaudeStatus | null;
  /** Whether Claude Code is the foreground program of one of the project's Claude terminals (hooks or not, WB-03). */
  claudeRunning(projectId: string): boolean;
  /**
   * Whether text may be in the prompt of the Claude Code running in `sessionId` that was not sent (the unsent-input
   * proxy, T-SAFE-02; uncertain counts as unsent). False when the session is not tracked, has ended, or Claude Code
   * is not its foreground program. A close lists it even when the hooks say idle (PR-B-13).
   */
  unsent(sessionId: string): boolean;
}

/**
 * What Claude Code's hooks say about typing into it now: `idle`, `busy` or `asking`; null when there is no usable
 * hook data (no hooks, `unknown`, `ended`) and the rules without hooks apply.
 */
export const hookVerdict = (
  claude: ClaudeStatus | null | undefined,
): "idle" | "busy" | "asking" | null =>
  claude && (claude.state === "idle" || claude.state === "busy" || claude.state === "asking")
    ? claude.state
    : null;

/**
 * A prompt line Kodare may type for the user (M8 delivery, AC-M8-20): one line, no control characters, at most 4000
 * characters, and not starting with `/` (a slash command) or `!` (Claude Code's shell mode), nor with a space.
 */
export const promptable = (line: string): boolean =>
  /^[^\x00-\x1f\x7f-\x9f/! ][^\x00-\x1f\x7f-\x9f]{0,3999}$/.test(line);

/**
 * A path a prompt line may name (AC-M8-13 / -20): relative or absolute, of plain names — letters, digits, `_`, `.`,
 * `-`, not starting with `-`; a name may start with a dot (`.kodare`), but `.` and `..` are not names here.
 */
export const promptPath = (path: string): boolean =>
  /^\/?(?!\.\.?(\/|$))[A-Za-z0-9_.][A-Za-z0-9._-]*(\/(?!\.\.?(\/|$))[A-Za-z0-9_.][A-Za-z0-9._-]*)*$/.test(
    path,
  );

/** What runs in a project's upper (Claude-role) terminal (`pty_status`): none when it has no live session yet. */
export type UpperState = "claude" | "shell" | "other" | "exited" | "none";

/** A single-line slash command, no control characters, at most 2000 characters. */
export const sendable = (line: string): boolean =>
  /^\/[a-z][a-z-]*( [^\x00-\x1f\x7f-\x9f]{1,2000})?$/.test(line);

/** Bracketed-paste markers. */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Reports xterm sends on its own, not typed by the user: focus in/out, mouse (X10 and SGR), cursor position, device
 * attributes, mode reports, OSC and DCS replies.
 */
const REPORTS =
  /\x1b\[[IO]|\x1b\[M[\s\S]{3}|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[\d+;\d+R|\x1b\[[?>=]?[\d;]*c|\x1b\[\??[\d;]*\$y|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\/g;

/**
 * What the user's input does to Claude Code's prompt (the unsent-input proxy, T-SAFE-02): `none` for terminal
 * reports only; `submit` when it ends with Enter (`\r`) outside a bracketed paste — not Shift+Enter's ESC CR, a new
 * line in the prompt; anything else leaves text in the prompt (`draft`). Erasing keys count as a draft too: whether
 * the prompt is empty cannot be known, so only an Enter makes it clean.
 */
export function classifyInput(data: string): "none" | "draft" | "submit" {
  const typed = data.replace(REPORTS, "");
  if (typed === "") return "none";
  if (!typed.endsWith("\r") || typed.endsWith(CLAUDE_NEWLINE)) return "draft";
  if (typed.lastIndexOf(PASTE_START) > typed.lastIndexOf(PASTE_END)) return "draft";
  return "submit";
}

/** The user's input without terminal reports and bracketed-paste markers. */
const typedText = (data: string): string =>
  data.replace(REPORTS, "").replaceAll(PASTE_START, "").replaceAll(PASTE_END, "");

/**
 * Whether Kodare's hooks report on the Claude Code in the foreground: some event came, it has not ended, and it is
 * not one started by hand (`unhooked`). Hooks that never fire (blocked by managed settings, an older Claude Code)
 * are not live, so an Enter is not left waiting for them.
 */
export const hooksLive = (claude: ClaudeStatus | null | undefined): boolean =>
  !!claude && claude.event !== null && claude.state !== "ended" && !claude.unhooked;

/**
 * Whether the hook status `claude` confirms an Enter as a submitted prompt (D-152 residual): an event after it that
 * only a new prompt brings — UserPromptSubmit, or a SessionStart (`/clear`) — or, when the hooks said idle as it was
 * typed, any event after it (a turn that began and maybe ended between two polls).
 */
export function submitConfirmed(
  submitted: { at: number; idle: boolean },
  claude: ClaudeStatus | null | undefined,
): boolean {
  if (!claude || claude.unhooked || claude.event === null || claude.at === null) return false;
  if (claude.at <= submitted.at) return false;
  if (claude.event === "UserPromptSubmit" || claude.event === "SessionStart") return true;
  return submitted.idle && claude.event !== "SessionEnd";
}

/** Why nothing was typed (shown in the Claude widget and the close dialog). */
export const NOT_TYPED = {
  notRunning:
    "Claude Code is not running in this project's Claude Code terminal; nothing was typed",
  unsent:
    "Your unsent text is in Claude Code's prompt (typed since your last Enter there); nothing was typed. Send it, or clear it and press Enter, then try again",
  question: "Claude Code is asking a question; nothing was typed. Answer it in the terminal first",
  busy: "Claude Code is busy; nothing was typed. Try again when it is idle",
  stopped: "Claude Code stopped; nothing was typed",
  cancelled: "Cancelled; nothing was typed",
  notPlain: "not a plain single line; nothing was typed",
  pathNotPlain: "A path in the line cannot be typed safely (only plain names); nothing was typed",
} as const;

interface Session {
  projectId: string;
  foreground: SessionStatus["foreground"] | null;
  /** Claude Code's hook status from the poller; null without hooks. */
  hook: ClaudeStatus | null;
  lastOutput: number;
  /** Ended (exit, restart, project closed): quiet for good, and no longer asked. */
  ended: boolean;
  /** Text may be in Claude Code's prompt that was not sent: the user's, or Kodare's own line without its Enter. */
  dirty: boolean;
  /** The first character typed into the clean prompt of the current draft (`/` a command, `!` shell mode). */
  lead: string | null;
  /**
   * The user's Enter on a draft, waiting for Claude Code's hooks to say a prompt was submitted (D-152 residual): when
   * it was typed, the input count then, and whether the hooks said idle then.
   */
  submitted: { at: number; inputs: number; idle: boolean } | null;
  /** Counts the user's inputs, so typing between Kodare's text and its Enter is noticed. */
  inputs: number;
  /** The last inputs and what each did to `dirty`, for diagnosing a refusal (TASK-000086); in memory only. */
  trace: string[];
  write(data: string): Promise<unknown>;
  screen(): string;
  bracketed(): boolean;
  /** The terminal's directory relative to the project root; null when unknown. */
  cwd(): string | null;
}

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e);

export function createClaudeWorklog(deps: ClaudeWorklogDeps): ClaudeWorklog {
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, Session>();
  /** Per project: how its upper terminal's pane starts Claude Code with a first prompt (TASK-000073). */
  const starters = new Map<string, (line: string) => boolean>();

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Whether a question of Claude Code's is on the screen; true when the screen cannot be read. */
  const questionOnScreen = (s: Session): boolean => {
    try {
      return showsQuestion(s.screen());
    } catch {
      return true;
    }
  };
  /**
   * Whether one of Claude Code's own questions is seen now — on the screen, or by its hooks (`asking`). Unlike
   * `questionOnScreen`, a screen that cannot be read is not one: this only lets keys that answer a question leave the
   * prompt's state alone, so it must not guess.
   */
  const questionSeen = (s: Session): boolean => {
    if (hookVerdict(s.hook) === "asking") return true;
    try {
      return showsQuestion(s.screen());
    } catch {
      return false;
    }
  };
  /**
   * Whether the prompt may hold the user's unsent text: the dirty mark, unless the screen shows the prompt box empty
   * (an Enter that submitted nothing — an empty prompt, keys only moving around — never gets the hooks' confirmation;
   * TASK-000086). A prompt seen empty clears the mark.
   */
  const unsent = (s: Session): boolean => {
    if (!s.dirty) return false;
    let empty = false;
    try {
      empty = showsEmptyPrompt(s.screen());
    } catch {
      empty = false;
    }
    if (!empty) return true;
    s.dirty = false;
    s.submitted = null;
    return false;
  };
  /** Why Claude Code cannot take typed text now (null: it can), the prompt aside. */
  const blocked = (s: Session): string | null => {
    if (s.ended || s.foreground !== "claude") return NOT_TYPED.stopped;
    if (hookVerdict(s.hook) === "asking" || showsQuestion(s.screen())) return NOT_TYPED.question;
    return null;
  };
  /**
   * Types `line` and Enter into an idle Claude Code under the safe-send rules; null when both were sent, else why
   * not. Waits until the terminal was quiet for TYPE_QUIET_MS (a dialog about to appear is drawn by then), at most
   * TYPE_WAIT_MAX_MS; checks again right before the text and right before the Enter (F-M4-S-04). After `cancelled`
   * nothing more is typed.
   */
  const typeInto = async (
    s: Session,
    line: string,
    cancelled: () => boolean = () => false,
    onText: () => void = () => undefined,
  ): Promise<string | null> => {
    if (/[\x00-\x1f\x7f-\x9f]/.test(line)) return NOT_TYPED.notPlain;
    const check = () => blocked(s) ?? (unsent(s) ? NOT_TYPED.unsent : null);
    const first = check();
    if (first) return first;
    const start = now();
    // Quiet output, and not busy by the hooks (T-HOOK-02); a dialog the hooks report stops the wait at once.
    while (now() - s.lastOutput < TYPE_QUIET_MS || hookVerdict(s.hook) === "busy") {
      if (cancelled()) return NOT_TYPED.cancelled;
      if (s.ended) return NOT_TYPED.stopped;
      if (hookVerdict(s.hook) === "asking") return NOT_TYPED.question;
      if (now() - start > TYPE_WAIT_MAX_MS) return NOT_TYPED.busy;
      await sleep(100);
    }
    if (cancelled()) return NOT_TYPED.cancelled;
    const before = check();
    if (before) return before;
    const inputs = s.inputs;
    // Kodare's own text is in the prompt until its Enter: anything else waits (and a cancelled close leaves it
    // there, unsent).
    s.dirty = true;
    try {
      await s.write(s.bracketed() ? PASTE_START + line + PASTE_END : line);
    } catch (e) {
      // The backend refused (Claude Code no longer in the foreground) or the terminal is gone: nothing was written.
      if (s.inputs === inputs) s.dirty = false;
      return messageOf(e);
    }
    onText();
    await sleep(ENTER_DELAY_MS);
    if (cancelled()) return "Cancelled; the text was typed but Enter was not sent";
    if (s.inputs !== inputs)
      return "You typed into Claude Code's prompt meanwhile; Enter was not sent";
    if (blocked(s) || hookVerdict(s.hook) === "busy")
      return "Claude Code stopped, became busy or asked a question; Enter was not sent";
    try {
      await s.write("\r");
    } catch (e) {
      return `${messageOf(e)} (Enter was not sent)`;
    }
    if (s.inputs === inputs) s.dirty = false;
    return null;
  };

  const running = (projectId: string) =>
    [...sessions.values()].find(
      (x) => x.projectId === projectId && !x.ended && x.foreground === "claude",
    );

  return {
    attach(sessionId, projectId, write, screen, bracketed = () => false, cwd = () => null) {
      const s: Session = {
        projectId,
        foreground: null,
        hook: null,
        lastOutput: now(),
        ended: false,
        dirty: false,
        lead: null,
        submitted: null,
        inputs: 0,
        trace: [],
        write,
        screen,
        bracketed,
        cwd,
      };
      sessions.set(sessionId, s);
      return {
        output() {
          s.lastOutput = now();
        },
        status(foreground, claude = null) {
          s.foreground = foreground;
          s.hook = claude;
          if (
            s.submitted &&
            s.inputs === s.submitted.inputs &&
            submitConfirmed(s.submitted, claude)
          ) {
            s.dirty = false;
            s.submitted = null;
          }
          deps.changed?.(projectId);
        },
        input(data) {
          const kind = classifyInput(data);
          if (kind === "none") return;
          const was = s.dirty;
          queueMicrotask(() => {
            s.trace.push(
              `${kind} ${JSON.stringify(data.slice(0, 24))} question=${questionSeen(s)} hook=${s.hook?.state ?? "-"} dirty ${was}->${s.dirty} screen=${JSON.stringify(
                (() => {
                  try {
                    return s
                      .screen()
                      .split("\n")
                      .filter((l) => l.trim() !== "")
                      .slice(-4);
                  } catch {
                    return ["(unreadable)"];
                  }
                })(),
              )}`,
            );
            if (s.trace.length > 30) s.trace.shift();
          });
          s.inputs++;
          // Keys while one of Claude Code's own questions is on the screen (its folder-trust question, a permission)
          // answer that question — arrows, a digit, Esc — and never reach the prompt behind it: the prompt stays as it
          // was (TASK-000086: Down + Enter on the folder-trust question left the prompt "dirty" for good, and Kodare
          // refused to give an idle Claude Code the initialization line). An Enter is the rule below (RV-02).
          if (kind === "draft" && questionSeen(s)) return;
          // An Enter still waiting for its confirmation: whatever the prompt holds now goes with the next Enter.
          const waiting = s.submitted !== null;
          s.submitted = null;
          const typed = typedText(data);
          if (!s.dirty || waiting) s.lead = typed.charAt(0) || null;
          if (kind === "draft") {
            s.dirty = true;
            return;
          }
          // An Enter clears the prompt only when it went to the prompt: not when it answered one of Claude Code's
          // questions on the screen just before it (RV-02) — the draft is still there then. A screen that cannot be
          // read counts as a question (fail-safe: stays dirty).
          if (questionOnScreen(s)) return;
          const draft = (s.dirty && !waiting) || typed !== "\r";
          // With Kodare's hooks live, an Enter on a draft clears it only once they report the prompt submitted
          // (`submitConfirmed`): a `\` + Enter is a new line in Claude Code's prompt, and other Enters that do not
          // send (a history search, an accepted completion) leave the text there too (D-152 residual, RV-02 rest,
          // T-INV-31). Commands (`/`) and shell mode (`!`) fire no UserPromptSubmit: their Enter clears it at once,
          // as without hooks.
          if (draft && hooksLive(s.hook) && s.lead !== "/" && s.lead !== "!") {
            s.dirty = true;
            s.submitted = { at: now(), inputs: s.inputs, idle: hookVerdict(s.hook) === "idle" };
          } else s.dirty = false;
        },
        dispose() {
          s.ended = true;
          if (sessions.get(sessionId) === s) sessions.delete(sessionId);
          deps.changed?.(projectId);
        },
      };
    },

    async send(projectId, line, signal) {
      if (!sendable(line)) throw new Error("not a single-line slash command; nothing was typed");
      const s = running(projectId);
      if (!s) throw new Error(NOT_TYPED.notRunning);
      const why = await typeInto(s, line, () => signal?.aborted ?? false);
      if (why) throw new Error(why);
    },

    async sendPrompt(projectId, line, paths = [], signal) {
      if (!promptable(line)) throw new Error(`The line is ${NOT_TYPED.notPlain}`);
      if (paths.some((p) => !promptPath(p) || !line.includes(p)))
        throw new Error(NOT_TYPED.pathNotPlain);
      const s = running(projectId);
      if (!s) throw new Error(NOT_TYPED.notRunning);
      const why = await typeInto(s, line, () => signal?.aborted ?? false);
      if (why) throw new Error(why);
    },

    registerStarter(projectId, start) {
      starters.set(projectId, start);
      return () => {
        if (starters.get(projectId) === start) starters.delete(projectId);
      };
    },

    async startWithPrompt(projectId, line, paths = []) {
      if (!promptable(line)) throw new Error(`The line is ${NOT_TYPED.notPlain}`);
      if (paths.some((p) => !promptPath(p) || !line.includes(p)))
        throw new Error(NOT_TYPED.pathNotPlain);
      if (this.upperState(projectId) !== "shell")
        throw new Error("The upper terminal is not at an idle shell prompt; nothing was started.");
      const start = starters.get(projectId);
      if (!start || !start(line))
        throw new Error("The upper terminal is starting; try again in a moment.");
    },

    inputTrace() {
      return [...sessions.values()].flatMap((x) =>
        x.trace.map((line) => `${x.projectId} ${x.foreground ?? "-"} ${line}`),
      );
    },

    upperState(projectId) {
      const live = [...sessions.values()].filter((x) => x.projectId === projectId && !x.ended);
      if (live.some((x) => x.foreground === "claude")) return "claude";
      // The newest session is the terminal as it is now (an older one ends when it is replaced).
      return live.at(-1)?.foreground ?? "none";
    },

    async tell(projectId, line) {
      if (!tellable(line))
        return { typed: false, reason: `The line is ${NOT_TYPED.notPlain}`, textTyped: false };
      const s = running(projectId);
      if (!s) return { typed: false, reason: NOT_TYPED.notRunning, textTyped: false };
      let textTyped = false;
      let why: string | null;
      try {
        // Not now: no wait here (a screen that cannot be read counts as a question).
        why =
          blocked(s) ??
          (unsent(s) ? NOT_TYPED.unsent : null) ??
          (hookVerdict(s.hook) === "busy" ? NOT_TYPED.busy : null);
        if (why) return { typed: false, reason: why, textTyped: false };
        why = await typeInto(s, line, undefined, () => {
          textTyped = true;
        });
      } catch (e) {
        why = messageOf(e);
      }
      return why === null ? { typed: true } : { typed: false, reason: why, textTyped };
    },

    async resume(sessionId, line) {
      if (!resumable(line)) throw new Error(`The resume line is ${NOT_TYPED.notPlain}`);
      const s = sessions.get(sessionId);
      if (!s || s.ended || s.foreground !== "claude") throw new Error(NOT_TYPED.notRunning);
      const why = await typeInto(s, line);
      if (why) throw new Error(why);
    },

    hookStatus(projectId) {
      return running(projectId)?.hook ?? null;
    },

    claudeRunning(projectId) {
      return running(projectId) !== undefined;
    },

    unsent(sessionId) {
      const s = sessions.get(sessionId);
      return !!s && !s.ended && s.foreground === "claude" && unsent(s);
    },

    async save(projectIds) {
      const wanted = new Set(projectIds);
      /** Per project: its worklog file, and each Claude Code with the folder as seen from its directory. */
      const byProject = new Map<
        string,
        { file: FileRef; list: Session[]; dirs: Map<Session, string> }
      >();
      for (const s of sessions.values()) {
        if (!wanted.has(s.projectId) || s.ended || s.foreground !== "claude") continue;
        const worklog = deps.worklog(s.projectId);
        const promptDir = worklog?.promptDir;
        if (!worklog || typeof promptDir !== "string" || !typeable(promptDir)) continue;
        let where: string | null = null;
        try {
          where = s.cwd();
        } catch {
          where = null;
        }
        const dir = lineDir(promptDir, where);
        if (!typeable(dir)) continue;
        const file = { root: worklog.root, path: `${worklog.dir}/worklog.md` };
        const entry = byProject.get(s.projectId) ?? {
          file,
          list: [] as Session[],
          dirs: new Map<Session, string>(),
        };
        entry.list.push(s);
        entry.dirs.set(s, dir);
        byProject.set(s.projectId, entry);
      }
      if (byProject.size === 0) return null;
      const projects = await Promise.all(
        [...byProject].map(async ([projectId, { dirs, file, list }]) => {
          const before = await deps.fingerprint(projectId, file).catch(() => null);
          /** `pending` while typing, `typed`, or why it was not. */
          const typed: string = "pending";
          return { projectId, dirs, list, file, before, changed: false, typed };
        }),
      );

      let stopped = false;
      for (const p of projects)
        void Promise.all(
          p.list.map((s) => typeInto(s, saveLine(p.dirs.get(s) ?? "."), () => stopped)),
        ).then((results) => {
          p.typed = results.some((r) => r === null) ? "typed" : (results[0] ?? NOT_TYPED.stopped);
        });

      const quiet = (p: (typeof projects)[number], t: number) =>
        p.list.every((s) => s.ended || t - s.lastOutput >= SAVE_QUIET_MS);
      const outcomes = (t: number): SaveOutcome[] =>
        projects.map((p) => {
          if (p.typed === "typed")
            return {
              projectId: p.projectId,
              state: p.changed && quiet(p, t) ? "saved" : "timeout",
            };
          return {
            projectId: p.projectId,
            state: "notAsked",
            reason: p.typed === "pending" ? NOT_TYPED.cancelled : p.typed,
          };
        });

      let finish: (o: SaveOutcome[]) => void = () => undefined;
      const done = new Promise<SaveOutcome[]>((resolve) => {
        finish = resolve;
      });
      const started = now();
      let poll: ReturnType<typeof setTimeout> | undefined;
      const end = () => {
        stopped = true;
        clearTimeout(poll);
        finish(outcomes(now()));
      };
      const check = async () => {
        if (stopped) return;
        await Promise.all(
          projects
            .filter((p) => p.typed === "typed" && !p.changed)
            .map(async (p) => {
              const after = await deps.fingerprint(p.projectId, p.file).catch(() => null);
              if (after !== null && after !== p.before) p.changed = true;
            }),
        );
        if (stopped) return;
        const t = now();
        // A session that ended (Claude exited, the terminal restarted) has nothing more to write.
        const settled = projects.every((p) =>
          p.typed === "typed" ? p.changed && quiet(p, t) : p.typed !== "pending",
        );
        if (settled || t - started >= SAVE_MAX_MS) end();
        else poll = setTimeout(() => void check(), SAVE_POLL_MS);
      };
      poll = setTimeout(() => void check(), SAVE_POLL_MS);
      return { projectIds: projects.map((p) => p.projectId), done, stop: end };
    },
  };
}
