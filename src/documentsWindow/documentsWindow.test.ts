// TASK-000090 (DEC-000042): one document in one place — the store's routing and hand-over, the messages between the
// Documents panel and the Documents window, the main window's link, and the window's follow-the-active-project state.
import { describe, expect, it, vi } from "vitest";
import {
  IpcError,
  type Baseline,
  type DocumentsMainEvent,
  type FileContent,
  type OpenIn,
  type WindowTab,
  type WriteOutcome,
} from "../ipc/types";
import * as D from "../state/documents";
import {
  createDocumentsStore,
  type DocumentsStoreApi,
  type OpenTarget,
} from "../state/documentsStore";
import { createDocumentsWindowLink } from "./mainLink";
import { goesToWindow, parseDoc, parseMessage } from "./messages";
import { createDocumentsWindowState } from "./windowState";

const base = (size: number): Baseline => ({ mtimeNs: String(size), size, sha256: `h${size}` });
const flush = () => new Promise((r) => setTimeout(r, 0));

function documents(
  files: Record<string, string> = { "a.txt": "one", "b.txt": "two" },
  route?: (t: OpenTarget) => boolean,
) {
  const disk = { ...files };
  const fsReadFile = vi.fn(async (_id: string, path: string): Promise<FileContent> => {
    const text = disk[path];
    if (text === undefined) throw new IpcError("NotFound", `${path} does not exist`);
    return { kind: "text", text, editable: true, baseline: base(text.length) };
  });
  const fsWriteFile = vi.fn(
    async (_id: string, path: string, content: string): Promise<WriteOutcome> => {
      disk[path] = content;
      return { kind: "saved", baseline: base(content.length) };
    },
  );
  const notify = vi.fn();
  const store = createDocumentsStore("p1", { fsReadFile, fsWriteFile }, notify, { route });
  const doc = (id: string) => store.getState().docs.find((d) => d.id === id);
  return { store, disk, fsReadFile, notify, doc };
}

describe("the documents store between the panel and the window (TASK-000090)", () => {
  it("asks `route` before a new tab opens, and opens nothing when the other place takes it", () => {
    const route = vi.fn((t: OpenTarget) => t.kind === "file" && t.path === "b.txt");
    const { store, doc } = documents(undefined, route);
    store.getState().open("a.txt", { preview: true });
    store.getState().open("b.txt", { goto: { line: 3 } });
    expect(doc("a.txt")).toBeDefined();
    expect(doc("b.txt")).toBeUndefined();
    expect(route).toHaveBeenCalledWith({
      kind: "file",
      path: "b.txt",
      options: { goto: { line: 3 } },
    });
    // Already open here: no question; `here` opens here whatever the route says.
    route.mockClear();
    store.getState().open("a.txt");
    expect(route).not.toHaveBeenCalled();
    store.getState().open("b.txt", { here: true });
    expect(doc("b.txt")).toBeDefined();
    // Views too, unless opened `here`.
    route.mockReturnValue(true);
    store.getState().openView(D.gitHistoryView("a.txt"));
    expect(doc(D.viewTabId(D.gitHistoryView("a.txt")))).toBeUndefined();
    store.getState().openView(D.gitHistoryView("a.txt"), true);
    expect(doc(D.viewTabId(D.gitHistoryView("a.txt")))).toBeDefined();
  });

  it("hands a tab over with its unsaved changes, and the other store takes it as it was", async () => {
    const from = documents();
    from.store.getState().open("a.txt");
    await flush();
    from.store.getState().edit("a.txt", "one, edited");
    // The view's pending keystrokes are handed over first.
    from.store
      .getState()
      .setFlusher(D.editorKey(from.doc("a.txt")!), () =>
        from.store.getState().edit("a.txt", "one, edited more"),
      );
    const doc = from.store.getState().handOver("a.txt")!;
    expect(D.currentText(doc)).toBe("one, edited more");
    from.store.getState().release("a.txt");
    expect(from.doc("a.txt")).toBeUndefined();
    // Not offered by "Reopen the last closed tab": it is open elsewhere.
    expect(from.store.getState().closedTabs).toEqual([]);

    const to = documents();
    const sent = parseDoc(JSON.parse(JSON.stringify(doc)))!;
    const id = to.store.getState().adopt(sent);
    expect(id).toBe("a.txt");
    const there = to.doc("a.txt")!;
    expect(to.store.getState().activeId).toBe("a.txt");
    expect(D.isDirty(there)).toBe(true);
    expect(D.currentText(there)).toBe("one, edited more");
    expect(there.baseline).toEqual(doc.baseline);
    expect(there.uid).not.toBe(doc.uid);
    expect(there.preview).toBe(false);
    // Checked against the disk once it arrived (it may have changed on its way).
    await flush();
    expect(to.fsReadFile).toHaveBeenCalledWith("p1", "a.txt", false);
    // Saved there like any tab.
    expect(await to.store.getState().save("a.txt")).toBe("saved");
    expect(to.disk["a.txt"]).toBe("one, edited more");
  });

  it("adopts an untitled document under a free name, and never replaces unsaved work of the same file", async () => {
    const from = documents();
    from.store.getState().newUntitled();
    from.store.getState().edit(D.untitledId(1), "draft");
    const untitled = from.store.getState().handOver(D.untitledId(1))!;

    const to = documents();
    to.store.getState().newUntitled();
    const id = to.store.getState().adopt(untitled);
    expect(id).toBe(D.untitledId(2));
    expect(D.currentText(to.doc(id)!)).toBe("draft");

    to.store.getState().open("a.txt", { here: true });
    await flush();
    to.store.getState().edit("a.txt", "mine");
    from.store.getState().open("a.txt", { here: true });
    await flush();
    from.store.getState().edit("a.txt", "theirs");
    const other = to.store.getState().adopt(from.store.getState().handOver("a.txt")!);
    expect(D.currentText(to.doc("a.txt")!)).toBe("mine");
    expect(D.currentText(to.doc(other)!)).toBe("theirs");
    expect(to.notify).toHaveBeenCalled();
  });

  it("does not hand over Settings, a decision or a task", () => {
    const { store } = documents();
    store.getState().openView("settings", true);
    store.getState().openView(D.decisionViewOf("DEC-000001"), true);
    store.getState().openView(D.taskViewOf("TASK-000001"), true);
    for (const d of store.getState().docs) expect(store.getState().handOver(d.id)).toBeNull();
  });
});

describe("the messages between the two places", () => {
  it("checks every message and refuses what it cannot take", () => {
    expect(
      parseMessage({ kind: "open", path: "src/a.ts", options: { goto: { line: 2 } } }),
    ).toEqual({ kind: "open", path: "src/a.ts", options: { goto: { line: 2 } } });
    expect(parseMessage({ kind: "open", path: "/etc/passwd" })).toBeNull();
    expect(parseMessage({ kind: "open", path: "a", options: { root: "home" } })).toBeNull();
    expect(parseMessage({ kind: "open", path: "a", options: { goto: { line: 0 } } })).toBeNull();
    expect(parseMessage({ kind: "view", view: D.commitView("abcdef12") })).toEqual({
      kind: "view",
      view: "commit:abcdef12",
    });
    // Settings, decisions and tasks stay in the panel (DEC-000042 `views`).
    expect(parseMessage({ kind: "view", view: "settings" })).toBeNull();
    // A decision a link in the window names opens in the panel.
    expect(parseMessage({ kind: "view", view: D.decisionViewOf("DEC-000001") })).toEqual({
      kind: "view",
      view: "decision:DEC-000001",
    });
    expect(parseMessage({ kind: "show", id: "a.txt" })).toEqual({ kind: "show", id: "a.txt" });
    expect(parseMessage({ kind: "terminals", extra: 1 })).toEqual({ kind: "terminals" });
    expect(parseMessage({ kind: "run", command: "rm" })).toBeNull();
    expect(parseMessage(null)).toBeNull();
  });

  it("takes a handed-over tab only when its id is the one its path, root or view gives", () => {
    const { store } = documents();
    store.getState().newUntitled();
    const doc = store.getState().handOver(D.untitledId(1))!;
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).not.toBeNull();
    const file = { ...doc, kind: "file", path: "a.txt", id: "b.txt" };
    expect(parseDoc(file)).toBeNull();
    expect(parseDoc({ ...file, id: "a.txt" })).not.toBeNull();
    expect(
      parseDoc({ ...file, id: D.fileDocId("a.txt", "aiWorkspace"), root: "aiWorkspace" }),
    ).not.toBeNull();
    expect(parseDoc({ ...file, id: "a.txt", root: "elsewhere" })).toBeNull();
    expect(
      parseDoc({ ...file, id: "a.txt", load: { status: "loaded", content: { kind: "exe" } } }),
    ).toBeNull();
    expect(parseDoc({ ...doc, kind: "view", id: D.SETTINGS_ID })).toBeNull();
    expect(
      parseDoc({ ...doc, kind: "view", id: D.viewTabId(D.gitHistoryView("a.txt")) }),
    ).not.toBeNull();
  });

  it("sends files, diffs, commits and histories to the window, never Settings, decisions or tasks", () => {
    expect(goesToWindow({ kind: "file", path: "a", options: {} })).toBe(true);
    expect(goesToWindow({ kind: "view", view: D.gitHistoryView("a") })).toBe(true);
    expect(goesToWindow({ kind: "view", view: D.commitView("abcdef12") })).toBe(true);
    expect(goesToWindow({ kind: "view", view: D.gitDiffView("a") })).toBe(true);
    expect(goesToWindow({ kind: "view", view: "settings" })).toBe(false);
    expect(goesToWindow({ kind: "view", view: D.taskViewOf("TASK-000001") })).toBe(false);
    expect(goesToWindow({ kind: "view", view: D.DECISION_HISTORY_VIEW })).toBe(false);
  });
});

function link(openIn: OpenIn = "panel") {
  let onEvent: (e: DocumentsMainEvent) => void = () => {};
  const ipc = {
    documentsWindowOpen: vi.fn(async () => {}),
    documentsWindowSend: vi.fn(async (_p: string, _b: unknown, _f: boolean) => {}),
    documentsWindowPanelTabs: vi.fn(async () => {}),
    documentsWindowMainListen: vi.fn(async (on: (e: DocumentsMainEvent) => void) => {
      onEvent = on;
    }),
    documentsWindowReturn: vi.fn(async (_ids: string[]): Promise<unknown[]> => []),
  };
  const setting = { openIn };
  const showPanel = vi.fn();
  const showTerminals = vi.fn();
  const windowFilesChanged = vi.fn();
  const notify = vi.fn();
  let panel: DocumentsStoreApi | undefined;
  const l = createDocumentsWindowLink({
    ipc,
    openIn: () => setting.openIn,
    documents: (id) => (id === "p1" ? panel : undefined),
    showPanel,
    showTerminals,
    windowFilesChanged,
    notify,
  });
  const docs = documents(undefined, (t) => l.route("p1", t));
  panel = docs.store;
  void l.start();
  const tabs = (list: WindowTab[]) => onEvent({ kind: "tabs", projectId: "p1", tabs: list });
  const message = (body: unknown) => onEvent({ kind: "message", projectId: "p1", body });
  return {
    l,
    ipc,
    setting,
    showPanel,
    showTerminals,
    windowFilesChanged,
    notify,
    docs,
    tabs,
    message,
  };
}

const tab = (id: string, unsaved = false): WindowTab => ({
  id,
  path: id,
  root: "project",
  unsaved,
});

describe("the main window's link to the Documents window", () => {
  it("shows the project's terminals, not Documents, when the window's terminal met the gate (TASK-000117)", async () => {
    const { showPanel, showTerminals, message } = link();
    await flush();
    message({ kind: "terminals" });
    expect(showTerminals).toHaveBeenCalledWith("p1");
    expect(showPanel).not.toHaveBeenCalled();
  });

  it("opens files in the panel by default, and in the window when the setting says so", async () => {
    const { ipc, setting, docs } = link();
    docs.store.getState().open("a.txt", { preview: true });
    expect(docs.doc("a.txt")).toBeDefined();
    expect(ipc.documentsWindowSend).not.toHaveBeenCalled();
    setting.openIn = "window";
    docs.store.getState().open("b.txt", { preview: true });
    docs.store.getState().openView(D.gitHistoryView("b.txt"));
    // Settings stays in the panel.
    docs.store.getState().openView("settings");
    await flush();
    expect(docs.doc("b.txt")).toBeUndefined();
    expect(docs.doc(D.SETTINGS_ID)).toBeDefined();
    expect(ipc.documentsWindowSend.mock.calls).toEqual([
      // A preview (an Explorer click) leaves the focus where it is.
      ["p1", { kind: "open", path: "b.txt", options: { preview: true } }, false],
      ["p1", { kind: "view", view: "githistory:b.txt" }, true],
    ]);
    // A file open in the panel stays there (one place at a time).
    docs.store.getState().open("a.txt");
    expect(ipc.documentsWindowSend).toHaveBeenCalledTimes(2);
  });

  it("opens a document where it is: in the window when it is open there, whatever the setting", async () => {
    const { ipc, docs, tabs, windowFilesChanged, l } = link("panel");
    await flush();
    tabs([tab("b.txt", true)]);
    expect(windowFilesChanged).toHaveBeenCalledWith("p1");
    expect(l.windowFiles("p1", "project")).toEqual(["b.txt"]);
    expect(l.inWindow("p1", "b.txt")).toBe(true);
    docs.store.getState().open("b.txt", { goto: { line: 4 } });
    await flush();
    expect(docs.doc("b.txt")).toBeUndefined();
    expect(ipc.documentsWindowSend).toHaveBeenCalledWith(
      "p1",
      { kind: "open", path: "b.txt", options: { goto: { line: 4 } } },
      true,
    );
    // The same tabs again: the watch set is not sent again.
    windowFilesChanged.mockClear();
    tabs([tab("b.txt", false)]);
    expect(windowFilesChanged).not.toHaveBeenCalled();
  });

  it("opens it in the panel when the window cannot take it", async () => {
    const { ipc, setting, docs, notify } = link();
    setting.openIn = "window";
    ipc.documentsWindowSend.mockRejectedValueOnce(new IpcError("Unavailable", "no window"));
    docs.store.getState().open("a.txt");
    await flush();
    await flush();
    expect(docs.doc("a.txt")).toBeDefined();
    expect(notify).toHaveBeenCalled();
  });

  it("moves a tab to the window with its unsaved changes, and back when that fails", async () => {
    const { ipc, l, docs } = link();
    docs.store.getState().open("a.txt");
    await flush();
    docs.store.getState().edit("a.txt", "edited");
    await l.moveToWindow("p1", "a.txt");
    expect(docs.doc("a.txt")).toBeUndefined();
    const [project, body, focus] = ipc.documentsWindowSend.mock.calls[0]!;
    expect([project, focus]).toEqual(["p1", true]);
    const message = parseMessage(JSON.parse(JSON.stringify(body)));
    expect(message?.kind === "adopt" && D.currentText(message.doc)).toBe("edited");

    docs.store.getState().open("b.txt", { here: true });
    await flush();
    docs.store.getState().edit("b.txt", "kept");
    ipc.documentsWindowSend.mockRejectedValueOnce(new IpcError("Unavailable", "no window"));
    await l.moveToWindow("p1", "b.txt");
    expect(D.currentText(docs.doc("b.txt")!)).toBe("kept");
  });

  it("takes a tab the window moved to the panel, and shows the panel", async () => {
    const { docs, message, showPanel } = link();
    const other = documents();
    other.store.getState().open("a.txt");
    await flush();
    other.store.getState().edit("a.txt", "from the window");
    message(
      JSON.parse(JSON.stringify({ kind: "adopt", doc: other.store.getState().handOver("a.txt") })),
    );
    expect(showPanel).toHaveBeenCalledWith("p1");
    expect(D.currentText(docs.doc("a.txt")!)).toBe("from the window");
    // A malformed message changes nothing.
    message({ kind: "adopt", doc: { id: "x" } });
    expect(docs.store.getState().docs).toHaveLength(1);
  });

  it("takes the window's unsaved documents back before projects close", async () => {
    const { ipc, l, docs, tabs } = link();
    await flush();
    // Nothing unsaved there: nothing is asked.
    tabs([tab("b.txt")]);
    await l.takeBack(["p1"]);
    expect(ipc.documentsWindowReturn).not.toHaveBeenCalled();
    tabs([tab("b.txt", true)]);
    const other = documents();
    other.store.getState().open("b.txt");
    await flush();
    other.store.getState().edit("b.txt", "unsaved there");
    const doc = JSON.parse(JSON.stringify(other.store.getState().handOver("b.txt")));
    ipc.documentsWindowReturn.mockResolvedValueOnce([
      { projectId: "p1", doc },
      { projectId: "gone", doc },
      { projectId: "p1", doc: { id: "bad" } },
    ]);
    await l.takeBack(["p1"]);
    expect(ipc.documentsWindowReturn).toHaveBeenCalledWith(["p1"]);
    expect(D.currentText(docs.doc("b.txt")!)).toBe("unsaved there");
    expect(docs.store.getState().docs).toHaveLength(1);
  });

  it("reports the panel's tabs when they changed", async () => {
    const { ipc, l } = link();
    const a = documents().store;
    a.getState().open("a.txt");
    l.reportPanel("p1", a.getState().docs);
    l.reportPanel("p1", a.getState().docs);
    await flush();
    expect(ipc.documentsWindowPanelTabs.mock.calls).toEqual([["p1", ["a.txt"]]]);
  });
});

describe("the Documents window's state", () => {
  const state = (active: string | null, closeAsked = 0) => ({
    kind: "state" as const,
    projects: [
      { id: "p1", name: "one", root: "/one" },
      { id: "p2", name: "two", root: "/two" },
    ],
    active,
    panelTabs: { p1: ["a.txt"] },
    alwaysOnTop: false,
    reopenAtStart: true,
    closeAsked,
  });

  it("follows the main window's active project, and shows the project it asks about while closing", () => {
    const win = createDocumentsWindowState({ setOptions: vi.fn(), close: vi.fn() });
    win.getState().apply(state("p1"));
    expect(win.getState().current).toBe("p1");
    win.getState().apply(state("p2"));
    expect(win.getState().current).toBe("p2");
    win.getState().ask("p1");
    expect(win.getState().current).toBe("p1");
    win.getState().apply(state("p2"));
    expect(win.getState().current).toBe("p1");
    win.getState().ask(null);
    expect(win.getState().current).toBe("p2");
    // No active project open: none shown.
    win.getState().apply({ ...state(null), projects: [] });
    expect(win.getState().current).toBeNull();
  });

  it("goes back to the backend's options when a change fails", async () => {
    const setOptions = vi.fn().mockRejectedValue(new IpcError("Io", "no"));
    const win = createDocumentsWindowState({ setOptions, close: vi.fn() });
    win.getState().apply(state("p1"));
    await win.getState().setOptions({ alwaysOnTop: true });
    expect(win.getState().alwaysOnTop).toBe(false);
    expect(win.getState().optionsError).toBe("no");
  });
});
