// xterm is mocked: jsdom cannot render it.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyHandlers, PtyStart } from "../ipc/commands";
import type { AiToolStatus, SessionStatus, SpawnResult } from "../ipc/types";
import { deferred, spawnResult } from "../test/fixtures";
import { createTerminalGate } from "../state/terminalGate";
import { createSetupOffers, type SetupOffersStore } from "../ui/setup/setupOffer";
import { createProjectTrust } from "../state/projectTrust";

interface FakeTerm {
  options: Record<string, unknown>;
  keyHandler?: (e: KeyboardEvent) => boolean;
  pasted: string[];
  buffer: { active: { type: "normal" | "alternate" } };
}
const terms: FakeTerm[] = [];
const nothing = () => ({ dispose: () => undefined });

vi.mock("@xterm/xterm", () => ({
  Terminal: class implements FakeTerm {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    keyHandler?: (e: KeyboardEvent) => boolean;
    pasted: string[] = [];
    modes = { mouseTrackingMode: "none", bracketedPasteMode: false };
    buffer: FakeTerm["buffer"] = { active: { type: "normal" } };
    unicode = { activeVersion: "6", register: () => undefined };
    parser = { registerOscHandler: nothing };
    textarea = document.createElement("textarea");
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      terms.push(this);
    }
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) {
      this.keyHandler = h;
    }
    paste(text: string) {
      this.pasted.push(text);
    }
    write(_d: string | Uint8Array, done?: () => void) {
      done?.();
    }
    registerLinkProvider = nothing;
    onSelectionChange = nothing;
    onData = nothing;
    onBinary = nothing;
    onResize = nothing;
    getSelection = () => "";
    hasSelection = () => false;
    clearSelection() {}
    clear() {}
    focus() {}
    open() {}
    loadAddon() {}
    resize() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults = nothing;
  },
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}));

const { TerminalPane } = await import("./TerminalPane");
type TerminalLinks = import("./TerminalPane").TerminalLinks;
const { createTerminalSettings, createTerminalHost } = await import("./liveTerminals");
import { NO_TRUST, openGates } from "../test/gates";
const { createStatusPoller } = await import("./statusPoller");

/** What polls the status; `poll` lets it run once. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  terms.length = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 400),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The spawn is deferred by a microtask. */
const flush = () => act(async () => undefined);

const keyEvent = (key: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
  new KeyboardEvent("keydown", { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift });

function setup(over: { role?: "claude" | "personal"; links?: TerminalLinks } = {}) {
  const statusState: Omit<SessionStatus, "sessionId"> = {
    foreground: "shell",
    cwd: null,
    dir: null,
    claude: null,
    typed: null,
  };
  const spawn = deferred<SpawnResult>();
  const ipc = {
    ptySpawn: vi.fn(
      (_id: string, _role: string, _start: PtyStart, _h: PtyHandlers) => spawn.promise,
    ),
    ptyWrite: vi.fn((_id: string, _data: string) => Promise.resolve()),
    ptyAttach: vi.fn(() => Promise.resolve<SpawnResult | null>(null)),
    ptyWriteBinary: vi.fn(() => Promise.resolve()),
    ptyResize: vi.fn(() => Promise.resolve()),
    ptyKill: vi.fn(() => Promise.resolve()),
    ptyCwd: vi.fn(() => Promise.resolve<string | null>("sub")),
    ptyAck: vi.fn((_id: string, _bytes: number) => Promise.resolve()),
    ptyClear: vi.fn((_id: string) => Promise.resolve()),
    ptyStatus: vi.fn((ids: string[]) =>
      Promise.resolve(ids.map((sessionId) => ({ sessionId, ...statusState }))),
    ),
    clipboardRead: vi.fn((which: string) => Promise.resolve<string | null>(`${which}-text`)),
    clipboardWrite: vi.fn(() => Promise.resolve()),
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
  const notify = vi.fn();
  const props = {
    projectId: "p1",
    role: over.role ?? ("claude" as const),
    title: "Claude Code",
    active: true,
    cwd: "src",
    fontSize: 13,
    scrollback: 10_000,
    ipc,
    status,
    notify,
    zoomed: false,
    toggleZoom: vi.fn(),
    root: "/home/u/beta",
    links: over.links,
    trust: NO_TRUST,
  };
  const view = render(<TerminalPane {...props} />);
  return {
    ipc,
    /** The status is this from now on, and has been read. */
    poll: (patch: Partial<Omit<SessionStatus, "sessionId">>) => {
      Object.assign(statusState, patch);
      return act(async () => void vi.advanceTimersByTime(1000));
    },
    notify,
    view,
    term: () => terms[0]!,
    resolve: async (r: Partial<SpawnResult> = {}) => {
      await act(async () => spawn.resolve(spawnResult(r)));
    },
  };
}

describe("TerminalPane input and menu", () => {
  it("Ctrl+V is contextual: a shell or cat pastes, the alternate screen gets ^V, Claude Code gets the paste", async () => {
    const { ipc, term, resolve, poll } = setup({ role: "personal" });
    await resolve();
    const ctrlV = async () => {
      expect(term().keyHandler!(keyEvent("v", { ctrl: true }))).toBe(false);
      await act(async () => undefined);
    };
    ipc.clipboardRead.mockResolvedValueOnce(null);
    await ctrlV();
    expect(term().pasted).toEqual([]);
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    await ctrlV();
    expect(term().pasted).toEqual(["clipboard-text"]);
    await poll({ foreground: "other" });
    await ctrlV();
    expect(term().pasted).toEqual(["clipboard-text", "clipboard-text"]);
    term().buffer.active.type = "alternate";
    ipc.clipboardRead.mockClear();
    await ctrlV();
    expect(ipc.clipboardRead).not.toHaveBeenCalled();
    expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "\x16");
    expect(term().pasted).toHaveLength(2);
    term().keyHandler!(keyEvent("V", { ctrl: true, shift: true }));
    await act(async () => undefined);
    expect(term().pasted).toHaveLength(3);
    term().buffer.active.type = "normal";
    await poll({ foreground: "claude" });
    ipc.ptyWrite.mockClear();
    await ctrlV();
    expect(term().pasted).toHaveLength(4);
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    ipc.clipboardRead.mockResolvedValueOnce(null);
    await ctrlV();
    expect(term().pasted).toHaveLength(4);
    expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "\x16");
  });
});

describe("TerminalPane restart", () => {
  const restart = (view: ReturnType<typeof setup>["view"]) => {
    fireEvent.contextMenu(view.container.querySelector(".terminal__xterm")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart shell" }));
  };

  it.each([
    ["claude", "Claude Code runs in this terminal."],
    ["other", "A program runs in this terminal."],
  ] as const)("asks before it ends what runs: %s", async (foreground, text) => {
    const { ipc, term, view, resolve, poll } = setup();
    await resolve();
    await poll({ foreground });
    restart(view);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(text);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
    restart(view);
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    await act(async () => undefined);
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(2);
    // The new shell is not taken for the program that ran in the old one.
    expect(term().keyHandler!(keyEvent("Enter", { shift: true }))).toBe(true);
  });
});

/** What the window gives for a pane of the project p7. */
const slot = (role: "claude" | "personal") => ({
  projectId: "p7",
  role,
  title: role === "claude" ? "Claude Code" : "Personal",
  active: true,
  cwd: null,
  root: "/r",
  zoomed: false,
  toggleZoom: () => undefined,
});

describe("terminal gate and AI tool", () => {
  const settled = async () => {
    await flush();
    await flush();
  };

  function gated(over: {
    allowed?: boolean;
    role?: "claude" | "personal";
    ai?: AiToolStatus;
    setup?: SetupOffersStore;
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
    const host = createTerminalHost(ipc, createTerminalSettings(), vi.fn(), {
      gate,
      trust,
      setup: over.setup ?? openGates("p7").setup,
      aiTools: async () => over.ai ?? { state: "ready", tools: [] },
      agents: { installed: async () => [], use: async () => undefined },
    });
    gate.getState().load("p7");
    trust.getState().load("p7");
    const view = render(<>{host(slot(over.role ?? "personal"))}</>);
    return { ipc, gate, trust, trustSet, start, view };
  }

  const SH = "curl -fsSL https://claude.ai/install.sh | bash";
  const PS1 = "irm https://claude.ai/install.ps1 | iex";
  const missing = (installCommand: string): AiToolStatus => ({
    state: "missing",
    tools: [
      {
        id: "claude",
        name: "Claude Code",
        installed: false,
        canInstall: true,
        installCommand,
      },
    ],
  });

  it("an unknown folder starts no shell and points to the question above; after Not now it can be started", async () => {
    const { ipc, trust, start } = gated({});
    await settled();
    expect(ipc.ptySpawn).not.toHaveBeenCalled();
    expect(screen.getByText("Waiting for your answer above.")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toEqual([]);
    act(() => trust.getState().dismiss("p7"));
    expect(ipc.ptySpawn).not.toHaveBeenCalled();
    expect(screen.getByText("Terminals not started")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start terminals" }));
    await settled();
    expect(start).toHaveBeenCalledWith("p7");
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  const NEW = { kind: "new" as const, path: "/r/.kodare" };

  it("a Claude Code that runs is left alone by a trust, a set-up question and a revoke that come later", async () => {
    const offers = createSetupOffers();
    const { ipc, trust, gate, view } = gated({ allowed: true, role: "claude", setup: offers });
    await settled();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
    await act(async () => void (await trust.getState().set("p7", true)));
    act(() => offers.getState().offer("p7", NEW));
    expect(view.container.querySelector(".terminal__xterm")).not.toBeNull();
    act(() => gate.setState({ byProject: { p7: { kind: "closed", busy: false, error: null } } }));
    expect(view.container.querySelector(".terminal__xterm")).not.toBeNull();
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [SH, "https://claude.ai/install.sh"],
    [PS1, "https://claude.ai/install.ps1"],
  ])(
    "without Claude Code the upper pane says what installs it (%s), and only the click does",
    async (command, url) => {
      const { ipc, view } = gated({ allowed: true, role: "claude", ai: missing(command) });
      await settled();
      expect(ipc.ptySpawn).not.toHaveBeenCalled();
      expect(view.container.querySelector(".ai-tool__logo")).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Choose AI tool" }));
      expect(
        screen.getByText((text) => text.includes(`official installer (${url})`)),
      ).toBeVisible();
      expect(screen.getByText(/needs an Anthropic account and asks you to log in/)).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Install and start" }));
      await flush();
      expect(ipc.ptySpawn).toHaveBeenCalledTimes(1);
      expect(ipc.ptySpawn.mock.calls[0]![1]).toBe("claude");
      expect(ipc.ptySpawn.mock.calls[0]![2].install).toBe(true);
    },
  );
});

describe("terminal links", () => {
  const line = (text: string) => ({
    isWrapped: false,
    length: 80,
    translateToString: () => text,
    getCell: (x: number) => ({
      getChars: () => text[x] ?? "",
      getWidth: () => 1,
    }),
  });

  function withLinks() {
    const links: TerminalLinks = {
      isFile: vi.fn((_p: string, path: string) => Promise.resolve(path === "src/main.ts")),
      open: vi.fn(),
    };
    const s = setup({ links });
    const rows = [line("see https://example.com/a and src/main.ts:12:3 or nope.ts:1")];
    (s.term().buffer.active as unknown as { getLine(y: number): unknown }).getLine = (y: number) =>
      rows[y];
    return { ...s, links };
  }

  it("OSC 8 hyperlinks take the same gate: other schemes are refused with a notice", async () => {
    const { links, term, notify } = withLinks();
    const handler = term().options.linkHandler as {
      activate(e: Partial<MouseEvent>, uri: string, range: unknown): void;
    };
    // "see"
    const WORD = { start: { x: 1, y: 1 }, end: { x: 3, y: 1 } };
    handler.activate({ ctrlKey: true, button: 0 }, "javascript:alert(1)", WORD);
    expect(links.open).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith(
      "Could not follow the link: only http, https and mailto links open outside Kodare",
    );
    handler.activate({ ctrlKey: true, button: 0 }, "file:///etc/passwd", WORD);
    expect(notify).toHaveBeenLastCalledWith(
      "Could not follow the link: it points outside the project",
    );
    handler.activate({ ctrlKey: true, button: 0 }, "https://example.com/", WORD);
    expect(links.open).toHaveBeenLastCalledWith("p1", { kind: "url", url: "https://example.com/" });
    handler.activate({ ctrlKey: true, button: 0 }, "file:///home/u/beta/src/main.ts", WORD);
    await act(async () => undefined);
    expect(links.open).toHaveBeenLastCalledWith("p1", {
      kind: "file",
      path: "src/main.ts",
      line: null,
      column: null,
    });
    handler.activate({ ctrlKey: true, button: 0 }, "file:///home/u/beta/gone.ts", WORD);
    await act(async () => undefined);
    expect(notify).toHaveBeenLastCalledWith(
      "Could not follow the link: it is not a file of the project",
    );
  });

  it("an OSC 8 link whose text is another site's address asks, and its hint hides nothing", async () => {
    const { links, term } = withLinks();
    const handler = term().options.linkHandler as {
      activate(e: Partial<MouseEvent>, uri: string, range: unknown): void;
      hover(e: unknown, uri: string): void;
    };
    // "https://example.com/a"
    const range = { start: { x: 5, y: 1 }, end: { x: 25, y: 1 } };
    act(() => handler.activate({ ctrlKey: true, button: 0 }, "https://evil.example/", range));
    expect(links.open).not.toHaveBeenCalled();
    expect(screen.getByText("https://evil.example/")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Open" })));
    expect(links.open).toHaveBeenCalledWith("p1", { kind: "url", url: "https://evil.example/" });
    act(() => handler.activate({ ctrlKey: true, button: 0 }, "https://example.com/b", range));
    expect(links.open).toHaveBeenLastCalledWith("p1", {
      kind: "url",
      url: "https://example.com/b",
    });
    handler.hover({}, "https://a.example/\u202Egpj");
    expect(document.querySelector("[title*='https://a.example/\uFFFDgpj']")).not.toBeNull();
  });
});
