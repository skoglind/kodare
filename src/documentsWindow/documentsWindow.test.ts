import { describe, expect, it, vi } from "vitest";
import {
  IpcError,
  type Baseline,
  type DocumentsMainEvent,
  type FileContent,
  type FileStat,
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
import { parseDoc, parseMessage } from "./messages";
import { flush } from "../test/flush";

const base = (size: number): Baseline => ({ mtimeNs: String(size), size, sha256: `h${size}` });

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

describe("the documents store between the panel and the window", () => {
  it("hands a tab over with its unsaved changes, and the other store takes it as it was", async () => {
    const from = documents();
    from.store.getState().open("a.txt");
    await flush();
    from.store.getState().edit("a.txt", "one, edited");
    from.store
      .getState()
      .setFlusher(D.editorKey(from.doc("a.txt")!), () =>
        from.store.getState().edit("a.txt", "one, edited more"),
      );
    const doc = from.store.getState().handOver("a.txt")!;
    expect(D.currentText(doc)).toBe("one, edited more");
    from.store.getState().release("a.txt");
    expect(from.doc("a.txt")).toBeUndefined();

    const to = documents();
    const sent = parseDoc(JSON.parse(JSON.stringify(doc)))!;
    const id = to.store.getState().adopt(sent);
    expect(id).toBe("a.txt");
    const there = to.doc("a.txt")!;
    expect(to.store.getState().activeId).toBe("a.txt");
    expect(D.isDirty(there)).toBe(true);
    expect(D.currentText(there)).toBe("one, edited more");
    expect(D.baselineOf(there)).toEqual(D.baselineOf(doc));
    expect(there.uid).not.toBe(doc.uid);
    expect(there.preview).toBe(false);
    await flush();
    expect(to.fsReadFile).toHaveBeenCalledWith(
      "p1",
      "a.txt",
      false,
      undefined,
      D.baselineOf(doc)!.sha256,
    );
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
    expect(parseMessage({ kind: "view", view: D.commitView("abcdef12"), preview: true })).toEqual({
      kind: "view",
      view: D.commitView("abcdef12"),
      preview: true,
    });
    expect(parseMessage({ kind: "view", view: D.commitView("abcdef12"), preview: 1 })).toBeNull();
    expect(parseMessage({ kind: "view", view: "settings" })).toBeNull();
    expect(parseMessage({ kind: "view", view: D.decisionViewOf("DEC-000001") })).toEqual({
      kind: "view",
      view: "decision:DEC-000001",
    });
    expect(parseMessage({ kind: "show", id: "a.txt" })).toEqual({ kind: "show", id: "a.txt" });
    expect(parseMessage({ kind: "terminals" })).toBeNull();
    expect(parseMessage({ kind: "run", command: "rm" })).toBeNull();
    expect(parseMessage(null)).toBeNull();
  });
});

function link() {
  let onEvent: (e: DocumentsMainEvent) => void = () => {};
  const ipc = {
    documentsWindowOpen: vi.fn(async () => {}),
    documentsWindowSend: vi.fn(async (_p: string, _b: unknown, _f: boolean | null) => {}),
    documentsWindowPanelTabs: vi.fn(async () => {}),
    documentsWindowMainListen: vi.fn(async (on: (e: DocumentsMainEvent) => void) => {
      onEvent = on;
    }),
    documentsWindowReturn: vi.fn(async (_ids: string[]): Promise<unknown[]> => []),
    fsStat: vi.fn(async (_p: string, path: string): Promise<FileStat> => {
      if (path === "gone.txt") throw new IpcError("NotFound", "gone");
      return { kind: "file", size: 1, mtimeNs: "1" };
    }),
  };
  const showPanel = vi.fn();
  const windowFilesChanged = vi.fn();
  const commentDiff = vi.fn();
  const notify = vi.fn();
  let panel: DocumentsStoreApi | undefined;
  const l = createDocumentsWindowLink({
    ipc,
    documents: (id) => (id === "p1" ? panel : undefined),
    drafts: () => undefined,
    showPanel,
    windowFilesChanged,
    commentDiff,
    notify,
  });
  const docs = documents(undefined, (t) => l.route("p1", t));
  panel = docs.store;
  void l.start();
  const tabs = (list: WindowTab[]) => onEvent({ kind: "tabs", projectId: "p1", tabs: list });
  const message = (body: unknown) => onEvent({ kind: "message", projectId: "p1", body });
  const windowIsOpen = (open: boolean) => onEvent({ kind: "open", open });
  return {
    l,
    ipc,
    showPanel,
    windowFilesChanged,
    commentDiff,
    notify,
    docs,
    tabs,
    message,
    windowIsOpen,
  };
}

describe("the main window's link to the Documents window", () => {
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
});
