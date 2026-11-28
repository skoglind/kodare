// T-M2-04 — TerminalPane lifecycle with xterm mocked (jsdom cannot render xterm): PTY started only at a real size,
// early input queued, output and exit written, resize forwarded, late spawn after unmount cleaned up, WebGL only for
// the visible project (AC-M2-13, -16, -20, -26).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyHandlers } from "../ipc/commands";
import type { SessionStatus, SpawnResult } from "../ipc/types";
import type { ClaudeWorklog } from "./claudeWorklog";

interface FakeTerm {
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  written: (string | Uint8Array)[];
  data?: (d: string) => void;
  binary?: (d: string) => void;
  resize?: (s: { cols: number; rows: number }) => void;
  disposed: boolean;
  fits: number;
  keyHandler?: (e: KeyboardEvent) => boolean;
  selectionChanged?: () => void;
  selection: string;
  pasted: string[];
  cleared: number;
  focused: number;
  modes: { mouseTrackingMode: string; bracketedPasteMode: boolean };
  buffer: { active: { type: "normal" | "alternate" } };
}
const terms: FakeTerm[] = [];
const webgls: { disposed: boolean; lose?: () => void }[] = [];

vi.mock("@xterm/xterm", () => ({
  Terminal: class implements FakeTerm {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    written: (string | Uint8Array)[] = [];
    data?: (d: string) => void;
    binary?: (d: string) => void;
    resize?: (s: { cols: number; rows: number }) => void;
    disposed = false;
    fits = 0;
    keyHandler?: (e: KeyboardEvent) => boolean;
    selectionChanged?: () => void;
    selection = "";
    pasted: string[] = [];
    cleared = 0;
    modes = { mouseTrackingMode: "none", bracketedPasteMode: false };
    buffer: { active: { type: "normal" | "alternate" } } = { active: { type: "normal" } };
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) {
      this.keyHandler = h;
    }
    onSelectionChange(cb: () => void) {
      this.selectionChanged = cb;
      return { dispose: () => undefined };
    }
    getSelection() {
      return this.selection;
    }
    hasSelection() {
      return this.selection !== "";
    }
    clearSelection() {
      this.selection = "";
    }
    paste(text: string) {
      this.pasted.push(text);
    }
    clear() {
      this.cleared++;
    }
    focused = 0;
    focus() {
      this.focused++;
    }
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      terms.push(this);
    }
    open() {}
    loadAddon(a: { activate?: (t: unknown) => void }) {
      a.activate?.(this);
    }
    onData(cb: (d: string) => void) {
      this.data = cb;
      return { dispose: () => undefined };
    }
    onBinary(cb: (d: string) => void) {
      this.binary = cb;
      return { dispose: () => undefined };
    }
    onResize(cb: (s: { cols: number; rows: number }) => void) {
      this.resize = cb;
      return { dispose: () => undefined };
    }
    write(d: string | Uint8Array, done?: () => void) {
      this.written.push(d);
      done?.();
    }
    dispose() {
      this.disposed = true;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    term?: FakeTerm;
    activate(t: FakeTerm) {
      this.term = t;
    }
    fit() {
      const t = this.term!;
      t.fits++;
      const cell = Number(t.options.fontSize ?? 13) / 13;
      const cols = Math.floor(size.width / (10 * cell));
      const rows = Math.floor(size.height / (20 * cell));
      if (cols !== t.cols || rows !== t.rows) {
        t.cols = cols;
        t.rows = rows;
        t.resize?.({ cols, rows });
      }
    }
  },
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    disposed = false;
    lose?: () => void;
    constructor() {
      webgls.push(this);
    }
    onContextLoss(cb: () => void) {
      this.lose = cb;
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

const {
  TerminalPane,
  exitText,
  canFit,
  headerDir,
  renderNow,
  sessionText,
  OUTPUT_QUIET_MS,
  OUTPUT_SETTLE_MAX_MS,
  START_FAILED_TEXT,
  ACK_BYTES,
  countsAsRunning,
  chunkText,
  WRITE_CHUNK_CHARS,
  PTY_RESIZE_DELAY_MS,
  visibleText,
} = await import("./TerminalPane");
const { STOPPED_TEXT } = await import("./restartGuard");
const { nextFontSize, createFontSizeControl, createTerminalSettings, createTerminalHost } =
  await import("./liveTerminals");
const { createActivityStore } = await import("../state/activity");
const { createStatusPoller } = await import("./statusPoller");

let size = { width: 0, height: 0 };
let observe: (() => void) | null = null;

beforeEach(() => {
  terms.length = 0;
  webgls.length = 0;
  size = { width: 800, height: 400 };
  observe = null;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ ...size, x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect,
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        observe = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Lets the deferred spawn (a microtask) run. */
const flush = () => act(async () => undefined);
/** Waits out the delay before a new size reaches the shell (D-096). */
const settleResize = () =>
  act(() => new Promise<void>((done) => setTimeout(done, PTY_RESIZE_DELAY_MS + 20)));

function setup(
  over: {
    active?: boolean;
    strict?: boolean;
    role?: "claude" | "personal";
    worklog?: ClaudeWorklog;
  } = {},
) {
  /** What the fake backend reports for every session on the next status tick. */
  const statusState: Omit<SessionStatus, "sessionId"> = {
    foreground: "shell",
    cwd: null,
    claude: null,
  };
  const spawn = deferred<SpawnResult>();
  let spawnFail!: { reject: (e: unknown) => void };
  let handlers: PtyHandlers | null = null;
  const ipc = {
    ptySpawn: vi.fn(
      (_id: string, _role: string, _cwd: string | null, _c: number, _r: number, h: PtyHandlers) => {
        handlers = h;
        return new Promise<SpawnResult>((res, rej) => {
          spawnFail = { reject: rej };
          void spawn.promise.then(res);
        });
      },
    ),
    ptyWrite: vi.fn((_id: string, _data: string) => Promise.resolve()),
    ptyWriteClaude: vi.fn((_id: string, _data: string) => Promise.resolve()),
    ptyWriteBinary: vi.fn(() => Promise.resolve()),
    ptyResize: vi.fn(() => Promise.resolve()),
    ptyKill: vi.fn(() => Promise.resolve()),
    ptyCwd: vi.fn(() => Promise.resolve<string | null>("sub")),
    ptyAck: vi.fn((_id: string, _bytes: number) => Promise.resolve()),
    ptyStatus: vi.fn((ids: string[]) =>
      Promise.resolve(ids.map((sessionId) => ({ sessionId, ...statusState }))),
    ),
    clipboardRead: vi.fn((which: string) => Promise.resolve<string | null>(`${which}-text`)),
    clipboardWrite: vi.fn(() => Promise.resolve()),
  };
  const status = createStatusPoller(ipc, {
    intervalMs: 1000,
    isVisible: () => true,
    onVisibilityChange: () => () => undefined,
  });
  const toggleZoom = vi.fn();
  const notify = vi.fn();
  const onCwd = vi.fn();
  const onOutput = vi.fn();
  const onBusy = vi.fn();
  const props = {
    projectId: "p1",
    role: over.role ?? ("claude" as const),
    worklog: over.worklog,
    title: "Claude Code",
    active: over.active ?? true,
    cwd: "src",
    fontSize: 13,
    scrollback: 10_000,
    ipc,
    status,
    notify,
    zoomed: false,
    toggleZoom,
    root: "/home/u/beta",
    onCwd,
    onOutput,
    onBusy,
  };
  const view = render(
    over.strict ? (
      <StrictMode>
        <TerminalPane {...props} />
      </StrictMode>
    ) : (
      <TerminalPane {...props} />
    ),
  );
  return {
    ipc,
    setStatus: (patch: Partial<Omit<SessionStatus, "sessionId">>) =>
      Object.assign(statusState, patch),
    notify,
    onCwd,
    onOutput,
    onBusy,
    toggleZoom,
    view,
    props,
    term: () => terms[0]!,
    handlers: () => handlers!,
    resolve: async (r: Partial<SpawnResult> = {}) => {
      await act(async () => spawn.resolve({ sessionId: "s1", cwd: "src", notice: null, ...r }));
    },
    fail: async () => {
      await act(async () => spawnFail.reject({ kind: "Io", message: "no shell" }));
    },
  };
}

describe("TerminalPane", () => {
  it("starts the PTY with the fitted size, the recorded cwd and the configured terminal options", async () => {
    const { ipc, term } = setup();
    await flush();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
    expect(ipc.ptySpawn.mock.calls[0]!.slice(0, 5)).toEqual(["p1", "claude", "src", 80, 20]);
    expect(term().options).toMatchObject({
      fontFamily: "monospace",
      fontSize: 13,
      scrollback: 10_000,
    });
  });

  it("starts a hidden pane at the default size without fitting, and resizes it when shown (AC-M2-16, -23)", async () => {
    size = { width: 0, height: 0 };
    const { ipc, term, resolve } = setup();
    await flush();
    expect(term().fits).toBe(0);
    expect(ipc.ptySpawn.mock.calls[0]!.slice(3, 5)).toEqual([80, 24]);
    await resolve();
    ipc.ptyResize.mockClear();
    size = { width: 1000, height: 600 };
    act(() => observe!());
    await settleResize();
    expect(ipc.ptyResize).toHaveBeenCalledWith("s1", 100, 30);
  });

  it("starts exactly one shell under React StrictMode's double mount (F-T-M2-04-01)", async () => {
    const { ipc } = setup({ strict: true });
    await flush();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  it("queues input typed before the session exists, then sends input directly", async () => {
    const { ipc, term, resolve } = setup();
    await flush();
    term().data!("ls");
    term().data!("\r");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    await resolve();
    expect(ipc.ptyWrite.mock.calls).toEqual([
      ["s1", "ls"],
      ["s1", "\r"],
    ]);
    term().data!("x");
    expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "x");
  });

  it("sends binary input (mouse reports) as bytes", async () => {
    const { ipc, term, resolve } = setup();
    await resolve();
    term().binary!("\x1b[M\xff");
    expect(ipc.ptyWriteBinary).toHaveBeenCalledWith("s1", new Uint8Array([27, 91, 77, 255]));
  });

  it("writes output bytes and the exit to the terminal; input after the exit goes nowhere", async () => {
    const { ipc, term, handlers, resolve } = setup();
    await resolve();
    const bytes = new Uint8Array([104, 105]);
    handlers().onData(bytes);
    handlers().onExit({ code: 2, signal: null });
    expect(term().written.slice(0, 3)).toEqual([
      sessionText("/home/u/beta", "src"),
      bytes,
      exitText({ code: 2, signal: null }),
    ]);
    term().data!("x");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
  });

  it("forwards resizes once the session exists, and never while hidden", async () => {
    const { ipc, resolve } = setup();
    await resolve();
    ipc.ptyResize.mockClear();
    size = { width: 1200, height: 800 };
    act(() => observe!());
    await settleResize();
    expect(ipc.ptyResize).toHaveBeenCalledWith("s1", 120, 40);
    ipc.ptyResize.mockClear();
    size = { width: 0, height: 0 };
    act(() => observe!());
    await settleResize();
    expect(ipc.ptyResize).not.toHaveBeenCalled();
  });

  it("tells the shell a new size once, after the size has held (splitter drag, D-096)", async () => {
    const { ipc, resolve } = setup();
    await resolve();
    ipc.ptyResize.mockClear();
    for (const width of [900, 950, 1000, 1100]) {
      size = { width, height: 600 };
      act(() => observe!());
    }
    expect(ipc.ptyResize).not.toHaveBeenCalled();
    await settleResize();
    expect(ipc.ptyResize.mock.calls).toEqual([["s1", 110, 30]]);
  });

  it("reports a failed start and drops input queued for it", async () => {
    const { ipc, notify, term, fail } = setup();
    await flush();
    term().data!("lost");
    await fail();
    expect(notify).toHaveBeenCalledWith("Could not start the terminal: no shell");
    expect(term().written).toContain(START_FAILED_TEXT);
    term().data!("more"); // not Enter: nothing happens
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  it("shows the backend's notice when the recorded directory could not be used (AC-M2-25)", async () => {
    const { notify, resolve } = setup();
    await resolve({ notice: "The terminal's last directory src no longer exists" });
    expect(notify).toHaveBeenCalledWith("The terminal's last directory src no longer exists");
  });

  it("ends a session that finished starting after the pane was unmounted, and ignores its output", async () => {
    const { ipc, view, resolve, term, handlers } = setup();
    await flush();
    view.unmount();
    expect(term().disposed).toBe(true);
    await resolve();
    expect(ipc.ptyKill).toHaveBeenCalledWith("s1");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    handlers().onData(new Uint8Array([1]));
    expect(term().written).toEqual([]);
  });

  it("does not kill the PTY when the view unmounts after the session started (the project owns it)", async () => {
    const { ipc, view, resolve } = setup();
    await resolve();
    view.unmount();
    expect(ipc.ptyKill).not.toHaveBeenCalled();
  });

  it("uses WebGL only while the project is visible and falls back after a lost context (AC-M2-26)", () => {
    const { view, props } = setup({ active: false });
    expect(webgls).toHaveLength(0);
    view.rerender(<TerminalPane {...props} active />);
    expect(webgls).toHaveLength(1);
    view.rerender(<TerminalPane {...props} active={false} />);
    expect(webgls[0]!.disposed).toBe(true);
    view.rerender(<TerminalPane {...props} active />);
    expect(webgls).toHaveLength(2);
    act(() => webgls[1]!.lose!());
    expect(webgls[1]!.disposed).toBe(true);
  });

  it("applies font size and scrollback changes and refits the grid (AC-M2-20, F-T-M2-04-02)", async () => {
    const { ipc, view, props, term, resolve } = setup();
    await resolve();
    ipc.ptyResize.mockClear();
    view.rerender(<TerminalPane {...props} fontSize={26} scrollback={500} />);
    expect(term().options).toMatchObject({ fontSize: 26, scrollback: 500 });
    await settleResize();
    expect(ipc.ptyResize).toHaveBeenCalledWith("s1", 40, 10);
  });
});

describe("TerminalPane input and menu (T-M2-05)", () => {
  const keyEvent = (key: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
    new KeyboardEvent("keydown", { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift });

  it("Shift+Enter sends ESC CR while Claude Code runs, a plain Enter otherwise (D-065)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { ipc, term, resolve, setStatus } = setup();
      await resolve();
      // The shell in the foreground: xterm handles it (a plain CR).
      expect(term().keyHandler!(keyEvent("Enter", { shift: true }))).toBe(true);
      setStatus({ foreground: "claude" });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(term().keyHandler!(keyEvent("Enter", { shift: true }))).toBe(false);
      expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "\x1b\r");
      expect(term().keyHandler!(keyEvent("Enter"))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Claude-role session reports its output and foreground to the worklog tracker, until it ends (T-M4-15)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const tracker = { output: vi.fn(), status: vi.fn(), input: vi.fn(), dispose: vi.fn() };
      const worklog = {
        attach: vi.fn(() => tracker),
        save: vi.fn(),
        send: vi.fn(),
        hookStatus: vi.fn(() => null),
        unsent: vi.fn(() => false),
      };
      const { ipc, term, resolve, setStatus, handlers, view } = setup({ worklog });
      await resolve();
      expect(worklog.attach).toHaveBeenCalledWith(
        "s1",
        "p1",
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
      );
      const [, , write, , bracketed] = worklog.attach.mock.calls[0] as unknown as [
        string,
        string,
        (d: string) => Promise<unknown>,
        () => string,
        () => boolean,
      ];
      // Kodare's own lines go through the backend's Claude-only write (S-A2), not the keystroke path.
      void write("line");
      expect(ipc.ptyWriteClaude).toHaveBeenLastCalledWith("s1", "line");
      expect(ipc.ptyWrite).not.toHaveBeenCalledWith("s1", "line");
      expect(bracketed()).toBe(false);
      term().modes.bracketedPasteMode = true;
      expect(bracketed()).toBe(true);
      // The user's keystrokes are reported as input (the unsent-input proxy, T-SAFE-02).
      act(() => term().data!("ab"));
      expect(tracker.input).toHaveBeenLastCalledWith("ab");
      setStatus({ foreground: "claude" });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(tracker.status).toHaveBeenLastCalledWith("claude", null);
      act(() => handlers().onData(new Uint8Array([65])));
      expect(tracker.output).toHaveBeenCalled();
      view.unmount();
      expect(tracker.dispose).toHaveBeenCalled();

      // The personal terminal has none.
      const other = {
        attach: vi.fn(),
        save: vi.fn(),
        send: vi.fn(),
        hookStatus: vi.fn(),
        unsent: vi.fn(),
      };
      const p = setup({ role: "personal", worklog: other });
      await p.resolve();
      expect(other.attach).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Ctrl+Shift+C copies the selection; Ctrl+C copies it too, then interrupts again (AC-M2-17, -19, F14-09)", async () => {
    const { ipc, term, resolve } = setup();
    await resolve();
    term().selection = "picked";
    expect(term().keyHandler!(keyEvent("C", { ctrl: true, shift: true }))).toBe(false);
    expect(ipc.clipboardWrite).toHaveBeenCalledWith("clipboard", "picked");
    term().selection = "again";
    expect(term().keyHandler!(keyEvent("c", { ctrl: true }))).toBe(false);
    expect(ipc.clipboardWrite).toHaveBeenLastCalledWith("clipboard", "again");
    expect(term().selection).toBe("");
    expect(term().keyHandler!(keyEvent("c", { ctrl: true }))).toBe(true);
    expect(term().keyHandler!(keyEvent("F5"))).toBe(true);
  });

  it("Ctrl+Shift+V pastes the clipboard through xterm (bracketed paste when enabled)", async () => {
    const { ipc, term, resolve } = setup();
    await resolve();
    expect(term().keyHandler!(keyEvent("V", { ctrl: true, shift: true }))).toBe(false);
    await act(async () => undefined);
    expect(ipc.clipboardRead).toHaveBeenCalledWith("clipboard");
    expect(term().pasted).toEqual(["clipboard-text"]);
  });

  it("Ctrl+V is contextual: a shell or cat pastes, the alternate screen gets ^V, Claude Code gets the paste (J6, AC-M2-17)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { ipc, term, resolve, setStatus } = setup({ role: "personal" });
      await resolve();
      const ctrlV = async () => {
        expect(term().keyHandler!(keyEvent("v", { ctrl: true }))).toBe(false);
        await act(async () => undefined);
      };
      const poll = () =>
        act(async () => {
          vi.advanceTimersByTime(1000);
        });
      // The shell prompt: pasted (xterm brackets it when the shell asked for that).
      await ctrlV();
      expect(term().pasted).toEqual(["clipboard-text"]);
      // `cat` (another program, normal screen): pasted too.
      setStatus({ foreground: "other" });
      await poll();
      await ctrlV();
      expect(term().pasted).toEqual(["clipboard-text", "clipboard-text"]);
      // vim (the alternate screen): ^V reaches the program, the clipboard is not read.
      term().buffer.active.type = "alternate";
      ipc.clipboardRead.mockClear();
      await ctrlV();
      expect(ipc.clipboardRead).not.toHaveBeenCalled();
      expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "\x16");
      expect(term().pasted).toHaveLength(2);
      // Ctrl+Shift+V still pastes there.
      term().keyHandler!(keyEvent("V", { ctrl: true, shift: true }));
      await act(async () => undefined);
      expect(term().pasted).toHaveLength(3);
      // Claude Code: its text is pasted as before; a clipboard without text (an image) sends ^V for Claude Code.
      term().buffer.active.type = "normal";
      setStatus({ foreground: "claude" });
      await poll();
      ipc.ptyWrite.mockClear();
      await ctrlV();
      expect(term().pasted).toHaveLength(4);
      expect(ipc.ptyWrite).not.toHaveBeenCalled();
      ipc.clipboardRead.mockResolvedValueOnce(null);
      await ctrlV();
      expect(term().pasted).toHaveLength(4);
      expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "\x16");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an empty clipboard sends nothing at a shell prompt (J6)", async () => {
    const { ipc, term, resolve } = setup({ role: "personal" });
    await resolve();
    ipc.clipboardRead.mockResolvedValueOnce(null);
    term().keyHandler!(keyEvent("v", { ctrl: true }));
    await act(async () => undefined);
    expect(term().pasted).toEqual([]);
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
  });

  it("selecting text sets the primary selection (AC-M2-18)", async () => {
    vi.useFakeTimers();
    try {
      const { ipc, term } = setup();
      term().selection = "sel";
      term().selectionChanged!();
      expect(ipc.clipboardWrite).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(150);
      expect(ipc.clipboardWrite).toHaveBeenCalledWith("primary", "sel");
    } finally {
      vi.useRealTimers();
    }
  });

  it("middle-click pastes the primary selection, unless the program tracks the mouse", async () => {
    const { term, view } = setup();
    const el = view.container.querySelector(".terminal__xterm")!;
    const middle = (type: string) =>
      el.dispatchEvent(new MouseEvent(type, { button: 1, bubbles: true, cancelable: true }));
    expect(middle("mousedown")).toBe(false); // WebKit's own paste is prevented
    middle("mouseup");
    await act(async () => undefined);
    expect(term().pasted).toEqual(["primary-text"]);
    term().modes.mouseTrackingMode = "vt200";
    expect(middle("mousedown")).toBe(true);
    middle("mouseup");
    await act(async () => undefined);
    expect(term().pasted).toEqual(["primary-text"]);
  });

  it("the context menu offers Copy, Paste, Zoom, Restart shell and Clear (AC-M2-17, REQ-TERM-13)", async () => {
    const { ipc, term, view, resolve, toggleZoom } = setup();
    await resolve();
    const open = () =>
      fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!, {
        clientX: 10,
        clientY: 10,
      });
    open();
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "CopyCtrl+C",
      "PasteCtrl+Shift+V",
      "ZoomCtrl+Shift+Enter",
      "Restart shell",
      "Clear",
    ]);
    expect((items[0] as HTMLButtonElement).disabled).toBe(true); // nothing selected
    fireEvent.click(screen.getByRole("menuitem", { name: /Zoom/ }));
    expect(toggleZoom).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

    open();
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear" }));
    expect(term().cleared).toBe(1);

    open();
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart shell" }));
    await act(async () => undefined);
    expect(ipc.ptyCwd).toHaveBeenCalledWith("p1", "s1");
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
    expect(ipc.ptySpawn.mock.calls[1]![2]).toBe("sub");
  });

  it("Escape closes the context menu and gives the focus back to the terminal (F-T-M2-05-03)", async () => {
    const { view, term } = setup();
    fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(term().focused).toBe(1);
  });

  it("pastes clipboard text without control characters (F-T-M2-05-01)", async () => {
    const { ipc, term, resolve } = setup();
    await resolve();
    ipc.clipboardRead.mockResolvedValueOnce("echo a\x1b[201~echo b\r");
    term().keyHandler!(keyEvent("V", { ctrl: true, shift: true }));
    await act(async () => undefined);
    expect(term().pasted).toEqual(["echo a[201~echo b\r"]);
  });
});

describe("TerminalPane restart (T-M2-06)", () => {
  it("ignores the exit of a session replaced by Restart shell (F-T-M2-06-01)", async () => {
    const { ipc, term, view, handlers, resolve } = setup();
    await resolve();
    const old = handlers();
    fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart shell" }));
    await act(async () => undefined);
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
    // The backend killed the old session when the new one started: its output and exit arrive late.
    const before = term().written.length;
    old.onData(new Uint8Array([65]));
    old.onExit({ code: null, signal: "SIGKILL" });
    old.onExit({ code: null, signal: "SIGKILL" });
    expect(term().written.length).toBe(before);
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
    expect(term().written).not.toContain(STOPPED_TEXT);
    // Input still reaches the new session.
    term().data!("x");
    expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "x");
  });

  it("a shell that exits by itself while Restart shell looks up the directory starts only one new shell", async () => {
    const { ipc, view, handlers, resolve } = setup();
    await resolve();
    const old = handlers();
    fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart shell" }));
    old.onExit({ code: 0, signal: null }); // before the directory lookup resolves
    await act(async () => undefined);
    await act(async () => undefined);
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
  });

  it("input typed while Restart shell looks up the directory waits for the new session", async () => {
    const { ipc, term, view, resolve } = setup();
    await resolve();
    fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart shell" }));
    term().data!("y");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    await act(async () => undefined);
    await act(async () => undefined);
    expect(ipc.ptyWrite).toHaveBeenCalledWith("s1", "y");
  });

  it("an automatic restart after the project was closed reports nothing (F-T-M2-06-02)", async () => {
    const { ipc, notify, handlers, resolve } = setup();
    await resolve();
    ipc.ptySpawn.mockImplementationOnce(() =>
      Promise.reject({ kind: "UnknownProject", message: "the project is no longer open" }),
    );
    handlers().onExit({ code: null, signal: "SIGHUP" });
    await act(async () => undefined);
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
    expect(notify).not.toHaveBeenCalled();
  });

  it("restarts an exited shell in its last directory (AC-M2-22)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const { ipc, handlers, resolve, setStatus } = setup();
      await resolve();
      setStatus({ cwd: "deep/dir" });
      await act(async () => {
        vi.advanceTimersByTime(1100);
      });
      expect(ipc.ptyStatus).toHaveBeenCalledWith(["s1"]);
      handlers().onExit({ code: 0, signal: null });
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
      expect(ipc.ptySpawn.mock.calls[1]![2]).toBe("deep/dir");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops after two exits within 2 s and retries on Enter (AC-M2-22)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { ipc, term, handlers, resolve } = setup();
      await resolve();
      handlers().onExit({ code: 1, signal: null });
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
      await act(async () => undefined);
      vi.setSystemTime(Date.now() + 500);
      handlers().onExit({ code: 1, signal: null });
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
      expect(term().written.at(-1)).toBe(STOPPED_TEXT);
      term().data!("x");
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
      expect(ipc.ptyWrite).not.toHaveBeenCalled();
      term().data!("\r");
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("nextFontSize", () => {
  it("steps by one within 6–72 and resets to 13 (AC-M2-21)", () => {
    expect(nextFontSize(13, 1)).toBe(14);
    expect(nextFontSize(13, -1)).toBe(12);
    expect(nextFontSize(72, 1)).toBe(72);
    expect(nextFontSize(6, -1)).toBe(6);
    expect(nextFontSize(20, 0)).toBe(13);
    expect(nextFontSize(13.6, 1)).toBe(15);
  });
});

describe("TerminalPane activity and directories (T-M2-07)", () => {
  const text = (w: (string | Uint8Array)[]) =>
    w.map((x) => (typeof x === "string" ? x : new TextDecoder().decode(x)));

  it("writes one 'New session in <dir>' line before the shell's first output (AC-M2-25)", async () => {
    const { term, handlers, resolve } = setup();
    await flush();
    handlers().onData(new TextEncoder().encode("prompt$ ")); // arrives before the spawn result
    await resolve({ cwd: "src" });
    expect(text(term().written)).toEqual([sessionText("/home/u/beta", "src"), "prompt$ "]);
    expect(sessionText("/r", ".")).toBe("\x1b[2m[New session in /r]\x1b[0m\r\n");
  });

  it("records where the shell started and every later directory change (REQ-TERM-11)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { onCwd, resolve, setStatus } = setup();
      await resolve({ cwd: ".", notice: "fallback" }); // the recorded "src" was gone
      expect(onCwd.mock.calls).toEqual([["."]]);
      setStatus({ cwd: "lib" });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      await act(async () => {
        vi.advanceTimersByTime(1000); // unchanged: not reported again
      });
      expect(onCwd.mock.calls).toEqual([["."], ["lib"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports running-job changes once each and clears them when the shell exits (AC-M2-24)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { onBusy, handlers, resolve, setStatus } = setup(); // the upper (Claude Code) terminal
      await resolve();
      const tick = () =>
        act(async () => {
          vi.advanceTimersByTime(1000);
        });
      setStatus({ foreground: "claude" });
      await tick();
      expect(onBusy).not.toHaveBeenCalled(); // Claude in its own terminal is not a running job (D-023)
      setStatus({ foreground: "other" });
      for (let i = 0; i < 3; i++) await tick();
      expect(onBusy.mock.calls).toEqual([[true]]);
      handlers().onExit({ code: 0, signal: null });
      expect(onBusy.mock.calls).toEqual([[true], [false]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts background output as unseen only after the start-up output paused (D-022, F-T-M2-07-01)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { onOutput, handlers, resolve, view, props } = setup({ active: false });
      const step = (ms: number) => vi.setSystemTime(Date.now() + ms);
      const out = () => handlers().onData(new Uint8Array([65]));
      await flush(); // start() runs
      step(3000); // a slow spawn: the start-up is measured from the spawn result, not from start()
      await resolve();
      step(OUTPUT_QUIET_MS - 50);
      out(); // a late prompt, still within the start-up
      step(OUTPUT_QUIET_MS - 50);
      out(); // more start-up output (no pause yet)
      expect(onOutput).not.toHaveBeenCalled();
      step(OUTPUT_QUIET_MS);
      out(); // after a pause: real output
      expect(onOutput).toHaveBeenCalledTimes(1);
      view.rerender(<TerminalPane {...props} active={true} />);
      out();
      expect(onOutput).toHaveBeenCalledTimes(1); // visible project: nothing unseen
    } finally {
      vi.useRealTimers();
    }
  });

  it("a program that never pauses (a TUI redrawing) counts after the start-up cap", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { onOutput, handlers, resolve } = setup({ active: false });
      await resolve();
      const out = () => handlers().onData(new Uint8Array([65]));
      for (let t = 0; t < OUTPUT_SETTLE_MAX_MS; t += 100) {
        vi.setSystemTime(Date.now() + 100);
        out();
      }
      expect(onOutput).toHaveBeenCalled();
      const first = onOutput.mock.calls.length;
      expect(first).toBeLessThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the running-job state when Restart shell replaces a busy session (F-T-M2-07-02)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { ipc, onBusy, view, resolve, setStatus, term } = setup();
      await resolve();
      setStatus({ foreground: "other" });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(onBusy.mock.calls).toEqual([[true]]);
      ipc.ptySpawn.mockImplementationOnce(() =>
        Promise.reject({ kind: "NotFound", message: "root gone" }),
      );
      fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
      fireEvent.click(screen.getByRole("menuitem", { name: "Restart shell" }));
      expect(onBusy.mock.calls).toEqual([[true], [false]]);
      await act(async () => undefined);
      await act(async () => {
        vi.advanceTimersByTime(3000); // the failed spawn left no session: no further polls or reports
      });
      expect(onBusy.mock.calls).toEqual([[true], [false]]);
      // F-M2-Q-01: the replaced session is ended, the pane says so, and Enter tries again.
      expect(ipc.ptyKill).toHaveBeenCalledWith("s1");
      expect(term().written).toContain(START_FAILED_TEXT);
      term().data!("\r");
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a program that is silent before drawing its first screen is still start-up output (F-M2-R-02)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { onOutput, handlers, resolve } = setup({ active: false });
      await resolve();
      const step = (ms: number) => vi.setSystemTime(Date.now() + ms);
      const out = () => handlers().onData(new Uint8Array([65]));
      step(2000); // Claude Code starting: no output yet
      out(); // its first screen
      step(100);
      out();
      expect(onOutput).not.toHaveBeenCalled();
      step(OUTPUT_QUIET_MS);
      out();
      expect(onOutput).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the running-job rule ignores Claude Code only in its own terminal (D-023)", () => {
    expect(countsAsRunning("shell", "claude")).toBe(false);
    expect(countsAsRunning("claude", "claude")).toBe(false);
    expect(countsAsRunning("claude", "personal")).toBe(true);
    expect(countsAsRunning("other", "claude")).toBe(true);
    expect(countsAsRunning("exited", "personal")).toBe(false);
  });

  it("a native paste (Shift+Insert) is sanitised like Ctrl+Shift+V (F-M2-S-01)", async () => {
    const { term, view, resolve } = setup();
    await resolve();
    const host = view.container.querySelector(".terminal__xterm")!;
    const inner = document.createElement("textarea"); // xterm's hidden input lives inside the host
    host.appendChild(inner);
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "echo a\x1b[201~echo b\r" },
    });
    const reachedXterm = vi.fn();
    inner.addEventListener("paste", reachedXterm);
    expect(inner.dispatchEvent(event)).toBe(false); // default prevented
    expect(reachedXterm).not.toHaveBeenCalled();
    expect(term().pasted).toEqual(["echo a[201~echo b\r"]);
  });

  it("a refused piece of a large bracketed paste still ends paste mode", async () => {
    const { ipc, term, resolve } = setup();
    await resolve();
    ipc.ptyWrite.mockImplementation((_id: string, data: string) =>
      data.length > 10 && !data.startsWith("\x1b[200~")
        ? Promise.reject({ kind: "Unavailable", message: "busy" })
        : Promise.resolve(),
    );
    term().data!("\x1b[200~" + "x".repeat(WRITE_CHUNK_CHARS * 2) + "\x1b[201~");
    await act(async () => undefined);
    const sent = ipc.ptyWrite.mock.calls.map((c) => (c as unknown as [string, string])[1]);
    expect(sent.at(-1)).toBe("\x1b[201~");
    expect(sent.filter((x) => x === "\x1b[201~")).toHaveLength(1);
  });

  it("writes control characters in directory names as '?' (F-T-M2-07-06)", () => {
    expect(sessionText("/r", "evil\x1b]0;pwned\x07dir")).toBe(
      "\x1b[2m[New session in /r/evil?]0;pwned?dir]\x1b[0m\r\n",
    );
  });
});

describe("createTerminalHost wiring (F-T-M2-07-09)", () => {
  it("routes busy, unseen output and directories to the right project and role", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const { ipc, handlers, resolve, setStatus } = setup(); // only for its fake IPC
      cleanup();
      terms.length = 0;
      const activity = createActivityStore();
      const setCwd = vi.fn();
      let activeId = "p9";
      const host = createTerminalHost(ipc, createTerminalSettings(), vi.fn(), {
        activity,
        setCwd,
        isActive: (id) => id === activeId,
      });
      render(
        <>
          {host({
            projectId: "p7",
            role: "personal",
            title: "Personal",
            active: false,
            cwd: null,
            root: "/r",
            zoomed: false,
            toggleZoom: () => undefined,
          })}
        </>,
      );
      await flush();
      await resolve({ cwd: "." });
      expect(setCwd).toHaveBeenCalledWith("p7", "personal", ".");
      setStatus({ foreground: "claude" }); // Claude in the lower terminal does count
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(activity.getState().busy).toEqual({ p7: { personal: true } });
      vi.setSystemTime(Date.now() + OUTPUT_SETTLE_MAX_MS);
      activeId = "p7"; // activated, the pane has not re-rendered yet
      handlers().onData(new Uint8Array([65]));
      expect(activity.getState().unseen).toEqual({});
      activeId = "p9";
      handlers().onData(new Uint8Array([65]));
      expect(activity.getState().unseen).toEqual({ p7: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createFontSizeControl (F-T-M2-06-05)", () => {
  it("ignores steps until the settings are loaded, then applies at once and saves once after 500 ms", async () => {
    vi.useFakeTimers();
    try {
      const settings = createTerminalSettings();
      const save = vi.fn((_size: number) => Promise.resolve());
      const control = createFontSizeControl(settings, save);
      control.adjust(1);
      expect(settings.getState().fontSize).toBe(13);
      settings.setState({ fontSize: 20 }); // loaded from settings.json
      control.loaded();
      control.adjust(1);
      control.adjust(1);
      expect(settings.getState().fontSize).toBe(22);
      await vi.advanceTimersByTimeAsync(499);
      expect(save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(save.mock.calls).toEqual([[22]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flush writes a pending size at once (before the window closes)", async () => {
    const settings = createTerminalSettings();
    const save = vi.fn((_size: number) => Promise.resolve());
    const control = createFontSizeControl(settings, save, 60_000);
    control.loaded();
    control.adjust(-1);
    await control.flush();
    expect(save.mock.calls).toEqual([[12]]);
    control.adjust(0);
    control.adjust(0); // already the default: nothing to save
    await control.flush();
    expect(save.mock.calls).toEqual([[12], [13]]);
  });
});

describe("flow control (AC-M2-11, F-M2-T-02)", () => {
  it("acknowledges written output to its session in steps", async () => {
    const { ipc, handlers, resolve } = setup();
    await resolve();
    const chunk = new Uint8Array(ACK_BYTES / 2);
    handlers().onData(chunk);
    expect(ipc.ptyAck).not.toHaveBeenCalled();
    handlers().onData(chunk);
    expect(ipc.ptyAck).toHaveBeenCalledWith("s1", ACK_BYTES);
    handlers().onData(chunk);
    expect(ipc.ptyAck).toHaveBeenCalledTimes(1);
  });

  it("output that arrived before the spawn result is acknowledged once the session is known", async () => {
    const { ipc, handlers, resolve } = setup();
    await flush();
    handlers().onData(new Uint8Array(ACK_BYTES));
    expect(ipc.ptyAck).not.toHaveBeenCalled();
    await resolve();
    expect(ipc.ptyAck).toHaveBeenCalledWith("s1", ACK_BYTES);
  });
});

describe("chunkText (F-T-M2-08-06)", () => {
  it("splits large input below the limit and never inside a surrogate pair", () => {
    expect(chunkText("abc", 5)).toEqual(["abc"]);
    expect(chunkText("abcdefg", 3)).toEqual(["abc", "def", "g"]);
    const emoji = "ab🙂cd"; // 🙂 is two UTF-16 units at index 2..3
    const parts = chunkText(emoji, 3);
    expect(parts.join("")).toBe(emoji);
    expect(parts).toEqual(["ab", "🙂c", "d"]);
  });

  it("a large paste reaches the shell in order, in pieces", async () => {
    const { ipc, term, resolve } = setup();
    await resolve();
    const big = "x".repeat(WRITE_CHUNK_CHARS * 2 + 5);
    term().data!(big);
    const sent = ipc.ptyWrite.mock.calls.map((c) => (c as unknown as [string, string])[1]);
    expect(sent.map((p) => p.length)).toEqual([WRITE_CHUNK_CHARS, WRITE_CHUNK_CHARS, 5]);
    expect(sent.join("")).toBe(big);
  });
});

describe("helpers", () => {
  it("renderNow draws every row at once, and tolerates a terminal without the private render service (AC-M1-01)", () => {
    const renderRows = vi.fn();
    const t = { rows: 24, _core: { _renderService: { _renderRows: renderRows } } };
    renderNow(t as never);
    expect(renderRows).toHaveBeenCalledWith(0, 23);
    expect(() => renderNow({ rows: 5 } as never)).not.toThrow();
    const throwing = {
      rows: 5,
      _core: {
        _renderService: {
          _renderRows: () => {
            throw new Error("x");
          },
        },
      },
    };
    expect(() => renderNow(throwing as never)).not.toThrow();
  });

  it("canFit requires a laid-out element", () => {
    expect(canFit(0, 0)).toBe(false);
    expect(canFit(10, 0)).toBe(false);
    expect(canFit(10, 10)).toBe(true);
  });

  it("exitText describes a normal exit and a signal", () => {
    expect(exitText({ code: 0, signal: null })).toContain("exited with code 0");
    expect(exitText({ code: null, signal: "Hangup" })).toContain("was ended (Hangup)");
  });
});

describe("visibleText (F-M4-Q-01)", () => {
  it("reads the live screen at the bottom, not the rows scrolled into view", () => {
    const lines = ["old 1", "old 2", "old 3", "❯ 1. Yes", "  2. No"];
    const fake = {
      rows: 2,
      buffer: {
        active: {
          baseY: 3, // the live screen: the last two lines
          viewportY: 0, // the user scrolled to the top
          getLine: (y: number) => ({ translateToString: () => lines[y] ?? "" }),
        },
      },
    };
    expect(visibleText(fake as never)).toBe("❯ 1. Yes\n  2. No");
  });
});

describe("header (F14-09, F14-19)", () => {
  it("shows the name and the folder with ~ for home; no tooltip on the terminal", () => {
    expect(headerDir("/home/u/proj", "src/a")).toBe("~/proj/src/a");
    expect(headerDir("/home/u", ".")).toBe("~");
    expect(headerDir("/srv/p", null)).toBe("/srv/p");
    expect(headerDir("/srv/p\x1b", ".")).toBe("/srv/p?");
    // Direction overrides and invisible characters (F-M13-S-09).
    expect(headerDir("/srv/p", "a\u202Etxt.exe\u200B")).toBe("/srv/p/a\uFFFDtxt.exe\uFFFD");
    const { view } = setup();
    expect(view.container.querySelector(".terminal__xterm")).not.toHaveAttribute("title");
    expect(view.container.querySelector(".terminal__header")).toHaveTextContent(
      /Claude Code\s*~\/beta/,
    );
  });
});
