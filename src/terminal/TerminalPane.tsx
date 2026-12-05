// A live terminal (T-M2-04): xterm.js bound to one backend PTY session (REQ-TERM-01..04, -07, -13; ADR-0003).
//
// - The PTY starts when the pane mounts — also in a background project (AC-M2-23) — at the fitted size, or xterm's
//   default size while hidden (never 0×0, AC-M2-16). Input typed before the session exists is sent once it does.
// - The terminal is fitted whenever its size changes, but never while hidden (inactive project, zoomed sibling): a
//   hidden element measures 0×0 and fitting it would shrink the PTY to a minimum size.
// - WebGL renders only while the project is visible (the browser allows few WebGL contexts); otherwise, and after a
//   lost context, xterm's DOM renderer is used without losing content (AC-M2-26).
// - Web addresses and project paths in the output open on Ctrl+click (links.ts), and Ctrl+Shift+F searches the
//   scrollback (TerminalFind.tsx; T-INV-58, UX-09).
// - Unmounting disposes the view only. The PTY belongs to the project: the backend ends it with the project.
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { ContextMenu } from "../ui/ContextMenu";
import {
  CLAUDE_NEWLINE,
  CTRL_V,
  ctrlVOutcome,
  isShiftEnter,
  sanitizePaste,
  terminalKeyAction,
} from "./keys";
import { shortcutLabel } from "../ui/shortcuts";
import { createRestartGuard, STOPPED_TEXT } from "./restartGuard";
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { ExitInfo, SessionStatus } from "../ipc/types";
import type { StatusPoller } from "./statusPoller";
import type { ClaudeTracker, ClaudeWorklog } from "./claudeWorklog";
import type { TerminalRole } from "../state/layout";
import { homeFolders, tildePath } from "../state/homeFolder";
import { minimumContrast, terminalTheme } from "./terminalTheme";
import { fontFamilyOf, lookStore, themeStore } from "../ui/appearance";
import { visible } from "../widgets/git/visible";
import { attachLinks, type TerminalLinkTarget } from "./links";
import { HIGHLIGHT_LIMIT, TerminalFind } from "./TerminalFind";
import { isTrusted, NO_TRUST, type ProjectTrustStore } from "../state/projectTrust";

export type TerminalIpc = Pick<
  Ipc,
  | "ptySpawn"
  | "ptyWrite"
  | "ptyWriteClaude"
  | "ptyWriteBinary"
  | "ptyResize"
  | "ptyKill"
  | "ptyCwd"
  | "ptyAck"
  | "clipboardRead"
  | "clipboardWrite"
  | "worklogResumeLine"
>;

export interface TerminalPaneProps {
  projectId: string;
  role: TerminalRole;
  /** Accessible name ("Claude Code" / "Personal"), shown in the pane's slim header with the shell's folder (F14-09);
   * no tooltip (F14-19). */
  title: string;
  /** Whether the project is the visible one (WebGL only then). */
  active: boolean;
  /** Directory recorded in project.json, relative to the root; validated by the backend. */
  cwd: string | null;
  /** The project root, for the "New session in <dir>" line (AC-M2-25). */
  root?: string;
  /** The shell's directory changed (relative to the root): recorded in project.json (REQ-TERM-11). */
  onCwd?(cwd: string): void;
  /** Output arrived while the project is in the background (unseen-output marker, AC-M2-24). */
  onOutput?(): void;
  /** Whether a foreground job runs in this terminal (running-job marker, AC-M2-24). */
  onBusy?(busy: boolean): void;
  fontSize: number;
  scrollback: number;
  ipc: TerminalIpc;
  /** The shared status poller (foreground program and directory, F-M2-A-02). */
  status: StatusPoller;
  /** The worklog lines for Claude Code (T-M4-15): told about a Claude terminal's output and foreground program. */
  worklog?: ClaudeWorklog;
  notify(text: string): void;
  zoomed: boolean;
  toggleZoom(): void;
  /**
   * The user chose Claude Code in the upper pane's "Choose AI tool" (T-INV-11, D-023 amended): the first start may run
   * its installer when it is missing. Later restarts never install.
   */
  install?: boolean;
  /**
   * Ctrl+click on a link in the output (T-INV-58, D-198): opens a web address or a project file (at its line). Without
   * it links are not shown.
   */
  links?: TerminalLinks;
  /**
   * The project's trust as the frontend knows it (D-135): the withheld-resume bar follows it (TASK-000116). Without it
   * the project counts as untrusted.
   */
  trust?: ProjectTrustStore;
}

/** What links in terminal output need from the app (T-INV-58). */
export interface TerminalLinks {
  /** Whether `path` (a wire path) is a file of the project. */
  isFile(projectId: string, path: string): Promise<boolean>;
  open(projectId: string, target: TerminalLinkTarget): void;
}

/** What the pane's context menu and keys can ask the running terminal to do. */
interface PaneActions {
  copy(): void;
  paste(which: "clipboard" | "primary"): void;
  restart(): void;
  clear(): void;
  hasSelection(): boolean;
  find(): void;
}

/** The find bar's state: the text it starts with and a counter that refocuses it. */
interface FindState {
  initial: string;
  request: number;
}

/**
 * The worklog resume line Claude Code of `sessionId` was not started with (untrusted project, T-INV-30). Its text is
 * not kept: it named the AI workspace of the session's start, and "Resume anyway" asks for the line again, named from
 * the AI workspace effective then (TASK-000106).
 */
interface Withheld {
  sessionId: string;
  /** Where the session started (as `ptySpawn` reported it): the typed line names the worklog from there. */
  cwd: string;
  /** "Resume anyway" is typing it. */
  sending: boolean;
}

/**
 * The resume bar's text. Trusting the project while the bar shows (TASK-000116) does not reach the Claude Code that
 * already runs: it was started without the line, so the bar stays with "Resume anyway" and says that the next start
 * asks by itself. (To remove the bar on trust instead, clear `withheld` when `trusted` turns true in TerminalPane.)
 * Revoking trust again shows the first text: the next start would withhold the line again.
 */
export function resumeBarText(trusted: boolean): string {
  return trusted
    ? "Claude Code started before this project was trusted, so it was not asked to read its worklog. Its next start asks by itself."
    : "This project is not trusted, so Claude Code was not asked to read its worklog.";
}

/**
 * The Claude pane's bar for a resume line the backend withheld because the project is not trusted (T-INV-30,
 * DEC-000013 `resume_trusted`): "Resume anyway" types it into Claude Code under the safe-send rules. It floats over
 * the terminal, like the find bar, so it never resizes the PTY.
 */
export function ResumeBar(props: {
  sending: boolean;
  /** Whether the project is trusted now (it was not when this session started). */
  trusted: boolean;
  onResume(): void;
  onDismiss(): void;
}) {
  return (
    <div className="terminal-resume" role="group" aria-label="Worklog resume" data-keeps-focus="">
      <span className="terminal-resume__text">{resumeBarText(props.trusted)}</span>
      <button type="button" disabled={props.sending} onClick={props.onResume}>
        {props.sending ? "Resuming…" : "Resume anyway"}
      </button>
      <button type="button" aria-label="Dismiss" title="Dismiss" onClick={props.onDismiss}>
        ×
      </button>
    </div>
  );
}

/** The terminal's selection as the find bar's first text, when it is one short line. */
export function findSeed(selection: string): string {
  return selection.length > 0 && selection.length <= 200 && !/[\r\n]/.test(selection)
    ? selection
    : "";
}

/** Text shown in the terminal when its shell ended. */
export function exitText(info: ExitInfo): string {
  const how =
    info.signal !== null
      ? `was ended (${info.signal})`
      : `exited with code ${info.code ?? "unknown"}`;
  return `\r\n\x1b[2m[The shell ${how}.]\x1b[0m\r\n`;
}

/**
 * Start-up output (prompt, motd, Claude Code drawing its first screen) does not count as unseen output (D-022): the
 * start-up ends at the first pause of OUTPUT_QUIET_MS after the first output, or OUTPUT_SETTLE_MAX_MS after the spawn
 * result at the latest. Measured from the spawn result, so slow prompts under load are covered (F-T-M2-07-01), and
 * from the first output, so a program that is silent for a while before drawing is covered too (F-M2-R-02).
 */
export const OUTPUT_QUIET_MS = 400;
export const OUTPUT_SETTLE_MAX_MS = 5000;

/**
 * Output is acknowledged to the backend after xterm has written it, in steps of this many bytes; the backend pauses
 * the program when 4 MiB are unacknowledged (flow control, AC-M2-11).
 */
export const ACK_BYTES = 128 * 1024;

/** Characters per `pty_write`: at most 4 UTF-8 bytes each, so a piece stays below the backend's 1 MiB limit. */
export const WRITE_CHUNK_CHARS = 256 * 1024;

/** Splits `text` into pieces of at most `max` UTF-16 units, never between the two halves of a surrogate pair. */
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

/** Shown when a shell could not be started; Enter retries (F-M2-Q-01). */
export const START_FAILED_TEXT =
  "\x1b[2m[The terminal could not be started. Press Enter to try again.]\x1b[0m\r\n";

/** Bracketed-paste markers (xterm adds them when the program asked for them). */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * The text on the terminal's live screen (its bottom rows), for the worklog's dialog check (F-T-M4-15-02). Not the rows
 * in view: with the view scrolled up, a question waiting at the bottom would be missed and answered (F-M4-Q-01).
 */
export function visibleText(t: Pick<Terminal, "buffer" | "rows">): string {
  try {
    const buffer = t.buffer.active;
    const lines: string[] = [];
    for (let y = buffer.baseY; y < buffer.baseY + t.rows; y++)
      lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
    return lines.join("\n");
  } catch {
    return "";
  }
}

/** Whether a foreground program counts for the running-job tab marker: Claude Code does not in its own terminal. */
export function countsAsRunning(
  foreground: SessionStatus["foreground"],
  role: TerminalRole,
): boolean {
  return foreground === "other" || (foreground === "claude" && role !== "claude");
}

/** The dim one-line marker written when a shell starts (AC-M2-25). */
export function sessionText(root: string | undefined, cwd: string): string {
  // Directory names may contain control characters (ESC, BEL); they must not reach the terminal (F-T-M2-07-06).
  const dir = (!root ? cwd : cwd === "." ? root : `${root}/${cwd}`).replace(
    /[\x00-\x1f\x7f-\x9f]/g,
    "?",
  );
  return `\x1b[2m[New session in ${dir}]\x1b[0m\r\n`;
}

/** How long a new terminal size must hold before the shell is told (one SIGWINCH per drag pause, D-096). */
export const PTY_RESIZE_DELAY_MS = 100;

/**
 * Draws all rows at once. A resize clears xterm's canvas and its own redraw waits for the next animation frame, so
 * every column change during a splitter drag showed one blank frame (flicker, manual check AC-M1-01). Uses xterm's
 * private render service, as the fit addon does; without it the debounced redraw still follows.
 */
export function renderNow(t: Terminal): void {
  type Core = {
    _core?: { _renderService?: { _renderRows?: (start: number, end: number) => void } };
  };
  try {
    (t as unknown as Core)._core?._renderService?._renderRows?.(0, t.rows - 1);
  } catch {
    // The debounced redraw follows.
  }
}

/** A pane can be fitted only when it is laid out (a hidden element measures 0×0). */
export function canFit(width: number, height: number): boolean {
  return width > 0 && height > 0;
}

/**
 * The folder the header shows: absolute, with the user's home folder (as the backend names it, T-INV-57) as `~`;
 * control characters as "?", direction overrides and invisible characters as U+FFFD (`visible()`, F-M13-S-09).
 * `shell`, the shell's own folder from the status (absolute, anywhere, TASK-000131), wins over the recorded `cwd`.
 */
export function headerDir(
  root: string | undefined,
  cwd: string | null,
  homes: readonly string[] = homeFolders(),
  shell: string | null = null,
): string {
  const rel = cwd ?? ".";
  const dir = shell ?? (!root ? rel : rel === "." ? root : `${root}/${rel}`);
  return visible(tildePath(dir, homes).replace(/[\x00-\x1f\x7f-\x9f]/g, "?"));
}

/**
 * The pane's slim header: its name and the shell's folder (F14-09); also above the gate and the AI-tool pane. `dir`:
 * where the running shell is (also outside the project); without it the recorded folder.
 */
export function TerminalHeader(props: {
  title: string;
  root?: string;
  cwd: string | null;
  dir?: string | null;
}) {
  return (
    <div className="terminal__header">
      <span className="terminal__name">{props.title}</span>
      <span className="terminal__dir">
        {headerDir(props.root, props.cwd, undefined, props.dir ?? null)}
      </span>
    </div>
  );
}

export function TerminalPane(props: TerminalPaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const webgl = useRef<WebglAddon | null>(null);
  /** Fits the terminal to its pane when it is laid out (also after a font change, which changes the cell size). */
  const refit = useRef<(() => void) | null>(null);
  const actions = useRef<PaneActions | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const [find, setFind] = useState<FindState | null>(null);
  /** The resume line the backend withheld in an untrusted project, for "Resume anyway" (T-INV-30). */
  const [withheld, setWithheld] = useState<Withheld | null>(null);
  /** The running shell's folder from the status poller, anywhere (the header, TASK-000131); null: not known yet. */
  const [shellDir, setShellDir] = useState<string | null>(null);
  /** Whether the project is trusted now: the resume bar's text follows it (TASK-000116). */
  const trusted = useStore(props.trust ?? NO_TRUST, (s) => isTrusted(s.byProject[props.projectId]));
  /** Whether the find bar is open: the matches it selects do not become the primary selection. */
  const finding = useRef(false);
  finding.current = find !== null;
  const latest = useRef(props);
  latest.current = props;
  // The window's light/dark theme (T-THEME-d, TH-04): the terminal's colours follow it live.
  const theme = useStore(themeStore, (s) => s.theme);
  // The font and cursor of the settings (T-INV-73, SET-08): followed live.
  const font = useStore(lookStore, (s) => s.look.terminal);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const { projectId, role, cwd, ipc, scrollback, fontSize } = latest.current;
    /** Only the first start after "Choose AI tool" may install (T-INV-11). */
    let install = latest.current.install === true;
    /** The next start's first prompt for Claude Code (the initialization line, TASK-000073); used once. */
    let firstPrompt: string | null = null;
    const t = new Terminal({
      // T-INV-73 (SET-08): the font and cursor of the settings, followed live below.
      fontFamily: fontFamilyOf(lookStore.getState().look.terminal.fontFamily),
      cursorStyle: lookStore.getState().look.terminal.cursorStyle,
      cursorBlink: lookStore.getState().look.terminal.cursorBlink,
      fontSize,
      scrollback,
      theme: terminalTheme(),
      minimumContrastRatio: minimumContrast(themeStore.getState().theme),
      // The search addon highlights matches with decorations, which xterm counts as proposed API (T-INV-58).
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    const finder = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT });
    t.loadAddon(finder);
    search.current = finder;
    t.open(el);
    term.current = t;

    let disposed = false;
    let sessionId: string | null = null;
    let starting = false;
    let pending: (string | Uint8Array)[] = [];
    /** Last known directory of the shell (relative to the root); a restarted shell starts there. */
    let lastCwd: string | null = cwd;
    /** Set after a crash loop: the next Enter retries (AC-M2-22). */
    let stopped = false;
    /** Last running-job state reported through `onBusy`. */
    let busy = false;
    /** The foreground program, from the status poller (Shift+Enter, D-065). */
    let foreground: SessionStatus["foreground"] = "shell";
    const guard = createRestartGuard();
    const report = (what: string, e: unknown) =>
      latest.current.notify(`${what}: ${toIpcError(e).message}`);
    // Large pastes go in pieces below the backend's 1 MiB limit per write (F-T-M2-08-06); writes stay in order. If a
    // piece of a bracketed paste is refused, the end marker is still sent, so the shell never stays in paste mode.
    const send = (id: string, data: string | Uint8Array) => {
      // The user's own input: Claude Code's prompt may now hold unsent text (T-SAFE-02).
      tracker?.input(typeof data === "string" ? data : String.fromCharCode(...data));
      const parts = typeof data === "string" ? chunkText(data, WRITE_CHUNK_CHARS) : [data];
      const bracketed =
        parts.length > 1 && typeof data === "string" && data.startsWith(PASTE_START);
      let closed = false;
      for (const part of parts) {
        void (
          typeof part === "string" ? ipc.ptyWrite(id, part) : ipc.ptyWriteBinary(id, part)
        ).catch((e) => {
          report("Could not send input", e);
          if (bracketed && !closed) {
            closed = true;
            void ipc.ptyWrite(id, PASTE_END).catch(() => undefined);
          }
        });
      }
    };
    /** Stops status reports for the current session. */
    let unwatch = () => {};
    /** The worklog tracker of the running Claude-role session (T-M4-15); ends with `unwatch`. */
    let tracker: ClaudeTracker | undefined;

    /**
     * Each start is a generation. Callbacks of an older generation are ignored: a session replaced by "Restart
     * shell" or an automatic restart still reports its exit (the backend kills it), and that exit must neither
     * clear the new session nor trigger another restart (F-T-M2-06-01).
     */
    let generation = 0;
    const clearBusy = () => {
      if (!busy) return;
      busy = false;
      latest.current.onBusy?.(false);
    };
    /** `replacing`: the session "Restart shell" replaces; ended when the new one cannot start (F-M2-Q-01). */
    const start = (dir: string | null, replacing?: string) => {
      const gen = ++generation;
      // A new session: the old one's withheld resume line is gone with it.
      setWithheld(null);
      const current = () => !disposed && gen === generation;
      /** The shell exited before `ptySpawn` resolved: its id must not become the input target. */
      let ended = false;
      /** Output that arrives before the spawn result waits, so the "New session" line comes first. */
      let ready = false;
      let early: Uint8Array[] = [];
      /** This start's session id once known; written output is acknowledged to it. */
      let sid: string | null = null;
      let toAck = 0;
      const writeOut = (bytes: Uint8Array) =>
        t.write(bytes, () => {
          toAck += bytes.length;
          if (sid && toAck >= ACK_BYTES) {
            void ipc.ptyAck(sid, toAck).catch(() => undefined);
            toAck = 0;
          }
        });
      const flushEarly = () => {
        ready = true;
        for (const bytes of early) writeOut(bytes);
        early = [];
      };
      /** Start-up output phase (see OUTPUT_QUIET_MS): set when the spawn result arrives. */
      let readyAt: number | null = null;
      let lastOutputAt = 0;
      let seenOutput = false;
      let settled = false;
      const countsAsUnseen = () => {
        const now = Date.now();
        if (!settled && readyAt !== null) {
          settled =
            (seenOutput && now - lastOutputAt >= OUTPUT_QUIET_MS) ||
            now - readyAt >= OUTPUT_SETTLE_MAX_MS;
        }
        seenOutput = true;
        lastOutputAt = now;
        return settled;
      };
      starting = true;
      const handlers: Parameters<TerminalIpc["ptySpawn"]>[5] = {
        onData: (bytes) => {
          if (!current()) return;
          if (ready) writeOut(bytes);
          else early.push(bytes);
          tracker?.output();
          const p = latest.current;
          if (countsAsUnseen() && !p.active) p.onOutput?.();
        },
        onExit: (info) => {
          if (!current()) return;
          if (!ready) flushEarly();
          ended = true;
          setWithheld(null);
          sessionId = null;
          starting = false;
          unwatch();
          clearBusy();
          t.write(exitText(info));
          // REQ-TERM-12: restart in the last directory, unless the shell keeps exiting.
          if (guard.exited(Date.now()) === "restart") {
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
      const spawned =
        prompt !== null
          ? ipc.ptySpawn(projectId, role, dir, t.cols, t.rows, handlers, install, prompt)
          : install
            ? ipc.ptySpawn(projectId, role, dir, t.cols, t.rows, handlers, true)
            : ipc.ptySpawn(projectId, role, dir, t.cols, t.rows, handlers);
      install = false;
      spawned
        .then((r) => {
          if (disposed) {
            void ipc.ptyKill(r.sessionId).catch(() => undefined);
            return;
          }
          if (gen !== generation || ended) return;
          sessionId = r.sessionId;
          sid = r.sessionId;
          starting = false;
          readyAt = Date.now();
          t.write(sessionText(latest.current.root, r.cwd));
          flushEarly();
          if (r.notice) latest.current.notify(r.notice);
          // Not trusted: Claude Code started without the worklog resume line; the pane offers it (T-INV-30).
          if (role === "claude" && r.resumeWithheld)
            setWithheld({ sessionId: r.sessionId, cwd: r.cwd, sending: false });
          // Where the shell really started (the recorded directory may have been replaced by the root).
          lastCwd = r.cwd;
          setShellDir(null);
          latest.current.onCwd?.(r.cwd);
          // Running-job marker (AC-M2-24) and directory changes (REQ-TERM-11), from the shared poller.
          const id = r.sessionId;
          unwatch();
          const track =
            role === "claude"
              ? latest.current.worklog?.attach(
                  id,
                  projectId,
                  // Kodare's own lines: written only while Claude Code is the foreground (S-A2).
                  (data) => ipc.ptyWriteClaude(id, data),
                  () => visibleText(t),
                  () => t.modes.bracketedPasteMode,
                  // Where Claude Code runs, for the worklog folder its lines name (STAB-17).
                  () => lastCwd,
                )
              : undefined;
          tracker = track;
          const stopWatch = latest.current.status.watch(
            id,
            (s) => {
              if (disposed || id !== sessionId) return;
              foreground = s.foreground;
              track?.status(s.foreground, s.claude);
              const running = countsAsRunning(s.foreground, role);
              if (running !== busy) {
                busy = running;
                latest.current.onBusy?.(running);
              }
              if (s.cwd !== null && s.cwd !== lastCwd) {
                lastCwd = s.cwd;
                latest.current.onCwd?.(s.cwd);
              }
              // The header follows the shell out of the project too; only folders inside it are recorded.
              if (s.dir) setShellDir(s.dir);
            },
            { projectId, role },
          );
          unwatch = () => {
            stopWatch();
            track?.dispose();
            if (tracker === track) tracker = undefined;
          };
          // The pane may have been resized while the shell started.
          void ipc.ptyResize(r.sessionId, t.cols, t.rows).catch(() => undefined);
          const queued = pending;
          pending = [];
          for (const data of queued) void send(r.sessionId, data);
        })
        .catch((e) => {
          if (!current()) return;
          starting = false;
          pending = [];
          // The old session is still running in the backend (it is replaced only by a successful start): end it, so
          // nothing keeps running out of reach (F-M2-Q-01).
          if (replacing) void ipc.ptyKill(replacing).catch(() => undefined);
          // The project was closed while its shell restarted: nothing to report (F-T-M2-06-02).
          if (toIpcError(e).kind === "UnknownProject") return;
          report("Could not start the terminal", e);
          // Enter tries again (also "Restart shell").
          stopped = true;
          t.write(START_FAILED_TEXT);
        });
    };

    const onData = t.onData((data) => {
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
    // xterm reflows at once; the shell hears of the new size only once the size has held for PTY_RESIZE_DELAY_MS, so
    // a splitter drag makes programs such as Claude Code redraw once, not once per column (manual check AC-M1-01,
    // D-096).
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const onResize = t.onResize(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (sessionId && !disposed)
          void ipc.ptyResize(sessionId, t.cols, t.rows).catch(() => undefined);
      }, PTY_RESIZE_DELAY_MS);
    });

    const measure = () => {
      const r = el.getBoundingClientRect();
      if (!canFit(r.width, r.height)) return;
      const [cols, rows] = [t.cols, t.rows];
      fit.fit();
      // A new grid size clears the canvas; drawn at once, a splitter drag shows no blank frame (AC-M1-01).
      if (t.cols !== cols || t.rows !== rows) renderNow(t);
    };
    refit.current = measure;
    measure();
    // The shell starts at once, also in a hidden (background) project — at the fitted size, or xterm's default size
    // until the pane is first shown (never 0×0). Deferred by a microtask, so React StrictMode's discarded first mount
    // never starts a shell that would replace the real one.
    queueMicrotask(() => {
      if (!disposed && !starting) start(cwd);
    });

    // Copy / paste (REQ-TERM-05, F14-09): Ctrl+V and Ctrl+Shift+C/V are taken from the shell, Ctrl+C only while text is
    // selected; everything else reaches it. Ctrl+V is contextual (J6): it may still send ^V to the program.
    const copy = () => {
      const text = t.getSelection();
      if (text) ipc.clipboardWrite("clipboard", text).catch((e) => report("Could not copy", e));
    };
    /** `orSend`: a clipboard without text sends Ctrl+V instead (Claude Code attaches an image itself, J6). */
    const paste = (which: "clipboard" | "primary", orSend = false) => {
      ipc
        .clipboardRead(which)
        .then((text) => {
          // xterm adds bracketed-paste markers when the program asked for them; control characters in the text
          // could end that mode early and run the rest as typed input, so they are removed (F-T-M2-05-01).
          const clean = text ? sanitizePaste(text) : "";
          if (disposed) return;
          if (clean) t.paste(clean);
          else if (orSend && text == null && sessionId) void send(sessionId, CTRL_V);
        })
        .catch((e) => report("Could not paste", e));
    };
    /** Plain Ctrl+V (J6, D-147): Claude Code → paste (or ^V for an image); the alternate screen → ^V; else paste. */
    const contextPaste = () => {
      const outcome = ctrlVOutcome(foreground, t.buffer.active.type === "alternate");
      if (outcome === "send") {
        if (sessionId) void send(sessionId, CTRL_V);
      } else paste("clipboard", outcome === "pasteOrSend");
    };
    t.attachCustomKeyEventHandler((e) => {
      // Shift+Enter is a new line in Claude Code's prompt (D-065); elsewhere it stays a plain Enter.
      if (isShiftEnter(e) && foreground === "claude") {
        if (e.type === "keydown") {
          e.preventDefault();
          if (sessionId) void send(sessionId, CLAUDE_NEWLINE);
        }
        return false;
      }
      const action = terminalKeyAction(e, t.hasSelection());
      if (!action) return true;
      if (e.type === "keydown") {
        e.preventDefault();
        if (action === "find") actions.current?.find();
        else if (action === "copy") {
          copy();
          // Copied: the selection goes, so the next Ctrl+C interrupts again (F14-09).
          if (!e.shiftKey) t.clearSelection();
        } else if (action === "contextPaste") contextPaste();
        else paste("clipboard");
      }
      return false;
    });

    // Primary selection (REQ-TERM-06): selecting sets it; middle-click pastes it — unless the program (e.g. vim with
    // the mouse enabled) receives mouse events itself.
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    const onSelection = t.onSelectionChange(() => {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        if (finding.current) return; // a match the find bar selected
        const text = t.getSelection();
        if (text) void ipc.clipboardWrite("primary", text).catch(() => undefined);
      }, 100);
    });
    const mouseTracked = () => t.modes.mouseTrackingMode !== "none";
    const onMouseDown = (e: MouseEvent) => {
      // Stops WebKit's own middle-click paste into xterm's hidden input field (it would paste twice).
      if (e.button === 1 && !mouseTracked()) e.preventDefault();
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 1 && !mouseTracked()) {
        e.preventDefault();
        paste("primary");
      }
    };
    // Native paste events (Shift+Insert, WebKit's own paste) would reach xterm unsanitised: they take the same path
    // as Ctrl+Shift+V (F-M2-S-01).
    const onPasteEvent = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const clean = sanitizePaste(e.clipboardData?.getData("text/plain") ?? "");
      if (clean && !disposed) t.paste(clean);
    };
    el.addEventListener("mousedown", onMouseDown, true);
    el.addEventListener("mouseup", onMouseUp, true);
    el.addEventListener("paste", onPasteEvent, true);

    // Links in the output (T-INV-58): only with the app's link handling, and only on Ctrl+click.
    let detachLinks = () => {};
    if (latest.current.links)
      detachLinks = attachLinks(t, {
        root: () => latest.current.root,
        cwd: () => lastCwd,
        isFile: (path) => latest.current.links?.isFile(projectId, path) ?? Promise.resolve(false),
        open: (target) => latest.current.links?.open(projectId, target),
        refuse: (reason) => latest.current.notify(`Could not follow the link: ${reason}`),
        hint: (text) => {
          if (text === null) el.removeAttribute("title");
          else el.title = text;
        },
      });
    // Never xterm's own OSC 8 handling (a confirm() and window.open).
    else t.options.linkHandler = { activate: () => undefined };

    actions.current = {
      copy,
      paste,
      find: () =>
        setFind((f) => ({
          initial: f?.initial ?? findSeed(t.getSelection()),
          request: (f?.request ?? 0) + 1,
        })),
      clear: () => t.clear(),
      hasSelection: () => t.hasSelection(),
      // Ends the running shell and starts a new one in its current directory (the backend replaces the session).
      restart: () => restartWith(null),
    };
    /**
     * "Restart shell", or — with `prompt` — the upper terminal started again with Claude Code and that first prompt
     * (the initialization, TASK-000073, REQ-INIT-05): never typed into the user's shell.
     */
    function restartWith(prompt: string | null): boolean {
      const old = sessionId;
      if (starting) return false;
      firstPrompt = prompt;
      // From here on the running session is stale: its exit (when the new spawn replaces it) is ignored, and input
      // typed meanwhile waits for the new session.
      generation++;
      sessionId = null;
      starting = true;
      unwatch();
      clearBusy(); // the old session's exit is ignored, so its job state ends here (F-T-M2-07-02)
      stopped = false;
      guard.reset();
      // With a first prompt Claude Code starts in the project root: the line names its files from there.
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
            ? "\r\n\x1b[2m[Restarting the shell.]\x1b[0m\r\n"
            : "\r\n\x1b[2m[Starting Claude Code with Kodare's line.]\x1b[0m\r\n",
        );
        start(d, old ?? undefined);
      });
      return true;
    }
    const unregisterStarter =
      role === "claude"
        ? latest.current.worklog?.registerStarter?.(projectId, (line) => restartWith(line))
        : undefined;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);

    return () => {
      disposed = true;
      unregisterStarter?.();
      observer?.disconnect();
      onData.dispose();
      onBinary.dispose();
      onResize.dispose();
      onSelection.dispose();
      unwatch();
      clearTimeout(selectionTimer);
      clearTimeout(resizeTimer);
      el.removeEventListener("mousedown", onMouseDown, true);
      el.removeEventListener("mouseup", onMouseUp, true);
      el.removeEventListener("paste", onPasteEvent, true);
      detachLinks();
      search.current = null;
      refit.current = null;
      actions.current = null;
      webgl.current = null;
      term.current = null;
      t.dispose();
    };
  }, []);

  // WebGL only for the visible project.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    if (props.active && !webgl.current) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          if (webgl.current === addon) webgl.current = null;
        });
        t.loadAddon(addon);
        webgl.current = addon;
      } catch {
        webgl.current = null; // DOM renderer
      }
    } else if (!props.active && webgl.current) {
      webgl.current.dispose();
      webgl.current = null;
    }
  }, [props.active]);

  // Settings changes apply to the running terminal.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.fontSize = props.fontSize;
    t.options.scrollback = props.scrollback;
    // What the terminal uses, readable from outside (E2E: the WebGL renderer draws no text in the DOM).
    if (host.current) host.current.dataset.fontSize = String(t.options.fontSize);
    refit.current?.();
  }, [props.fontSize, props.scrollback]);

  // A new font changes the cell size: the terminal is fitted again and the shell hears the new grid (T-INV-73). The
  // first run repeats what the terminal was made with.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    const family = fontFamilyOf(font.fontFamily);
    const refitNeeded = t.options.fontFamily !== family;
    t.options.fontFamily = family;
    t.options.cursorStyle = font.cursorStyle;
    t.options.cursorBlink = font.cursorBlink;
    // Readable from outside (E2E: the WebGL renderer draws no text in the DOM).
    if (host.current) {
      host.current.dataset.fontFamily = family;
      host.current.dataset.cursorStyle = font.cursorStyle;
    }
    if (refitNeeded) refit.current?.();
  }, [font]);

  // A theme switch recolours the running terminal (T-THEME-d): xterm redraws with the palette `<html data-theme>`
  // shows now (applyTheme sets it before the store changes). The first run repeats what the terminal was made with.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.theme = terminalTheme();
    t.options.minimumContrastRatio = minimumContrast(theme);
    // Readable from outside (E2E: the WebGL renderer draws no colours into the DOM).
    if (host.current) host.current.dataset.theme = theme;
  }, [theme]);

  const a = actions.current;
  return (
    <>
      <TerminalHeader title={props.title} root={props.root} cwd={props.cwd} dir={shellDir} />
      {/* The find bar floats over the terminal's top right corner: opening it never resizes the PTY. */}
      <div className="terminal__body">
        <div
          ref={host}
          className="terminal__xterm"
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY });
          }}
        />
        {withheld && (
          <ResumeBar
            sending={withheld.sending}
            trusted={trusted}
            onResume={() => {
              const w = withheld;
              const worklog = latest.current.worklog;
              if (!worklog || w.sending) return;
              setWithheld({ ...w, sending: true });
              const { ipc, projectId } = latest.current;
              // The line as of now: the AI workspace may have been switched since the session started.
              ipc
                .worklogResumeLine(projectId, w.cwd)
                .then((line) => worklog.resume(w.sessionId, line))
                .then(
                  () => setWithheld((cur) => (cur?.sessionId === w.sessionId ? null : cur)),
                  (e: unknown) => {
                    setWithheld((cur) =>
                      cur?.sessionId === w.sessionId ? { ...cur, sending: false } : cur,
                    );
                    latest.current.notify(
                      `Could not resume from the worklog: ${toIpcError(e).message}`,
                    );
                  },
                );
            }}
            onDismiss={() => {
              setWithheld(null);
              term.current?.focus();
            }}
          />
        )}
        {find && search.current && (
          <TerminalFind
            search={search.current}
            initial={find.initial}
            request={find.request}
            theme={theme}
            onClose={() => {
              setFind(null);
              // Back to typing in the terminal (T-UX-01).
              term.current?.focus();
            }}
          />
        )}
      </div>
      {menu && a && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`${props.title} terminal`}
          onClose={() => {
            setMenu(null);
            // The menu took focus from the terminal; give it back so typing continues (F-T-M2-05-03).
            term.current?.focus();
          }}
          items={[
            { label: "Copy", hint: "Ctrl+C", disabled: !a.hasSelection(), onSelect: a.copy },
            { label: "Paste", hint: "Ctrl+Shift+V", onSelect: () => a.paste("clipboard") },
            { label: "Find…", hint: "Ctrl+Shift+F", onSelect: a.find },
            {
              label: props.zoomed ? "Restore split" : "Zoom",
              // The keys in force (UX-06): changed in Settings, or none when turned off.
              hint: shortcutLabel("zoomTerminal") || undefined,
              onSelect: props.toggleZoom,
            },
            { label: "Restart shell", onSelect: a.restart },
            { label: "Clear", onSelect: a.clear },
          ]}
        />
      )}
    </>
  );
}
