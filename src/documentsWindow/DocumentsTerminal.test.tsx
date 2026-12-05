// TASK-000100 (DEC-000049): the Documents window's terminal pane — shown and hidden with its button and Ctrl+J and kept
// in app.json, a shell per project started in the active document's folder over the window's own commands, the `cd`
// when the active document changes, the folder offered while a command runs, and the pane's state taken once.
// TASK-000117: Ctrl+click links in its output, and a start refused by the terminal gate leading to the main window.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DocumentsWindowEvent,
  EffectiveSettings,
  FileContent,
  TerminalFollow,
} from "../ipc/types";
import type { TerminalPaneProps } from "../terminal/TerminalPane";
import { matchShortcut, matchDocumentsWindowShortcut } from "../ui/shortcuts";
import { paletteCommands } from "../ui/commands";
import { bootstrapDocumentsWindow, type DocumentsWindowIpc } from "./bootstrapDocumentsWindow";
import { DocumentsWindowApp, terminalToggleTitle } from "./DocumentsWindowApp";
import { documentsTerminalIpc, GATED_TEXT, suggestionLine } from "./DocumentsTerminal";
import { FOLLOW_DELAY_MS } from "./terminalFollow";
import { createDocumentsWindowState, TERMINAL_SAVE_MS } from "./windowState";

// The editor is not under test here.
vi.mock("../ui/documents/DocumentsPanel", () => ({
  DocumentsPanel: () => <div data-testid="documents-panel" />,
}));

// A stand-in for the xterm pane: it starts its shell as TerminalPane does and has xterm's input.
const panes: TerminalPaneProps[] = [];
vi.mock("../terminal/TerminalPane", () => ({
  TerminalPane: (props: TerminalPaneProps) => {
    panes.push(props);
    useEffect(() => {
      void props.ipc
        .ptySpawn(props.projectId, props.role, props.cwd, 80, 24, {
          onData: () => undefined,
          onExit: () => undefined,
        })
        .then((r) => props.onCwd?.(r.cwd))
        // A refused start: the real pane says so in the terminal.
        .catch(() => undefined);
      // Once per mount, as the real pane starts its shell.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <textarea className="xterm-helper-textarea" aria-label="Terminal input" />;
  },
}));

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

afterEach(() => {
  panes.length = 0;
  vi.useRealTimers();
});

function setup(follow: TerminalFollow = "typed") {
  let onEvent: (e: DocumentsWindowEvent) => void = () => {};
  const text: FileContent = {
    kind: "text",
    text: "x",
    editable: true,
    baseline: { mtimeNs: "1", size: 1, sha256: "h" },
  };
  const ipc = {
    settingsLoad: vi.fn(async () => ({
      settings: {
        documents: { keepDrafts: false, defaultMode: "view", tabWidth: 4, inlineBlame: true },
        terminal: { fontSize: 15, scrollback: 2000 },
        keyboard: { shortcuts: {} },
      } as unknown as EffectiveSettings,
      notices: [],
      globalVersion: null,
      projectVersion: null,
      shared: null,
    })),
    fsReadFile: vi.fn(async () => text),
    fsStat: vi.fn(async (_id: string, path: string) => {
      if (path === "gone.ts") throw { kind: "NotFound", message: "gone.ts does not exist" };
      return { kind: path === "src" ? "dir" : "file", size: 1, mtimeNs: "1" };
    }),
    openUrl: vi.fn(async (_url: string) => {}),
    fsEditorConfig: vi.fn(async () => ({ files: [], problems: [] })),
    projectTrustStatus: vi.fn(async () => ({ trusted: false, root: "/p" })),
    draftsWrite: vi.fn(async () => {}),
    draftsDelete: vi.fn(async () => {}),
    documentsWindowListen: vi.fn(async (on: (e: DocumentsWindowEvent) => void) => {
      onEvent = on;
    }),
    documentsWindowWatchListen: vi.fn(async () => {}),
    documentsWindowTabs: vi.fn(async () => {}),
    documentsWindowToMain: vi.fn(async (_p: string, _b: unknown, _f: boolean) => {}),
    documentsWindowReturned: vi.fn(async () => {}),
    documentsWindowOptionsSet: vi.fn(async () => {}),
    documentsWindowClose: vi.fn(async () => {}),
    documentsWindowTerminalSet: vi.fn(async (_visible: boolean, _split: number) => {}),
    documentsTerminalSpawn: vi.fn(async (_id: string, cwd: string | null) => ({
      sessionId: "s1",
      cwd: cwd ?? ".",
      notice: null,
      resumeWithheld: null,
    })),
    documentsTerminalWrite: vi.fn(async () => {}),
    documentsTerminalWriteBinary: vi.fn(async () => {}),
    documentsTerminalResize: vi.fn(async () => {}),
    documentsTerminalAck: vi.fn(async () => {}),
    documentsTerminalKill: vi.fn(async () => {}),
    documentsTerminalStatus: vi.fn(async () => []),
    documentsTerminalCd: vi.fn(async (_id: string, _path: string) => follow),
    clipboardRead: vi.fn(async () => null),
    clipboardWrite: vi.fn(async () => {}),
  };
  const app = bootstrapDocumentsWindow(ipc as unknown as DocumentsWindowIpc);
  const state = (visible: boolean, split = 0.4) =>
    act(() =>
      onEvent({
        kind: "state",
        projects: [
          { id: "p1", name: "one", root: "/one" },
          { id: "p2", name: "two", root: "/two" },
        ],
        active: "p1",
        panelTabs: {},
        alwaysOnTop: false,
        reopenAtStart: false,
        closeAsked: 0,
        terminal: { visible, split },
      }),
    );
  return { app, ipc, state };
}

const toggle = () => screen.getByRole("button", { name: "Terminal" });
const ctrlJ = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "j",
    code: "KeyJ",
    ctrlKey: true,
  });

describe("the Documents window's terminal pane (TASK-000100)", () => {
  it("is shown and hidden with its button and Ctrl+J, and kept in app.json", async () => {
    const t = setup();
    render(<DocumentsWindowApp app={t.app} />);
    await flush();
    await t.state(false);
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("documents-terminal")).not.toBeVisible();
    // No shell before the pane is first shown.
    expect(t.ipc.documentsTerminalSpawn).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await flush();
    expect(t.ipc.documentsWindowTerminalSet).toHaveBeenLastCalledWith(true, 0.4);
    expect(t.ipc.documentsTerminalSpawn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("separator", { name: "Resize the terminal" })).toBeInTheDocument();
    // Ctrl+J from inside the terminal hides it; the shell keeps running (no second start when shown again).
    expect(document.activeElement).toBe(screen.getByLabelText("Terminal input"));
    ctrlJ();
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    await flush();
    expect(t.ipc.documentsWindowTerminalSet).toHaveBeenLastCalledWith(false, 0.4);
    expect(screen.queryByRole("separator", { name: "Resize the terminal" })).toBeNull();
    ctrlJ();
    await flush();
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    expect(t.ipc.documentsTerminalSpawn).toHaveBeenCalledTimes(1);
    // The settings' terminal font size and scrollback.
    expect(panes.at(-1)).toMatchObject({ fontSize: 15, scrollback: 2000, title: "Terminal" });
  });

  it("starts in the active document's folder and follows the next one with a cd", async () => {
    const t = setup();
    t.app.storeFor("p1").getState().open("src/ui/a.ts");
    render(<DocumentsWindowApp app={t.app} />);
    await flush();
    await t.state(true);
    await flush();
    expect(t.ipc.documentsTerminalSpawn).toHaveBeenCalledWith(
      "p1",
      "src/ui",
      80,
      24,
      expect.anything(),
    );
    vi.useFakeTimers();
    act(() => t.app.storeFor("p1").getState().open("docs/b.md"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOLLOW_DELAY_MS + 10);
    });
    expect(t.ipc.documentsTerminalCd).toHaveBeenLastCalledWith("p1", "docs");
    // A file in the root: the project folder.
    act(() => t.app.storeFor("p1").getState().open("README.md"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOLLOW_DELAY_MS + 10);
    });
    expect(t.ipc.documentsTerminalCd).toHaveBeenLastCalledWith("p1", "");
  });

  it("offers the folder while a command runs; a click types the cd", async () => {
    const t = setup("busy");
    t.app.storeFor("p1").getState().open("a.txt");
    render(<DocumentsWindowApp app={t.app} />);
    await flush();
    await t.state(true);
    await flush();
    vi.useFakeTimers();
    act(() => t.app.storeFor("p1").getState().open("lib/b.txt"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOLLOW_DELAY_MS + 10);
    });
    const offer = screen.getByRole("group", { name: "The document's folder" });
    expect(offer).toHaveTextContent(suggestionLine("busy", "lib"));
    t.ipc.documentsTerminalCd.mockResolvedValueOnce("typed");
    fireEvent.click(within(offer).getByRole("button", { name: "Go there" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(t.ipc.documentsTerminalCd).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("group", { name: "The document's folder" })).toBeNull();
  });

  it("opens links on Ctrl+click as the main window's terminals: web addresses through open_url, project files here (TASK-000117)", async () => {
    const t = setup();
    render(<DocumentsWindowApp app={t.app} />);
    await flush();
    await t.state(true);
    await flush();
    const links = panes.at(-1)!.links!;
    expect(links).toBeDefined();
    // Only files of the project (the backend's guard answers in fs_stat).
    expect(await links.isFile("p1", "src/a.ts")).toBe(true);
    expect(await links.isFile("p1", "src")).toBe(false);
    expect(await links.isFile("p1", "gone.ts")).toBe(false);
    expect(t.ipc.fsStat).toHaveBeenCalledWith("p1", "src/a.ts");
    act(() => links.open("p1", { kind: "url", url: "https://example.org/x" }));
    await flush();
    expect(t.ipc.openUrl).toHaveBeenCalledWith("https://example.org/x");
    act(() => links.open("p1", { kind: "file", path: "src/a.ts", line: 12, column: 3 }));
    await flush();
    const doc = t.app
      .storeFor("p1")
      .getState()
      .docs.find((d) => d.id === "src/a.ts");
    expect(doc).toMatchObject({
      path: "src/a.ts",
      preview: true,
      goto: { line: 12, range: [2, 2] },
    });
    // A refused web address is said.
    t.ipc.openUrl.mockRejectedValueOnce({ kind: "Invalid", message: "not allowed" });
    act(() => links.open("p1", { kind: "url", url: "https://example.org/y" }));
    await flush();
    expect(t.app.window.getState().notice).toBe("Could not open the link: not allowed");
  });

  it("a start the terminal gate refuses offers the main window, where the gate is answered (TASK-000117)", async () => {
    const t = setup();
    t.ipc.documentsTerminalSpawn.mockRejectedValueOnce({
      kind: "Gated",
      message: "The terminals of this folder have not been started",
    });
    render(<DocumentsWindowApp app={t.app} />);
    await flush();
    await t.state(true);
    await flush();
    const bar = screen.getByRole("group", { name: "The terminals have not been started" });
    expect(bar).toHaveTextContent(GATED_TEXT);
    fireEvent.click(within(bar).getByRole("button", { name: "Show in Kodare" }));
    await flush();
    expect(t.ipc.documentsWindowToMain).toHaveBeenCalledWith("p1", { kind: "terminals" }, true);
    // Answered there: Try again starts the shell.
    fireEvent.click(within(bar).getByRole("button", { name: "Try again" }));
    await flush();
    expect(t.ipc.documentsTerminalSpawn).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("group", { name: "The terminals have not been started" })).toBeNull();
  });

  it("only the gate's refusal counts as gated (TASK-000117)", async () => {
    const t = setup();
    const gated = vi.fn();
    const follower = { started: vi.fn(), ended: vi.fn(), input: vi.fn() };
    const ipc = documentsTerminalIpc(t.ipc as never, follower as never, gated);
    const handlers = { onData: () => undefined, onExit: () => undefined };
    t.ipc.documentsTerminalSpawn.mockRejectedValueOnce({ kind: "Io", message: "no shell" });
    await expect(ipc.ptySpawn("p1", "personal", null, 80, 24, handlers)).rejects.toBeDefined();
    expect(gated).toHaveBeenLastCalledWith(false);
    t.ipc.documentsTerminalSpawn.mockRejectedValueOnce({ kind: "Gated", message: "not known" });
    await expect(ipc.ptySpawn("p1", "personal", null, 80, 24, handlers)).rejects.toBeDefined();
    expect(gated).toHaveBeenLastCalledWith(true);
    await ipc.ptySpawn("p1", "personal", null, 80, 24, handlers);
    expect(gated).toHaveBeenLastCalledWith(false);
  });

  it("passes the user's keystrokes on through the window's own command", async () => {
    const t = setup();
    render(<DocumentsWindowApp app={t.app} />);
    await flush();
    await t.state(true);
    await flush();
    const ipc = panes.at(-1)!.ipc;
    await ipc.ptyWrite("s1", "ls\r");
    expect(t.ipc.documentsTerminalWrite).toHaveBeenCalledWith("s1", "ls\r");
    await ipc.ptyResize("s1", 100, 30);
    expect(t.ipc.documentsTerminalResize).toHaveBeenCalledWith("s1", 100, 30);
    // Never Claude Code's lines in this shell.
    await expect(ipc.ptyWriteClaude("s1", "/clear")).rejects.toThrow();
  });
});

describe("the pane's state in the window (TASK-000100)", () => {
  const event = (
    visible: boolean,
    split: number,
  ): Extract<DocumentsWindowEvent, { kind: "state" }> => ({
    kind: "state",
    projects: [],
    active: null,
    panelTabs: {},
    alwaysOnTop: false,
    reopenAtStart: false,
    closeAsked: 0,
    terminal: { visible, split },
  });

  it("is taken from the first state only, kept in bounds, and saved: at once when shown, after a drag pauses", async () => {
    vi.useFakeTimers();
    const setTerminal = vi.fn(async () => {});
    const win = createDocumentsWindowState({ setOptions: vi.fn(), close: vi.fn(), setTerminal });
    win.getState().apply(event(true, 5));
    expect(win.getState().terminal).toEqual({ visible: true, split: 0.9 });
    win.getState().apply(event(false, 0.2));
    expect(win.getState().terminal).toEqual({ visible: true, split: 0.9 });
    win.getState().setTerminal({ split: 0.5 });
    win.getState().setTerminal({ split: 0.45 });
    expect(setTerminal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TERMINAL_SAVE_MS + 10);
    expect(setTerminal).toHaveBeenCalledTimes(1);
    expect(setTerminal).toHaveBeenLastCalledWith({ visible: true, split: 0.45 });
    win.getState().setTerminal({ visible: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(setTerminal).toHaveBeenLastCalledWith({ visible: false, split: 0.45 });
    win.getState().setTerminal({ split: Number.NaN });
    expect(win.getState().terminal.split).toBe(0.35);
  });
});

describe("its shortcut (TASK-000100)", () => {
  it("acts in the Documents window only, and the main window's palette only lists it", () => {
    const key = {
      key: "j",
      code: "KeyJ",
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    };
    expect(matchDocumentsWindowShortcut(key)).toBe("documentsTerminal");
    expect(matchShortcut(key)).toBeNull();
    expect(paletteCommands().find((c) => c.name.includes("Documents window's terminal"))).toEqual({
      action: null,
      name: "Show or hide the Documents window's terminal",
      keys: "Ctrl+J",
      area: "Documents window",
    });
    expect(terminalToggleTitle(false, "Ctrl+J")).toBe(
      "Show a terminal in the document's folder (Ctrl+J)",
    );
    expect(terminalToggleTitle(true, "")).toBe("Hide the terminal");
  });
});
