// T-M2-04 — TerminalPane lifecycle with xterm mocked (jsdom cannot render xterm): PTY started only at a real size,
// early input queued, output and exit written, resize forwarded, late spawn after unmount cleaned up, WebGL only for
// the visible project (AC-M2-13, -16, -20, -26).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyHandlers } from "../ipc/commands";
import type { AiToolStatus, SessionStatus, SpawnResult } from "../ipc/types";
import type { ClaudeWorklog } from "./claudeWorklog";
import { createTerminalGate } from "../state/terminalGate";
import { asksTrust, createProjectTrust, type ProjectTrustStore } from "../state/projectTrust";
import { applyTheme, DEFAULT_LOOK, lookStore, themeStore } from "../ui/appearance";
import { setShortcutOverrides } from "../ui/shortcuts";
import { setHomeFolders } from "../state/homeFolder";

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
  linkProviders: { provideLinks(y: number, cb: (links: unknown[] | undefined) => void): void }[];
}
const terms: FakeTerm[] = [];
const webgls: { disposed: boolean; lose?: () => void }[] = [];
interface FakeSearch {
  findNext: ReturnType<typeof vi.fn>;
  findPrevious: ReturnType<typeof vi.fn>;
  clearDecorations: ReturnType<typeof vi.fn>;
  results?: (e: { resultIndex: number; resultCount: number }) => void;
}
const searches: FakeSearch[] = [];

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
    linkProviders: FakeTerm["linkProviders"] = [];
    registerLinkProvider(p: FakeTerm["linkProviders"][number]) {
      this.linkProviders.push(p);
      return { dispose: () => this.linkProviders.splice(this.linkProviders.indexOf(p), 1) };
    }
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
      // A font named "Wide" has cells twice as wide and high (T-INV-73).
      const cell =
        (Number(t.options.fontSize ?? 13) / 13) * (t.options.fontFamily === "Wide" ? 2 : 1);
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
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class implements FakeSearch {
    findNext = vi.fn(() => true);
    findPrevious = vi.fn(() => true);
    clearDecorations = vi.fn();
    results?: (e: { resultIndex: number; resultCount: number }) => void;
    constructor() {
      searches.push(this);
    }
    onDidChangeResults(cb: (e: { resultIndex: number; resultCount: number }) => void) {
      this.results = cb;
      return { dispose: () => (this.results = undefined) };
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
type TerminalLinks = import("./TerminalPane").TerminalLinks;
const {
  nextFontSize,
  createFontSizeControl,
  createTerminalSettings,
  createTerminalHost,
  scrollbackFor,
  BACKGROUND_SCROLLBACK,
  BACKGROUND_TRIM_MS,
} = await import("./liveTerminals");
const { createActivityStore } = await import("../state/activity");
const { createStatusPoller } = await import("./statusPoller");

let size = { width: 0, height: 0 };
let observe: (() => void) | null = null;

beforeEach(() => {
  terms.length = 0;
  webgls.length = 0;
  searches.length = 0;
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
    links?: TerminalLinks;
    trust?: ProjectTrustStore;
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
    /** The backend's resume line as of now (TASK-000106). */
    worklogResumeLine: vi.fn((_id: string, _cwd: string | null) =>
      Promise.resolve(
        "Kodare: read ../.kodare/worklog/README.md. Do not start any work until I say so.",
      ),
    ),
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
    links: over.links,
    trust: over.trust,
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
      await act(async () =>
        spawn.resolve({ sessionId: "s1", cwd: "src", notice: null, resumeWithheld: null, ...r }),
      );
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

  it("follows the light/dark theme live: palette with 16 ANSI colours and the contrast floor (T-THEME-d)", async () => {
    const root = document.documentElement;
    const style = document.createElement("style");
    style.textContent =
      ":root { --panel-2: #000001; --ansi-red: #000002; --ansi-bright-white: #000003; }" +
      ':root[data-theme="light"] { --panel-2: #fffff1; --ansi-red: #fffff2; --ansi-bright-white: #fffff3; }';
    document.head.append(style);
    try {
      const { term, resolve } = setup();
      await resolve();
      expect(term().options.theme).toMatchObject({
        background: "#000001",
        red: "#000002",
        brightWhite: "#000003",
      });
      expect(term().options.minimumContrastRatio).toBe(1);
      act(() => applyTheme("light", root, themeStore));
      expect(term().options.theme).toMatchObject({
        background: "#fffff1",
        red: "#fffff2",
        brightWhite: "#fffff3",
      });
      expect(term().options.minimumContrastRatio).toBe(4.5);
      act(() => applyTheme("dark", root, themeStore));
      expect(term().options.theme).toMatchObject({ background: "#000001" });
      expect(term().options.minimumContrastRatio).toBe(1);
    } finally {
      style.remove();
      act(() => applyTheme("dark", root, themeStore));
    }
  });

  it("follows the font family and cursor of the settings live and refits the PTY (T-INV-73)", async () => {
    try {
      lookStore.setState({
        look: {
          ...DEFAULT_LOOK,
          terminal: { fontFamily: "", cursorStyle: "underline", cursorBlink: false },
        },
      });
      const { ipc, term, resolve } = setup();
      await resolve();
      expect(term().options).toMatchObject({
        fontFamily: "monospace",
        cursorStyle: "underline",
        cursorBlink: false,
      });
      ipc.ptyResize.mockClear();
      act(() =>
        lookStore.setState({
          look: {
            ...DEFAULT_LOOK,
            terminal: { fontFamily: "Wide", cursorStyle: "bar", cursorBlink: true },
          },
        }),
      );
      expect(term().options).toMatchObject({
        fontFamily: "Wide",
        cursorStyle: "bar",
        cursorBlink: true,
      });
      await settleResize();
      expect(ipc.ptyResize).toHaveBeenCalledWith("s1", 40, 10);
      // Only the cursor changed: no new grid.
      ipc.ptyResize.mockClear();
      act(() =>
        lookStore.setState({
          look: {
            ...DEFAULT_LOOK,
            terminal: { fontFamily: "Wide", cursorStyle: "block", cursorBlink: true },
          },
        }),
      );
      await settleResize();
      expect(term().options.cursorStyle).toBe("block");
      expect(ipc.ptyResize).not.toHaveBeenCalled();
    } finally {
      lookStore.setState({ look: DEFAULT_LOOK });
    }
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
        claudeRunning: vi.fn(() => false),
        unsent: vi.fn(() => false),
        resume: vi.fn(),
        tell: vi.fn(),
        sendPrompt: vi.fn(),
        upperState: vi.fn(() => "none" as const),
        registerStarter: vi.fn(() => () => undefined),
        startWithPrompt: vi.fn(),
      };
      const { ipc, term, resolve, setStatus, handlers, view } = setup({ worklog });
      await resolve();
      expect(worklog.attach).toHaveBeenCalledWith(
        "s1",
        "p1",
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
      );
      const [, , write, , bracketed, cwd] = worklog.attach.mock.calls[0] as unknown as [
        string,
        string,
        (d: string) => Promise<unknown>,
        () => string,
        () => boolean,
        () => string | null,
      ];
      // Where the shell started, for the folder a typed line names (STAB-17).
      expect(cwd()).toBe("src");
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
        claudeRunning: vi.fn(() => false),
        unsent: vi.fn(),
        resume: vi.fn(),
        tell: vi.fn(),
        sendPrompt: vi.fn(),
        upperState: vi.fn(() => "none" as const),
        registerStarter: vi.fn(() => () => undefined),
        startWithPrompt: vi.fn(),
      };
      const p = setup({ role: "personal", worklog: other });
      await p.resolve();
      expect(other.attach).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a resume line withheld in an untrusted project (T-INV-30)", () => {
    const LINE =
      "Kodare: read ../workspace/worklog/README.md. Do not start any work until I say so.";
    const fakeWorklog = (resume: ClaudeWorklog["resume"]) => ({
      attach: vi.fn(() => ({
        output: vi.fn(),
        status: vi.fn(),
        input: vi.fn(),
        dispose: vi.fn(),
      })),
      save: vi.fn(),
      send: vi.fn(),
      hookStatus: vi.fn(() => null),
      claudeRunning: vi.fn(() => false),
      unsent: vi.fn(() => false),
      resume: vi.fn(resume),
      tell: vi.fn(),
      sendPrompt: vi.fn(),
      upperState: vi.fn(() => "none" as const),
      registerStarter: vi.fn(() => () => undefined),
      startWithPrompt: vi.fn(),
    });

    it("offers Resume anyway, which types the line into that session and then goes", async () => {
      const worklog = fakeWorklog(() => Promise.resolve());
      const { resolve, ipc } = setup({ worklog });
      ipc.worklogResumeLine.mockResolvedValue(LINE);
      await resolve({ resumeWithheld: LINE });
      const bar = screen.getByRole("group", { name: "Worklog resume" });
      expect(bar.textContent).toContain("not trusted");
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Resume anyway" }));
      });
      expect(worklog.resume).toHaveBeenCalledWith("s1", LINE);
      expect(screen.queryByRole("group", { name: "Worklog resume" })).toBeNull();
    });

    it("types the line named from the AI workspace of now, not the one of the session's start (TASK-000106)", async () => {
      // The session started while the AI workspace was `workspace`; it was switched to `.kodare` (the global
      // default) while Claude Code ran. The line withheld at the start is not what is typed.
      const NOW =
        "Kodare: read ../.kodare/worklog/README.md. Do not start any work until I say so.";
      const worklog = fakeWorklog(() => Promise.resolve());
      const { resolve, ipc } = setup({ worklog });
      ipc.worklogResumeLine.mockResolvedValue(NOW);
      await resolve({ resumeWithheld: LINE, cwd: "src" });
      expect(ipc.worklogResumeLine).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Resume anyway" }));
      });
      // Asked when clicked, for the directory the session started in.
      expect(ipc.worklogResumeLine).toHaveBeenCalledWith("p1", "src");
      expect(worklog.resume).toHaveBeenCalledWith("s1", NOW);
      expect(worklog.resume.mock.calls.flat().join(" ")).not.toContain("workspace/worklog");
    });

    it("types nothing and says why when there is no line now, and stays", async () => {
      const worklog = fakeWorklog(() => Promise.resolve());
      const { resolve, ipc, notify } = setup({ worklog });
      ipc.worklogResumeLine.mockRejectedValue({
        kind: "Unavailable",
        message: "the AI workspace elsewhere has no worklog now",
      });
      await resolve({ resumeWithheld: LINE });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Resume anyway" }));
      });
      expect(worklog.resume).not.toHaveBeenCalled();
      expect(notify).toHaveBeenLastCalledWith(
        "Could not resume from the worklog: the AI workspace elsewhere has no worklog now",
      );
      expect(screen.getByRole("button", { name: "Resume anyway" })).toBeTruthy();
    });

    it("says why when it could not be typed, and stays", async () => {
      const worklog = fakeWorklog(() =>
        Promise.reject(new Error("Claude Code is asking a question; nothing was typed")),
      );
      const { resolve, notify } = setup({ worklog });
      await resolve({ resumeWithheld: LINE });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Resume anyway" }));
      });
      expect(notify).toHaveBeenLastCalledWith(
        "Could not resume from the worklog: Claude Code is asking a question; nothing was typed",
      );
      expect(screen.getByRole("button", { name: "Resume anyway" })).toBeTruthy();
      // Dismiss removes it without typing.
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByRole("group", { name: "Worklog resume" })).toBeNull();
      expect(worklog.resume).toHaveBeenCalledTimes(1);
    });

    it("is not offered without a withheld line, nor in the personal terminal", async () => {
      const a = setup({ worklog: fakeWorklog(() => Promise.resolve()) });
      await a.resolve();
      expect(screen.queryByRole("group", { name: "Worklog resume" })).toBeNull();
      a.view.unmount();

      const b = setup({ role: "personal", worklog: fakeWorklog(() => Promise.resolve()) });
      await b.resolve({ resumeWithheld: LINE });
      expect(screen.queryByRole("group", { name: "Worklog resume" })).toBeNull();
    });

    describe("when the project's trust changes while the session runs (TASK-000116)", () => {
      /** A trust store whose project `p1` is known untrusted. */
      const untrusted = async () => {
        const trust = createProjectTrust({
          status: async () => ({ trusted: false, root: "/home/u/beta" }),
          set: async (_id, trusted) => ({ trusted, root: "/home/u/beta" }),
        });
        trust.getState().load("p1");
        await act(async () => {});
        return trust;
      };
      const bar = () => screen.queryByRole("group", { name: "Worklog resume" });

      it("trusting keeps Resume anyway for the running session and says the next start asks by itself", async () => {
        const trust = await untrusted();
        const worklog = fakeWorklog(() => Promise.resolve());
        const { resolve, ipc } = setup({ worklog, trust });
        ipc.worklogResumeLine.mockResolvedValue(LINE);
        await resolve({ resumeWithheld: LINE });
        expect(bar()!.textContent).toContain("not trusted");
        await act(async () => {
          await trust.getState().set("p1", true);
        });
        expect(bar()!.textContent).not.toContain("not trusted");
        expect(bar()!.textContent).toContain("next start asks by itself");
        // The running Claude Code still has not read the worklog: the click still types the line.
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Resume anyway" }));
        });
        expect(worklog.resume).toHaveBeenCalledWith("s1", LINE);
        expect(bar()).toBeNull();
      });

      it("revoking again shows the first text; a dismissed bar does not come back", async () => {
        const trust = await untrusted();
        const { resolve } = setup({ worklog: fakeWorklog(() => Promise.resolve()), trust });
        await resolve({ resumeWithheld: LINE });
        await act(async () => {
          await trust.getState().set("p1", true);
        });
        await act(async () => {
          await trust.getState().set("p1", false);
        });
        expect(bar()!.textContent).toContain("not trusted");
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        await act(async () => {
          await trust.getState().set("p1", true);
        });
        await act(async () => {
          await trust.getState().set("p1", false);
        });
        expect(bar()).toBeNull();
      });

      it("revoking does not bring a bar to a session started in a trusted project", async () => {
        const trust = await untrusted();
        await act(async () => {
          await trust.getState().set("p1", true);
        });
        const { resolve } = setup({ worklog: fakeWorklog(() => Promise.resolve()), trust });
        await resolve();
        await act(async () => {
          await trust.getState().set("p1", false);
        });
        expect(bar()).toBeNull();
      });
    });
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

  it("the context menu offers Copy, Paste, Find, Zoom, Restart shell and Clear (AC-M2-17, REQ-TERM-13)", async () => {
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
      "Find…Ctrl+Shift+F",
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

  it("the menu's Zoom shows the keys in force: changed in Settings, or none when off (UX-06)", async () => {
    const { view, resolve } = setup();
    await resolve();
    const zoomItem = () => {
      fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
      const item = screen.getByRole("menuitem", { name: /Zoom/ });
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      return item;
    };
    try {
      setShortcutOverrides({ zoomTerminal: "Ctrl+Alt+Z" });
      const changed = zoomItem();
      expect(changed).toHaveTextContent("ZoomCtrl+Alt+Z");
      expect(changed).toHaveAttribute("aria-keyshortcuts", "Control+Alt+Z");
      setShortcutOverrides({ zoomTerminal: "" });
      const off = zoomItem();
      expect(off).toHaveTextContent(/^Zoom$/);
      expect(off).not.toHaveAttribute("aria-keyshortcuts");
    } finally {
      setShortcutOverrides({});
    }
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

  it("the header follows the shell out of the project; only folders inside it are recorded (TASK-000131)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    setHomeFolders(["/home/u"]);
    try {
      const { onCwd, resolve, setStatus, view } = setup();
      await resolve();
      const header = () => view.container.querySelector(".terminal__dir")?.textContent;
      expect(header()).toBe("~/beta/src"); // the recorded folder until the first status
      // `cd /tmp`: no folder inside the project (cwd null), the shell's own folder for the header.
      setStatus({ cwd: null, dir: "/tmp" });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(header()).toBe("/tmp");
      expect(onCwd.mock.calls).toEqual([["src"]]);
      setStatus({ cwd: "lib", dir: "/home/u/beta/lib" });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(header()).toBe("~/beta/lib");
      expect(onCwd.mock.calls).toEqual([["src"], ["lib"]]);
      expect(headerDir("/home/u/beta", "lib", ["/home/u"], "/run/media/x\u202E")).toBe(
        "/run/media/x\uFFFD",
      );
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

  it("a project long in the background keeps fewer scrollback lines (T-INV-71, STAB-19)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { ipc } = setup(); // only for its fake IPC
      cleanup();
      terms.length = 0;
      const settings = createTerminalSettings();
      settings.setState({ scrollback: 20_000 });
      const host = createTerminalHost(ipc, settings, vi.fn());
      const slot = (active: boolean) =>
        host({
          projectId: "p7",
          role: "personal",
          title: "Personal",
          active,
          cwd: null,
          root: "/r",
          zoomed: false,
          toggleZoom: () => undefined,
        });
      const view = render(<>{slot(false)}</>);
      await flush();
      expect(terms[0]!.options.scrollback).toBe(20_000);
      // A look elsewhere shorter than the delay changes nothing.
      await act(async () => vi.advanceTimersByTime(BACKGROUND_TRIM_MS - 1000));
      view.rerender(<>{slot(true)}</>);
      view.rerender(<>{slot(false)}</>);
      await act(async () => vi.advanceTimersByTime(BACKGROUND_TRIM_MS - 1000));
      expect(terms[0]!.options.scrollback).toBe(20_000);
      await act(async () => vi.advanceTimersByTime(1000));
      expect(terms[0]!.options.scrollback).toBe(BACKGROUND_SCROLLBACK);
      // Active again: the setting.
      view.rerender(<>{slot(true)}</>);
      expect(terms[0]!.options.scrollback).toBe(20_000);
      expect(terms).toHaveLength(1);
      // A setting below the background cap is never raised.
      expect(scrollbackFor(1_000, true)).toBe(1_000);
      expect(scrollbackFor(50_000, false)).toBe(50_000);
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
  afterEach(() => setHomeFolders([]));

  it("shows the name and the folder with ~ for home; no tooltip on the terminal", () => {
    const home = ["/home/u"];
    expect(headerDir("/home/u/proj", "src/a", home)).toBe("~/proj/src/a");
    expect(headerDir("/home/u", ".", home)).toBe("~");
    expect(headerDir("/srv/p", null, home)).toBe("/srv/p");
    expect(headerDir("/srv/p\x1b", ".", home)).toBe("/srv/p?");
    // Direction overrides and invisible characters (F-M13-S-09).
    expect(headerDir("/srv/p", "a\u202Etxt.exe\u200B", home)).toBe("/srv/p/a\uFFFDtxt.exe\uFFFD");
    setHomeFolders(home);
    const { view } = setup();
    expect(view.container.querySelector(".terminal__xterm")).not.toHaveAttribute("title");
    expect(view.container.querySelector(".terminal__header")).toHaveTextContent(
      /Claude Code\s*~\/beta/,
    );
  });

  it("shortens only the user's own home folder, as the backend names it (T-INV-57, UX-07)", () => {
    // Another user's home, or any /home/<name> before the backend has named one, stays as it is.
    expect(headerDir("/home/other/p", ".", ["/home/u"])).toBe("/home/other/p");
    expect(headerDir("/home/u/p", ".", [])).toBe("/home/u/p");
    expect(headerDir("/Users/u/p", ".", ["/home/u"])).toBe("/Users/u/p");
    // Fedora Atomic (canonical /var/home), root's home, a prefix that is not a whole folder.
    expect(headerDir("/var/home/u/p", ".", ["/home/u", "/var/home/u"])).toBe("~/p");
    expect(headerDir("/root/p", "src", ["/root"])).toBe("~/p/src");
    expect(headerDir("/home/user2/p", ".", ["/home/user"])).toBe("/home/user2/p");
  });
});

describe("terminal gate and AI tool (T-INV-11, SEC-07, D-023 amended)", () => {
  /** A live host with the gate (`allowed` from the backend) and the AI-tool check, and the fake IPC. */
  function gated(over: {
    allowed?: boolean;
    role?: "claude" | "personal";
    ai?: AiToolStatus | Error;
  }) {
    const { ipc } = setup(); // only for its fake IPC
    cleanup();
    terms.length = 0;
    ipc.ptySpawn.mockClear();
    const start = vi.fn(async () => ({ allowed: true, trusted: false }));
    const gate = createTerminalGate({
      status: async () => ({ allowed: over.allowed ?? false, trusted: false }),
      start,
    });
    const trustSet = vi.fn(async (_id: string, t: boolean) => ({ trusted: t, root: "/r" }));
    const trust = createProjectTrust({
      status: async () => ({ trusted: false, root: "/r" }),
      set: trustSet,
    });
    const aiTools = vi.fn(async () => {
      if (over.ai instanceof Error) throw over.ai;
      return over.ai ?? { state: "ready" as const, tools: [] };
    });
    const host = createTerminalHost(
      ipc,
      createTerminalSettings(),
      vi.fn(),
      {},
      undefined,
      undefined,
      { gate, trust, aiTools },
    );
    gate.getState().load("p7");
    trust.getState().load("p7");
    const slot = (role: "claude" | "personal") =>
      host({
        projectId: "p7",
        role,
        title: role === "claude" ? "Claude Code" : "Personal",
        active: true,
        cwd: null,
        root: "/r",
        zoomed: false,
        toggleZoom: () => undefined,
      });
    const view = render(<>{slot(over.role ?? "personal")}</>);
    return { ipc, gate, trust, trustSet, start, aiTools, view };
  }

  const missing = (canInstall: boolean): AiToolStatus => ({
    state: "missing",
    tools: [
      {
        id: "claude",
        name: "Claude Code",
        installed: false,
        canInstall,
        installCommand: "curl -fsSL https://claude.ai/install.sh | bash",
      },
    ],
  });

  it("an unknown folder starts no shell until asked; Not now, then Start terminals starts it", async () => {
    const { ipc, trust, start } = gated({});
    await flush();
    await flush();
    expect(ipc.ptySpawn).not.toHaveBeenCalled();
    expect(screen.getByText("Start the terminals in this folder?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(ipc.ptySpawn).not.toHaveBeenCalled();
    // The same question in Documents is not asked again in this session.
    expect(asksTrust(trust.getState(), "p7")).toBe(false);
    expect(screen.getByText("The terminals have not been started")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start terminals" }));
    await flush();
    await flush();
    expect(start).toHaveBeenCalledWith("p7");
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  it("Trust and start trusts the project and starts the terminal", async () => {
    const { ipc, trustSet } = gated({});
    await flush();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Trust and start" }));
    await flush();
    await flush();
    expect(trustSet).toHaveBeenCalledWith("p7", true);
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  it("a known or trusted folder starts at once, without a question", async () => {
    const { ipc } = gated({ allowed: true });
    await flush();
    await flush();
    expect(screen.queryByText("Start the terminals in this folder?")).toBeNull();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  it("without Claude Code the upper pane shows the logo and Choose AI tool; only the click installs", async () => {
    const { ipc, view } = gated({ allowed: true, role: "claude", ai: missing(true) });
    await flush();
    await flush();
    expect(ipc.ptySpawn).not.toHaveBeenCalled();
    expect(view.container.querySelector(".ai-tool__logo")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose AI tool" }));
    expect(screen.getByText(/official installer/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Install and start" }));
    await flush();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
    expect(ipc.ptySpawn.mock.calls[0]![1]).toBe("claude");
    expect((ipc.ptySpawn.mock.calls[0] as unknown[])[6]).toBe(true); // install
  });

  it("with Kodare's installer off it shows the command; Check again starts it once it is there", async () => {
    const { ipc, aiTools } = gated({ allowed: true, role: "claude", ai: missing(false) });
    await flush();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Choose AI tool" }));
    expect(screen.queryByRole("button", { name: "Install and start" })).toBeNull();
    expect(screen.getByText("curl -fsSL https://claude.ai/install.sh | bash")).toBeInTheDocument();
    aiTools.mockResolvedValueOnce({ state: "ready", tools: [] });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await flush();
    await flush();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
    expect(ipc.ptySpawn.mock.calls[0]).toHaveLength(6); // no install
  });

  it("a found tool, or a failed check, starts the upper terminal at once without installing", async () => {
    const { ipc } = gated({ allowed: true, role: "claude" });
    await flush();
    await flush();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
    expect(ipc.ptySpawn.mock.calls[0]).toHaveLength(6);
    cleanup();
    const failed = gated({ allowed: true, role: "claude", ai: new Error("no") });
    await flush();
    await flush();
    expect(failed.ipc.ptySpawn).toHaveBeenCalledTimes(1);
    expect(failed.ipc.ptySpawn.mock.calls[0]).toHaveLength(6);
  });
});

describe("terminal find bar (T-INV-58, UX-09)", () => {
  const keyEvent = (key: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
    new KeyboardEvent("keydown", { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift });

  it("Ctrl+Shift+F opens it with the selection, searches upwards, Escape closes it back to the terminal", async () => {
    const { term, resolve, ipc } = setup();
    await resolve();
    // Ctrl+F stays the shell's (readline's forward-char).
    expect(term().keyHandler!(keyEvent("f", { ctrl: true }))).toBe(true);
    term().selection = "error";
    act(() => {
      expect(term().keyHandler!(keyEvent("F", { ctrl: true, shift: true }))).toBe(false);
    });
    const field = screen.getByRole("textbox", { name: "Find in terminal" });
    expect(field).toHaveValue("error");
    expect(document.activeElement).toBe(field);
    const search = searches[0]!;
    expect(search.findPrevious).toHaveBeenLastCalledWith(
      "error",
      expect.objectContaining({ caseSensitive: false, regex: false }),
    );
    // Enter: the match above; Shift+Enter: the one below.
    fireEvent.keyDown(field, { key: "Enter" });
    expect(search.findPrevious).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(search.findNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(field, { key: "F3" });
    expect(search.findPrevious).toHaveBeenCalledTimes(3);
    // The count comes from the addon's result events.
    act(() => search.results?.({ resultIndex: 1, resultCount: 4 }));
    expect(screen.getByRole("status")).toHaveTextContent("2 of 4");
    // Matches the bar selects do not become the primary selection.
    vi.useFakeTimers();
    try {
      term().selectionChanged?.();
      vi.advanceTimersByTime(200);
    } finally {
      vi.useRealTimers();
    }
    expect(ipc.clipboardWrite).not.toHaveBeenCalledWith("primary", expect.anything());
    const focused = term().focused;
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("search")).toBeNull();
    expect(search.clearDecorations).toHaveBeenCalled();
    expect(term().focused).toBe(focused + 1);
  });

  it("the buttons keep the focus in the field; the toggles search again with their option", async () => {
    const { term, resolve, view } = setup();
    await resolve();
    fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
    fireEvent.click(screen.getByRole("menuitem", { name: /Find/ }));
    const field = screen.getByRole("textbox", { name: "Find in terminal" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "x+" } });
    const search = searches[0]!;
    const caseButton = screen.getByRole("button", { name: "Match case" });
    // A mouse press on a button does not move the focus (its default is prevented).
    expect(fireEvent.mouseDown(caseButton)).toBe(false);
    fireEvent.click(caseButton);
    expect(caseButton).toHaveAttribute("aria-pressed", "true");
    expect(search.findPrevious).toHaveBeenLastCalledWith(
      "x+",
      expect.objectContaining({ caseSensitive: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Regular expression" }));
    expect(search.findPrevious).toHaveBeenLastCalledWith(
      "x+",
      expect.objectContaining({ regex: true }),
    );
    search.findPrevious.mockImplementationOnce(() => {
      throw new SyntaxError("bad");
    });
    fireEvent.change(field, { target: { value: "(" } });
    expect(screen.getByRole("status")).toHaveTextContent("Invalid regular expression");
    fireEvent.click(screen.getByRole("button", { name: /Match below/ }));
    expect(search.findNext).toHaveBeenLastCalledWith("(", expect.anything());
    // Ctrl+Shift+F again keeps the bar and its text, and selects the field again.
    act(() => {
      term().keyHandler!(keyEvent("F", { ctrl: true, shift: true }));
    });
    expect(screen.getAllByRole("search")).toHaveLength(1);
    expect(field).toHaveValue("(");
    fireEvent.click(screen.getByRole("button", { name: /Close find/ }));
    expect(screen.queryByRole("search")).toBeNull();
  });
});

describe("terminal links (T-INV-58, D-198)", () => {
  /** A fake buffer line of `text`, one cell per character. */
  const line = (text: string, wrapped = false) => ({
    isWrapped: wrapped,
    length: 80,
    translateToString: () => text,
    getCell: (x: number) => ({
      getChars: () => text[x] ?? "",
      getWidth: () => 1,
    }),
  });

  type FakeLink = { text: string; activate(e: Partial<MouseEvent>, t: string): void };

  function withLinks() {
    const links: TerminalLinks = {
      isFile: vi.fn((_p: string, path: string) => Promise.resolve(path === "src/main.ts")),
      open: vi.fn(),
    };
    const s = setup({ links });
    const rows = [line("see https://example.com/a and src/main.ts:12:3 or nope.ts:1")];
    (s.term().buffer.active as unknown as { getLine(y: number): unknown }).getLine = (y: number) =>
      rows[y];
    const provide = () =>
      new Promise<FakeLink[]>((done) =>
        s.term().linkProviders[0]!.provideLinks(1, (l) => done((l ?? []) as FakeLink[])),
      );
    return { ...s, links, provide };
  }

  it("Ctrl+click opens a web address and a project file at its line; a plain click opens nothing", async () => {
    const { links, provide, resolve } = withLinks();
    // The shell's directory is the root: `src/main.ts` resolves inside the project.
    await resolve({ cwd: "." });
    const found = await provide();
    expect(found.map((l) => l.text)).toEqual(["https://example.com/a", "src/main.ts:12:3"]);
    expect(links.isFile).toHaveBeenCalledWith("p1", "src/main.ts");
    expect(links.isFile).toHaveBeenCalledWith("p1", "nope.ts");
    found[0]!.activate({ ctrlKey: false, metaKey: false, button: 0 }, found[0]!.text);
    expect(links.open).not.toHaveBeenCalled();
    found[0]!.activate({ ctrlKey: true, metaKey: false, button: 0 }, found[0]!.text);
    expect(links.open).toHaveBeenLastCalledWith("p1", {
      kind: "url",
      url: "https://example.com/a",
    });
    found[1]!.activate({ ctrlKey: true, metaKey: false, button: 0 }, found[1]!.text);
    expect(links.open).toHaveBeenLastCalledWith("p1", {
      kind: "file",
      path: "src/main.ts",
      line: 12,
      column: 3,
    });
  });

  it("OSC 8 hyperlinks take the same gate: other schemes are refused with a notice", async () => {
    const { links, term, notify } = withLinks();
    const handler = term().options.linkHandler as {
      activate(e: Partial<MouseEvent>, uri: string): void;
    };
    handler.activate({ ctrlKey: true, button: 0 }, "javascript:alert(1)");
    expect(links.open).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith(
      "Could not follow the link: only http, https and mailto links open outside Kodare",
    );
    handler.activate({ ctrlKey: true, button: 0 }, "file:///etc/passwd");
    expect(notify).toHaveBeenLastCalledWith(
      "Could not follow the link: it points outside the project",
    );
    handler.activate({ ctrlKey: true, button: 0 }, "https://example.com/");
    expect(links.open).toHaveBeenLastCalledWith("p1", { kind: "url", url: "https://example.com/" });
    handler.activate({ ctrlKey: true, button: 0 }, "file:///home/u/beta/src/main.ts");
    await act(async () => undefined);
    expect(links.open).toHaveBeenLastCalledWith("p1", {
      kind: "file",
      path: "src/main.ts",
      line: null,
      column: null,
    });
  });

  it("without the app's link handling no links are registered, and OSC 8 links open nothing", () => {
    const { term } = setup();
    expect(term().linkProviders).toHaveLength(0);
    const handler = term().options.linkHandler as {
      activate(e: Partial<MouseEvent>, uri: string): void;
    };
    // Not xterm's default (a confirm() and window.open).
    const open = vi.spyOn(window, "open");
    handler.activate({ ctrlKey: true, button: 0 }, "https://example.com/");
    expect(open).not.toHaveBeenCalled();
  });
});
