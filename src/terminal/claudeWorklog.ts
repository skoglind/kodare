// The rolling worklog seen from the Claude terminals (T-M4-15, REQ-WLOG-04, D-063, D-069), and every line Kodare
// itself types into Claude Code (safe-send v1, T-SAFE-02, D-131 interim rule). Each Claude-role terminal reports its
// output, its foreground program, what its screen shows and the user's own input here.
// - Resume (REQ-WLOG-03) is not typed: the backend starts Claude Code with the resume line as its first prompt
//   (`claude "<line>"`), which Claude Code takes once it is ready, after its own trust question (F-T-M4-15-02).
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
//   was on the screen as it was typed (RV-02): an Enter that answers a dialog leaves the draft in the prompt. The
//   text goes as a bracketed paste when the terminal asked for that mode, and the Enter a moment later as a separate
//   write, after the same checks once more.
// - Claude Code's hooks (T-HOOK-02, J3): when Kodare started Claude Code with its hooks, the status poller reports
//   their state too. `busy` (a turn or tool runs) makes the line wait like output does, and it is not typed when that
//   lasts; `asking` (a permission or elicitation dialog) stops it like a question on the screen; `idle` adds nothing
//   (every other rule still applies). Without hook data — no hooks (an older Claude Code, a `claude` started by hand),
//   no event yet, `ended`, or `unknown` after an Esc / Ctrl+C (an interrupt fires no hook) — the rules above apply
//   as they did before hooks: the hooks never make typing more permissive.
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

/**
 * Whether the visible screen shows one of Claude Code's own questions (its trust and permission dialogs), where typed
 * text and Enter would answer it: a numbered choice with the cursor on it (`❯ 1. Yes`) and at least one more numbered
 * choice, near the bottom of the screen. Words such as "Do you want …" are not enough: Claude's own answer above the
 * input box often asks just that (F-M4-R-01), and the save line must still be typed then.
 */
export const showsQuestion = (screen: string): boolean => {
  const lines = screen
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(-QUESTION_LINES);
  const cursor = lines.findIndex((l) => /^\s*[❯>]\s*\d+\.\s/.test(l));
  if (cursor < 0) return false;
  return lines.some((l, i) => i !== cursor && /^\s*\d+\.\s/.test(l));
};

/**
 * Whether a worklog folder can be typed: relative, or absolute with a leading `/`, of plain names only — the backend
 * only gives such paths (F-T-M4-15-01, D-122); checked again here.
 */
export const typeable = (dir: string): boolean =>
  /^\/?[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/.test(dir);

/** The project's worklog as the close step needs it. */
export type WorklogRef = Pick<WorklogInfo, "root" | "dir" | "promptDir">;

export interface ClaudeWorklogDeps {
  /** The project's worklog folder (with its root); null or undefined while unknown or when it has none. */
  worklog(projectId: string): WorklogRef | null | undefined;
  /** A fingerprint of the file (mtime and size), null when it cannot be read; it changes when the file is written. */
  fingerprint(projectId: string, file: FileRef): Promise<string | null>;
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
   * `pty_write_claude`), `screen` is its visible text, `bracketed` whether the program asked for bracketed paste.
   */
  attach(
    sessionId: string,
    projectId: string,
    write: (data: string) => Promise<unknown>,
    screen: () => string,
    bracketed?: () => boolean,
  ): ClaudeTracker;
  /**
   * Types the save line into the Claude terminals of `projectIds` where Claude Code runs (as last reported) and the
   * project has a worklog folder. Null when there is none (the close goes on at once).
   */
  save(projectIds: readonly string[]): Promise<ClaudeSave | null>;
  /**
   * Types a slash command (`/model sonnet`, `/effort high`, `/compact`) and, a moment later, Enter into the project's Claude terminal
   * (F14-18), under the safe-send rules above. Rejects with the reason when anything stops it.
   */
  send(projectId: string, line: string): Promise<void>;
  /**
   * The hook status of the project's Claude terminal while Claude Code runs there; null when it does not run or was
   * not started with Kodare's hooks.
   */
  hookStatus(projectId: string): ClaudeStatus | null;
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
  /** Counts the user's inputs, so typing between Kodare's text and its Enter is noticed. */
  inputs: number;
  write(data: string): Promise<unknown>;
  screen(): string;
  bracketed(): boolean;
}

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e);

export function createClaudeWorklog(deps: ClaudeWorklogDeps): ClaudeWorklog {
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, Session>();

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Whether a question of Claude Code's is on the screen; true when the screen cannot be read. */
  const questionOnScreen = (s: Session): boolean => {
    try {
      return showsQuestion(s.screen());
    } catch {
      return true;
    }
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
  ): Promise<string | null> => {
    if (/[\x00-\x1f\x7f-\x9f]/.test(line)) return NOT_TYPED.notPlain;
    const check = () => blocked(s) ?? (s.dirty ? NOT_TYPED.unsent : null);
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
    attach(sessionId, projectId, write, screen, bracketed = () => false) {
      const s: Session = {
        projectId,
        foreground: null,
        hook: null,
        lastOutput: now(),
        ended: false,
        dirty: false,
        inputs: 0,
        write,
        screen,
        bracketed,
      };
      sessions.set(sessionId, s);
      return {
        output() {
          s.lastOutput = now();
        },
        status(foreground, claude = null) {
          s.foreground = foreground;
          s.hook = claude;
        },
        input(data) {
          const kind = classifyInput(data);
          if (kind === "none") return;
          s.inputs++;
          if (kind === "draft") s.dirty = true;
          // An Enter clears the prompt only when it went to the prompt: not when it answered one of Claude Code's
          // questions on the screen just before it (RV-02) — the draft is still there then. A screen that cannot be
          // read counts as a question (fail-safe: stays dirty).
          else if (!questionOnScreen(s)) s.dirty = false;
        },
        dispose() {
          s.ended = true;
          if (sessions.get(sessionId) === s) sessions.delete(sessionId);
        },
      };
    },

    async send(projectId, line) {
      if (!sendable(line)) throw new Error("not a single-line slash command; nothing was typed");
      const s = running(projectId);
      if (!s) throw new Error(NOT_TYPED.notRunning);
      const why = await typeInto(s, line);
      if (why) throw new Error(why);
    },

    hookStatus(projectId) {
      return running(projectId)?.hook ?? null;
    },

    unsent(sessionId) {
      const s = sessions.get(sessionId);
      return !!s && !s.ended && s.foreground === "claude" && s.dirty;
    },

    async save(projectIds) {
      const wanted = new Set(projectIds);
      const byProject = new Map<string, { dir: string; file: FileRef; list: Session[] }>();
      for (const s of sessions.values()) {
        if (!wanted.has(s.projectId) || s.ended || s.foreground !== "claude") continue;
        const worklog = deps.worklog(s.projectId);
        const dir = worklog?.promptDir;
        if (!worklog || typeof dir !== "string" || !typeable(dir)) continue;
        const file = { root: worklog.root, path: `${worklog.dir}/worklog.md` };
        const entry = byProject.get(s.projectId) ?? { dir, file, list: [] };
        entry.list.push(s);
        byProject.set(s.projectId, entry);
      }
      if (byProject.size === 0) return null;
      const projects = await Promise.all(
        [...byProject].map(async ([projectId, { dir, file, list }]) => {
          const before = await deps.fingerprint(projectId, file).catch(() => null);
          /** `pending` while typing, `typed`, or why it was not. */
          const typed: string = "pending";
          return { projectId, dir, list, file, before, changed: false, typed };
        }),
      );

      let stopped = false;
      for (const p of projects)
        void Promise.all(p.list.map((s) => typeInto(s, saveLine(p.dir), () => stopped))).then(
          (results) => {
            p.typed = results.some((r) => r === null) ? "typed" : (results[0] ?? NOT_TYPED.stopped);
          },
        );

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
