// Every line Kodare gives Claude Code, and what is known of each Claude terminal. When typing is safe and how a line goes is
// Rust's to say (`src-tauri/crates/kodare-terminals/src/pty/claude_input/`): the page hands the line over and shows how it
// went.
import { errorText } from "../ipc/errors";
import type { ClaudeStatus, Given, LineKind, SessionStatus, Typed } from "../ipc/types";
import { agentOf } from "../state/agents";

/** How often a line on its way is asked whether it is still wanted. */
export const CALL_OFF_POLL_MS = 100;

export interface ClaudeInputDeps {
  /** `hookStatus(projectId)` may say something else now. */
  changed?(projectId: string): void;
  /** Answered when Claude Code has the line, or cannot get it. */
  give(sessionId: string, name: string, line: string, kind: LineKind): Promise<Given>;
  /** The line `name` is not wanted any more; asked again until it is answered. */
  callOff(name: string): Promise<unknown>;
}

export interface ClaudeTracker {
  status(
    foreground: SessionStatus["foreground"],
    claude?: ClaudeStatus | null,
    typed?: Typed | null,
  ): void;
  dispose(): void;
}

export interface ClaudeInput {
  attach(sessionId: string, projectId: string): ClaudeTracker;
  /** "Read the worklog" in an untrusted project. Rejects with the reason when anything stops it. */
  resume(sessionId: string, line: string): Promise<void>;
  /** No prompt goes to these, nor one that is on its way: they are asked to save before a close. Returns the end of it. */
  hold(projectIds: readonly string[]): () => void;
  /**
   * Types a slash command. Rejects with the reason; aborting `signal` stops the wait. With a signal it waits as
   * long as a tool call that may ask is under way: the user sees that and can cancel.
   */
  send(projectId: string, line: string, signal?: AbortSignal): Promise<void>;
  /**
   * Types a prompt line (`promptable`). Every path in `paths` must be plain (`promptPath`) and in the line.
   * Rejects with the reason, nothing written.
   */
  sendPrompt(
    projectId: string,
    line: string,
    paths?: readonly string[],
    signal?: AbortSignal,
  ): Promise<void>;
  /** `none`: no session, or no report yet. */
  upperState(projectId: string): UpperState;
  /**
   * How the upper pane starts Claude Code again with a first prompt, so the line is never typed into the user's
   * shell. Returns the unregistration.
   */
  registerStarter(projectId: string, start: (line: string) => boolean): () => void;
  /**
   * Starts Claude Code with `line` as its first prompt; only while the terminal's shell is idle. Rejects with the
   * reason, nothing done.
   */
  startWithPrompt(projectId: string, line: string, paths?: readonly string[]): Promise<void>;
  /** Whether the user typed since the question the hooks speak of was put, and none is on the screen. */
  answered(projectId: string): boolean;
  /** Null when Claude Code does not run or was not started with Kodare's hooks. */
  hookStatus(projectId: string): ClaudeStatus | null;
  /** With hooks or without. */
  claudeRunning(projectId: string): boolean;
  /** Whether the prompt may hold text that was not sent; uncertain counts as unsent. */
  unsent(sessionId: string): boolean;
}

/** One line, no control characters, not starting with `/` (a command), `!` (shell mode) or a space. */
export const promptable = (line: string): boolean =>
  /^[^\x00-\x1f\x7f-\x9f/! ][^\x00-\x1f\x7f-\x9f]{0,3999}$/.test(line);

/** Plain names only; a name may start with a dot, but `.` and `..` are refused. */
export const promptPath = (path: string): boolean =>
  /^\/?(?!\.\.?(\/|$))[A-Za-z0-9_.][A-Za-z0-9._-]*(\/(?!\.\.?(\/|$))[A-Za-z0-9_.][A-Za-z0-9._-]*)*$/.test(
    path,
  );

export type UpperState = "claude" | "shell" | "other" | "exited" | "none";

/** Shown in the Claude widget and the close dialog. */
export const notRunning = (projectId: string | null) => `${agentOf(projectId).name} is not running`;
export const NOT_TYPED = {
  cancelled: "Cancelled",
  notPlain: "not a plain single line; nothing was typed",
  pathNotPlain: "A path in the line cannot be typed safely; nothing was typed",
} as const;

interface Session {
  id: string;
  projectId: string;
  foreground: SessionStatus["foreground"] | null;
  hook: ClaudeStatus | null;
  typed: Typed | null;
  ended: boolean;
}

export function createClaudeInput(deps: ClaudeInputDeps): ClaudeInput {
  const sessions = new Map<string, Session>();
  const starters = new Map<string, (line: string) => boolean>();

  const held = new Set<string>();

  const give = async (
    s: Session,
    line: string,
    kind: LineKind,
    cancelled: () => boolean = () => false,
  ): Promise<Given> => {
    if (cancelled()) return { why: NOT_TYPED.cancelled, textTyped: false };
    const name = crypto.randomUUID();
    const poll = setInterval(() => {
      if (cancelled()) void deps.callOff(name).catch(() => undefined);
    }, CALL_OFF_POLL_MS);
    try {
      return await deps.give(s.id, name, line, kind);
    } catch (e) {
      return { why: errorText(e), textTyped: false };
    } finally {
      clearInterval(poll);
    }
  };
  const giveOrThrow = async (...args: Parameters<typeof give>): Promise<void> => {
    const { why } = await give(...args);
    if (why !== null) throw new Error(why);
  };

  const running = (projectId: string) =>
    [...sessions.values()].find(
      (x) => x.projectId === projectId && !x.ended && x.foreground === "claude",
    );

  return {
    attach(sessionId, projectId) {
      const s: Session = {
        id: sessionId,
        projectId,
        foreground: null,
        hook: null,
        typed: null,
        ended: false,
      };
      sessions.set(sessionId, s);
      return {
        status(foreground, claude = null, typed = null) {
          s.foreground = foreground;
          // The same object while it says the same: who shows it is not drawn anew at every report.
          if (JSON.stringify(claude) !== JSON.stringify(s.hook)) s.hook = claude;
          s.typed = typed;
          deps.changed?.(projectId);
        },
        dispose() {
          s.ended = true;
          if (sessions.get(sessionId) === s) sessions.delete(sessionId);
          deps.changed?.(projectId);
        },
      };
    },

    async send(projectId, line, signal) {
      const s = running(projectId);
      if (!s) throw new Error(notRunning(projectId));
      await giveOrThrow(
        s,
        line,
        { kind: "command", idleOnly: false, patient: signal !== undefined },
        () => !!signal?.aborted,
      );
    },

    async sendPrompt(projectId, line, paths = [], signal) {
      if (paths.some((p) => !promptPath(p) || !line.includes(p)))
        throw new Error(NOT_TYPED.pathNotPlain);
      const s = running(projectId);
      if (!s) throw new Error(notRunning(projectId));
      const cancelled = () => !!signal?.aborted || held.has(projectId);
      await giveOrThrow(s, line, { kind: "prompt" }, cancelled);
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
        throw new Error(
          `Another program runs in the ${agentOf(projectId).name} terminal. End it, then try again.`,
        );
      const start = starters.get(projectId);
      if (!start || !start(line))
        throw new Error(
          `The ${agentOf(projectId).name} terminal is starting. Try again in a moment.`,
        );
    },

    upperState(projectId) {
      const live = [...sessions.values()].filter((x) => x.projectId === projectId && !x.ended);
      if (live.some((x) => x.foreground === "claude")) return "claude";
      return live.at(-1)?.foreground ?? "none";
    },

    answered(projectId) {
      return running(projectId)?.typed?.answered ?? false;
    },

    async resume(sessionId, line) {
      const s = sessions.get(sessionId);
      if (!s || s.ended || s.foreground !== "claude")
        throw new Error(notRunning(s?.projectId ?? null));
      await giveOrThrow(s, line, { kind: "resume" });
    },

    hookStatus(projectId) {
      return running(projectId)?.hook ?? null;
    },

    claudeRunning(projectId) {
      return running(projectId) !== undefined;
    },

    unsent(sessionId) {
      const s = sessions.get(sessionId);
      return !!s && s.foreground === "claude" && (s.typed?.unsent ?? false);
    },

    hold(projectIds) {
      for (const id of projectIds) held.add(id);
      return () => {
        for (const id of projectIds) held.delete(id);
      };
    },
  };
}
