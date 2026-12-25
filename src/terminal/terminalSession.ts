// The shell session of one terminal pane. Disposing ends the binding only: the PTY belongs to the project, and the
// backend ends it with the project. Input typed before the session exists is sent once it does.
import type { Terminal } from "@xterm/xterm";
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type {
  AgentId,
  AgentInfo,
  ClaudeStatus,
  ExitInfo,
  Interrupted,
  InterruptedChoice,
  OutdatedClaude,
  SessionStatus,
  SpawnResult,
} from "../ipc/types";
import { agentInfo, nextAgent } from "../state/agents";
import type { TerminalRole } from "../state/layout";
import type { ClaudeInput, ClaudeTracker } from "./claudeInput";
import { promptKeys, type PromptKeys } from "./keys";
import { createRestartGuard, STOPPED_TEXT } from "./restartGuard";
import { createStartupOutput } from "./startupOutput";
import type { StatusPoller } from "./statusPoller";
import { displayName } from "../state/wirePath";
import { monotonic } from "../text/when";

// Bracketed paste, as xterm marks it.
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export type SessionIpc = Pick<
  Ipc,
  | "ptySpawn"
  | "ptyAttach"
  | "ptyWrite"
  | "ptyWriteBinary"
  | "ptyResize"
  | "ptyKill"
  | "ptyCwd"
  | "ptyAck"
  | "ptyClear"
>;

export type SessionTerminal = Pick<
  Terminal,
  | "cols"
  | "rows"
  | "modes"
  | "buffer"
  | "write"
  | "resize"
  | "clear"
  | "onData"
  | "onBinary"
  | "onResize"
>;

export interface TerminalSessionProps {
  projectId: string;
  role: TerminalRole;
  /** Only then WebGL, and only otherwise output counts as unseen. */
  active: boolean;
  /** Relative to the root; validated by the backend. */
  cwd: string | null;
  root?: string;
  /** Relative to the root. */
  onCwd?(cwd: string): void;
  /** Only while the project is in the background. */
  onOutput?(): void;
  onBusy?(busy: boolean): void;
  /** The one that was started, or runs there already. */
  onAgent?(agent: AgentId): void;
  /** Whether it works without the hooks that Kodare tells it things by. */
  onDeaf?(deaf: boolean): void;
  /** Whether the terminal offers to go on with a session that was killed. */
  onInterrupted?(on: boolean): void;
  ipc: SessionIpc;
  status: StatusPoller;
  worklog?: ClaudeInput;
  notify(text: string): void;
  /**
   * The user chose the tool in the upper pane: the first start may run its installer. Later restarts never
   * install.
   */
  install?: boolean;
}

/**
 * Claude Code was started without its resume line (untrusted project). The line's text is not kept: "Read
 * the worklog" asks for it again, as the AI workspace may have been switched.
 */
export interface WithheldResume {
  sessionId: string;
  /** As `ptySpawn` reported it: the line names the worklog from there. */
  cwd: string;
}

interface TerminalSessionEvents {
  /** Null when a session starts or ends. */
  withheld(resume: WithheldResume | null): void;
  /** Null: not (any more), or another program runs. */
  interrupted(session: Interrupted | null): void;
  /** Null when a session starts. */
  outdated(claude: OutdatedClaude | null): void;
  /** Null: not known yet. */
  shellDir(dir: string | null): void;
  /** The screen of a running terminal is drawn, in that terminal's size: `restoring` is over. */
  restored(): void;
  report(what: string, e: unknown): void;
}

interface TerminalSession {
  /** Once the caller's synchronous work is done. */
  begin(): void;
  send(data: string): void;
  /** Down to the line with the cursor. */
  clear(): void;
  /** In its current directory; the backend replaces the session. */
  restart(): void;
  /** In the same session, or in a new one. */
  choose(choice: InterruptedChoice): void;
  foreground(): SessionStatus["foreground"];
  /** Those of the terminal's agent, while it runs. */
  promptKeys(): PromptKeys | null;
  /** Relative to the project root. */
  cwd(): string | null;
  /** While a running terminal's screen is drawn, xterm keeps that terminal's size. */
  restoring(): boolean;
  dispose(): void;
}

/** Not the shell's end: its connection to Kodare was lost, or another window has it. */
const isLost = (info: ExitInfo) => info.code === null && info.signal === null;

export function exitText(info: ExitInfo): string {
  if (isLost(info)) return "\r\n\x1b[90m[Kodare has lost this terminal.]\x1b[0m\r\n";
  const how = info.signal !== null ? `was ended (${info.signal})` : `exited with code ${info.code}`;
  return `\r\n\x1b[90m[The shell ${how}.]\x1b[0m\r\n`;
}

/** Bytes per acknowledgement of written output; the backend pauses the program at 4 MiB unacknowledged. */
export const ACK_BYTES = 128 * 1024;

/** At most 4 UTF-8 bytes each, so a piece stays below the backend's 1 MiB limit. */
export const WRITE_CHUNK_CHARS = 256 * 1024;

/** `max` in UTF-16 units; never between the two halves of a surrogate pair. */
export function chunkText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + max, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--; // keep the pair together
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}

export const START_FAILED_TEXT =
  "\x1b[90m[The terminal could not be started. Press Enter to try again.]\x1b[0m\r\n";

/** Kodare can tell such an agent things, but not this one: what tells it is not there. One whose prompt Kodare reads is typed to. */
export const isDeaf = (claude: ClaudeStatus | null, { abilities }: AgentInfo): boolean =>
  !!claude && claude.unhooked && !abilities.seesPrompt;

/** The agent does not count in its own terminal. One that Kodare cannot follow looks like any program there. */
function countsAsRunning(
  foreground: SessionStatus["foreground"],
  role: TerminalRole,
  followed: boolean,
): boolean {
  if (role === "claude") return foreground === "other" && followed;
  return foreground === "other" || foreground === "claude";
}

const FOCUS_REPORT = /^\x1b\[[IO]$/;

export function sessionText(root: string | undefined, cwd: string, resumed = false): string {
  // Directory names may contain control characters; they must not reach the terminal.
  const dir = displayName(!root ? cwd : cwd === "." ? root : `${root}/${cwd}`);
  const text = resumed
    ? `Same conversation in ${dir}. /clear starts a new one.`
    : `New session in ${dir}`;
  return `\x1b[90m[${text}]\x1b[0m\r\n`;
}

/** One SIGWINCH per drag pause. */
const PTY_RESIZE_DELAY_MS = 100;

/**
 * `props` gives the pane's properties as they are now; project, role, directory, `ipc` and `install` are those of
 * this call.
 */
export function attachTerminalSession(
  t: SessionTerminal,
  props: () => TerminalSessionProps,
  events: TerminalSessionEvents,
): TerminalSession {
  const { projectId, role, cwd, ipc } = props();
  const { report } = events;
  /** Only the first start may install. */
  let install = props().install === true;
  /** Used once. */
  let firstPrompt: string | null = null;
  /** Used once. */
  let choice: InterruptedChoice | undefined;
  let offered: Interrupted | null = null;
  const offer = (session: Interrupted | null) => {
    if (session?.working === offered?.working) return;
    props().onInterrupted?.(session !== null);
    offered = session;
    events.interrupted(session);
  };
  let disposed = false;
  let sessionId: string | null = null;
  let starting = false;
  let pending: (string | Uint8Array)[] = [];
  /** Relative to the root; a restarted shell starts there. */
  let lastCwd: string | null = cwd;
  /** After a crash loop: the next Enter retries. */
  let stopped = false;
  let busy = false;
  let foreground: SessionStatus["foreground"] = "shell";
  let agent: AgentId = "unknown";
  /**
   * The next start looks for a terminal that runs already: from before the page was loaded again, or one that was lost
   * without having ended. Never for a restart the user asked for.
   */
  let look = true;
  let restoring = false;
  /** Something of an earlier shell is in the terminal. */
  let shown = false;
  const guard = createRestartGuard();
  // Writes stay in order. If a piece of a bracketed paste is refused, the end marker is still sent, so the shell
  // never stays in paste mode.
  const send = (id: string, data: string | Uint8Array) => {
    const parts = typeof data === "string" ? chunkText(data, WRITE_CHUNK_CHARS) : [data];
    const bracketed = parts.length > 1 && typeof data === "string" && data.startsWith(PASTE_START);
    let closed = false;
    for (const part of parts) {
      void (typeof part === "string" ? ipc.ptyWrite(id, part) : ipc.ptyWriteBinary(id, part)).catch(
        (e) => {
          report("Could not send input", e);
          if (bracketed && !closed) {
            closed = true;
            void ipc.ptyWrite(id, PASTE_END).catch(() => undefined);
          }
        },
      );
    }
  };
  let unwatch = () => {};
  let tracker: ClaudeTracker | undefined;

  /**
   * Callbacks of an older generation are ignored: a replaced session still reports its exit, which must neither
   * clear the new session nor trigger another restart.
   */
  let generation = 0;
  const clearBusy = () => {
    if (!busy) return;
    busy = false;
    props().onBusy?.(false);
  };
  /** `replacing`: the session to end when the new one cannot start. */
  const start = (dir: string | null, replacing?: string) => {
    const gen = ++generation;
    events.withheld(null);
    events.outdated(null);
    offer(null);
    const current = () => !disposed && gen === generation;
    /** The shell exited before `ptySpawn` resolved: its id must not become the input target. */
    let ended = false;
    /** Output before the spawn result waits, so the "New session" line comes first. */
    let ready = false;
    let early: Uint8Array[] = [];
    let sid: string | null = null;
    let toAck = 0;
    const ack = () => {
      if (!sid || toAck < ACK_BYTES) return;
      void ipc.ptyAck(sid, toAck).catch(() => undefined);
      toAck = 0;
    };
    const writeOut = (bytes: Uint8Array, done?: () => void) =>
      t.write(bytes, () => {
        toAck += bytes.length;
        ack();
        done?.();
      });
    const flushEarly = () => {
      ready = true;
      for (const bytes of early) writeOut(bytes);
      early = [];
    };
    const startup = createStartupOutput();
    starting = true;
    restoring = false;
    let attached = false;
    let screenNext = false;
    /** The size is that of the running terminal, or the pane's since. */
    let drawn = false;
    const handlers: Parameters<SessionIpc["ptySpawn"]>[3] = {
      onScreen: ({ cols, rows }) => {
        if (!current()) return;
        flushEarly();
        screenNext = true;
        // What is there from before is in the screen too.
        if (shown) t.write("\x1bc");
        restoring = true;
        if (cols > 0 && rows > 0) t.resize(cols, rows);
      },
      onData: (bytes) => {
        if (!current()) return;
        if (screenNext) {
          screenNext = false;
          writeOut(bytes, () => {
            if (!current()) return;
            restoring = false;
            drawn = true;
            events.restored();
          });
          return;
        }
        if (ready) writeOut(bytes);
        else early.push(bytes);
        const p = props();
        if (startup.output(monotonic()) && !p.active) p.onOutput?.();
      },
      onExit: (info) => {
        if (!current()) return;
        if (!ready) flushEarly();
        ended = true;
        events.withheld(null);
        offer(null);
        foreground = "shell";
        sessionId = null;
        starting = false;
        unwatch();
        clearBusy();
        t.write(exitText(info));
        look = isLost(info);
        shown = true;
        if (guard.exited(monotonic()) === "restart") {
          start(lastCwd);
        } else {
          stopped = true;
          pending = [];
          t.write(STOPPED_TEXT);
        }
      },
    };
    const prompt = firstPrompt;
    firstPrompt = null;
    const chosen = choice;
    choice = undefined;
    const mayInstall = install;
    install = false;
    const first = chosen ? { choice: chosen } : { install: mayInstall, prompt };
    const spawn = () =>
      ipc.ptySpawn(projectId, role, { cwd: dir, cols: t.cols, rows: t.rows, ...first }, handlers);
    const attachOrSpawn = async () => {
      const running = await ipc.ptyAttach(projectId, role, handlers);
      // After an error it may still run: a new one would end it.
      look = false;
      attached = running !== null;
      return running ?? (disposed ? null : spawn());
    };
    const spawned: Promise<SpawnResult | null> = look ? attachOrSpawn() : spawn();
    spawned
      .then((r) => {
        if (!r) return;
        if (disposed) {
          if (!attached) void ipc.ptyKill(r.sessionId).catch(() => undefined);
          return;
        }
        if (gen !== generation || ended) return;
        sessionId = r.sessionId;
        agent = r.agent;
        sid = r.sessionId;
        starting = false;
        props().onAgent?.(r.agent);
        // One that ran before has no start-up.
        startup.spawned(attached ? -Infinity : monotonic());
        if (!attached) t.write(sessionText(props().root, r.cwd, r.resumed));
        flushEarly();
        ack();
        if (r.notice) props().notify(r.notice);
        if (role === "claude" && r.resumeWithheld)
          events.withheld({ sessionId: r.sessionId, cwd: r.cwd });
        // Claude Code may run again in a terminal that ran before: its status says.
        if (!attached) {
          offer(r.interrupted);
        }
        events.outdated(r.outdated);
        events.shellDir(null);
        if (!attached) {
          // The recorded directory may have been replaced by the root.
          lastCwd = r.cwd;
          props().onCwd?.(r.cwd);
        }
        const id = r.sessionId;
        // Until Claude Code runs in this shell: how that one ends is what counts then.
        let killed = r.interrupted;
        unwatch();
        const track = role === "claude" ? props().worklog?.attach(id, projectId) : undefined;
        tracker = track;
        const stopWatch = props().status.watch(
          id,
          (s) => {
            if (disposed || id !== sessionId) return;
            foreground = s.foreground;
            if (foreground === "claude") killed = null;
            track?.status(s.foreground, s.claude, s.typed);
            props().onDeaf?.(isDeaf(s.claude, agentInfo(r.agent)));
            offer(s.foreground === "shell" ? (killed ?? s.claude?.interrupted ?? null) : null);
            const running = countsAsRunning(s.foreground, role, agentInfo(r.agent).abilities.state);
            if (running !== busy) {
              busy = running;
              props().onBusy?.(running);
            }
            if (s.cwd !== null && s.cwd !== lastCwd) {
              lastCwd = s.cwd;
              props().onCwd?.(s.cwd);
            }
            // The header follows the shell out of the project; only folders inside it are recorded.
            if (s.dir) events.shellDir(s.dir);
          },
          { projectId, role },
        );
        unwatch = () => {
          stopWatch();
          track?.dispose();
          if (tracker === track) tracker = undefined;
        };
        // The pane may have been resized while the shell started. Until a running terminal's screen is drawn a hidden
        // pane has only xterm's default size.
        if (!attached || drawn)
          void ipc.ptyResize(r.sessionId, t.cols, t.rows).catch(() => undefined);
        const queued = pending;
        pending = [];
        for (const data of queued) void send(r.sessionId, data);
      })
      .catch((e) => {
        if (!current()) return;
        starting = false;
        pending = [];
        // A failed start replaced nothing: the old session still runs, out of the user's reach.
        if (replacing) void ipc.ptyKill(replacing).catch(() => undefined);
        // The project was closed while its shell restarted.
        if (toIpcError(e).kind === "UnknownProject") return;
        report("Could not start the terminal", e);
        stopped = true;
        t.write(START_FAILED_TEXT);
      });
  };

  const onData = t.onData((data) => {
    // xterm's answer to a mode in the screen that is drawn: the program did not ask now, and the user did nothing.
    if (restoring && FOCUS_REPORT.test(data)) return;
    if (stopped) {
      if (data === "\r") {
        stopped = false;
        guard.reset();
        start(lastCwd);
      }
      return;
    }
    if (sessionId) void send(sessionId, data);
    else if (starting) pending.push(data);
  });
  // Some mouse reports are not valid UTF-8 (X10 encoding); they travel as bytes.
  const onBinary = t.onBinary((data) => {
    const bytes = Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff);
    if (sessionId) void send(sessionId, bytes);
    else if (starting) pending.push(bytes);
  });
  // xterm reflows at once, but the shell hears of a size only once it has held, so a splitter drag makes programs
  // redraw once, not once per column.
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  const onResize = t.onResize(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (sessionId && !disposed)
        void ipc.ptyResize(sessionId, t.cols, t.rows).catch(() => undefined);
    }, PTY_RESIZE_DELAY_MS);
  });

  /** With `prompt`, Claude Code starts with it as its first prompt; it is never typed into the user's shell. */
  function restartWith(prompt: string | null, answer?: InterruptedChoice): boolean {
    const old = sessionId;
    if (starting) return false;
    firstPrompt = prompt;
    choice = answer;
    look = false;
    // The running session is stale from here: its exit is ignored, and input waits for the new session.
    generation++;
    sessionId = null;
    foreground = "shell";
    starting = true;
    unwatch();
    clearBusy(); // its exit is ignored, so its job state ends here
    stopped = false;
    guard.reset();
    // The first prompt names its files from the project root.
    const dir =
      prompt !== null
        ? Promise.resolve(null)
        : old
          ? ipc
              .ptyCwd(projectId, old)
              .then((d) => d ?? lastCwd)
              .catch(() => lastCwd)
          : Promise.resolve(lastCwd);
    void dir.then((d) => {
      if (disposed) return;
      t.write(
        prompt === null
          ? "\r\n\x1b[90m[Restarting the shell.]\x1b[0m\r\n"
          : `\r\n\x1b[90m[Starting ${nextAgent(projectId).name} with Kodare's line.]\x1b[0m\r\n`,
      );
      start(d, old ?? undefined);
    });
    return true;
  }
  const unregisterStarter =
    role === "claude"
      ? props().worklog?.registerStarter?.(projectId, (line) => restartWith(line))
      : undefined;

  return {
    begin() {
      // React StrictMode's discarded first mount must not start a shell that would replace the real one.
      queueMicrotask(() => {
        if (!disposed && !starting) start(cwd);
      });
    },
    send(data) {
      if (sessionId) send(sessionId, data);
    },
    clear() {
      t.clear();
      if (sessionId) void ipc.ptyClear(sessionId).catch(() => undefined);
    },
    restart: () => void restartWith(null),
    choose: (answer) => void restartWith(null, answer),
    foreground: () => foreground,
    promptKeys: () => promptKeys(agent, foreground),
    cwd: () => lastCwd,
    restoring: () => restoring,
    dispose() {
      disposed = true;
      unregisterStarter?.();
      onData.dispose();
      onBinary.dispose();
      onResize.dispose();
      unwatch();
      clearTimeout(resizeTimer);
    },
  };
}
