// T-INV-64 — document tabs in the model and the store: next / previous, moves, Edit ↔ view, folder hints for
// same-named tabs, reopening closed tabs (DOC-09, -10, -11, -13).
import { describe, expect, it, vi } from "vitest";
import { IpcError, type Baseline, type FileContent } from "../ipc/types";
import * as D from "./documents";
import { CLOSED_MAX, createDocumentsStore } from "./documentsStore";

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "aa" };
const text = (t: string): FileContent => ({
  kind: "text",
  text: t,
  editable: true,
  baseline: base,
});
const doc = (m: D.DocumentsModel, id: string) => m.docs.find((d) => d.id === id)!;
const row = (m: D.DocumentsModel) => D.fileTabs(m).map((d) => d.id);
const three = () => ["a", "b", "c"].reduce((acc, p) => D.openFile(acc, p), D.EMPTY_DOCUMENTS);

describe("the document tab model (T-INV-64)", () => {
  it("next / previous wrap round the row; Settings is never one, and from Settings the row's ends (DOC-09)", () => {
    let m = D.openView(three(), "settings");
    expect(D.neighbourOf(m, m.activeId, 1)?.id).toBe("a");
    expect(D.neighbourOf(m, m.activeId, -1)?.id).toBe("c");
    m = D.activate(m, "c");
    expect(D.neighbourOf(m, "c", 1)?.id).toBe("a");
    expect(D.neighbourOf(m, "a", -1)?.id).toBe("c");
    expect(D.neighbourOf(m, "b", 1)?.id).toBe("c");
    expect(D.neighbourOf(D.openFile(D.EMPTY_DOCUMENTS, "x"), "x", 1)).toBeNull();
    expect(D.neighbourOf(D.EMPTY_DOCUMENTS, null, 1)).toBeNull();
  });

  it("moves a tab within the row, clamped; Settings keeps its place among the docs (DOC-11)", () => {
    let m = D.openView(three(), "settings");
    m = D.openFile(m, "d");
    const settingsAt = m.docs.findIndex(D.isSettings);
    m = D.moveTab(m, "a", 2);
    expect(row(m)).toEqual(["b", "c", "a", "d"]);
    expect(m.docs.findIndex(D.isSettings)).toBe(settingsAt);
    m = D.moveTab(m, "d", -5);
    expect(row(m)).toEqual(["d", "b", "c", "a"]);
    m = D.moveTab(m, "b", 99);
    expect(row(m)).toEqual(["d", "c", "a", "b"]);
    expect(D.moveTab(m, "b", 3)).toBe(m);
    expect(D.moveTab(m, "nope", 0)).toBe(m);
    expect(D.moveTab(m, D.SETTINGS_ID, 0)).toBe(m);
  });

  it("an untitled document offers Edit only (DOC-13)", () => {
    const m = D.newUntitled(D.EMPTY_DOCUMENTS);
    expect(D.modesOfDoc(m.docs[0]!)).toEqual(["edit"]);
    expect(D.modesOfDoc({ kind: "file", title: "a.md" })).toEqual(["preview", "edit", "diff"]);
  });

  it("a line opened in a tab whose mode the file does not offer goes to its text mode (DOC-13: no Raw)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.md", { mode: "raw" });
    m = D.openFile(m, "a.md", { goto: { line: 3 } });
    expect(m.docs[0]!.mode).toBe("edit");
  });

  it("Ctrl+Shift+E switches between Edit and the file's view (DOC-09)", () => {
    const loaded = (m: D.DocumentsModel, id: string, c: FileContent) =>
      D.loaded(m, doc(m, id).loadToken, c);
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.md", { token: 1 });
    m = loaded(m, "a.md", text("# A"));
    expect(D.toggledMode(doc(m, "a.md"))).toBe("edit");
    m = D.setMode(m, "a.md", "edit");
    expect(D.toggledMode(doc(m, "a.md"))).toBe("preview");
    // From Diff to Edit; a code file opened in Edit (documents.defaultMode) goes to View.
    expect(D.toggledMode({ ...doc(m, "a.md"), mode: "diff" })).toBe("edit");
    m = D.openFile(m, "x.ts", { token: 2, textMode: "edit" });
    m = loaded(m, "x.ts", text("let x;"));
    expect(D.toggledMode(doc(m, "x.ts"))).toBe("view");
    m = D.openFile(m, "t.json", { token: 3 });
    expect(D.toggledMode(doc(m, "t.json"))).toBe("edit"); // still loading: Edit is offered
    // Not editable (too large); an image or a view: nothing to switch.
    m = loaded(m, "t.json", { kind: "text", text: "{}", editable: false, baseline: base });
    expect(D.toggledMode(doc(m, "t.json"))).toBeNull();
    m = D.openFile(m, "p.png", { token: 4 });
    expect(D.toggledMode(doc(m, "p.png"))).toBeNull();
    m = D.openView(m, "decision-history");
    expect(D.toggledMode(doc(m, D.viewTabId("decision-history")))).toBeNull();
    expect(D.toggledMode(D.newUntitled(D.EMPTY_DOCUMENTS).docs[0]!)).toBeNull();
    // An SVG with unsaved text cannot go back to Image.
    m = D.openFile(m, "i.svg", { token: 5, mode: "edit" });
    m = loaded(m, "i.svg", text("<svg/>"));
    expect(D.toggledMode(doc(m, "i.svg"))).toBe("image");
    m = D.edit(m, "i.svg", "<svg />");
    expect(D.toggledMode(doc(m, "i.svg"))).toBeNull();
  });

  it("same-named tabs get the shortest folder run that tells them apart (DOC-10)", () => {
    let m = [
      "src/fs/commands.rs",
      "src/search/commands.rs",
      "a/x/mod.rs",
      "b/x/mod.rs",
      "README.md",
      "docs/README.md",
      "lib.rs",
    ].reduce((acc, p) => D.openFile(acc, p), D.EMPTY_DOCUMENTS);
    m = D.openFile(m, "docs/README.md", { root: "aiWorkspace" });
    m = D.newUntitled(m);
    m = D.openView(m, D.gitDiffView("src/fs/commands.rs"));
    const tabs = D.fileTabs(m).map((d) => ({ id: d.id, title: d.title, folders: D.foldersOf(d) }));
    expect(Object.fromEntries(D.folderHints(tabs))).toEqual({
      "src/fs/commands.rs": "fs",
      "src/search/commands.rs": "search",
      "a/x/mod.rs": "a/x",
      "b/x/mod.rs": "b/x",
      "README.md": "",
      "docs/README.md": "docs",
      [D.fileDocId("docs/README.md", "aiWorkspace")]: "AI workspace/docs",
    });
    expect(D.foldersOf(doc(m, D.viewTabId(D.gitDiffView("src/fs/commands.rs"))))).toEqual([
      "src",
      "fs",
    ]);
    expect(D.foldersOf(doc(m, D.untitledId(1)))).toBeNull();
    // A folder run that ends another's still differs by its length.
    const nested = D.folderHints([
      { id: "1", title: "m", folders: ["x"] },
      { id: "2", title: "m", folders: ["a", "x"] },
    ]);
    expect(Object.fromEntries(nested)).toEqual({ "1": "x", "2": "a/x" });
  });
});

function setup(files: Record<string, string> = { "a.txt": "one", "b.txt": "two" }) {
  const disk: Record<string, string> = { ...files };
  const fsReadFile = vi.fn(async (_id: string, path: string): Promise<FileContent> => {
    const t = disk[path];
    if (t === undefined) throw new IpcError("NotFound", `${path} does not exist`);
    return text(t);
  });
  const store = createDocumentsStore("p1", { fsReadFile, fsWriteFile: vi.fn() }, vi.fn());
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { store, disk, flush, s: () => store.getState() };
}

describe("closed tabs and moves in the store (T-INV-64, DOC-11)", () => {
  it("reopens the last closed file with its mode, scroll line and tree; passes over tabs open again", async () => {
    const { s, flush } = setup({ "a.txt": "one", "b.txt": "two", "c.json": "{}" });
    s().open("a.txt", { mode: "edit" });
    s().open("b.txt");
    s().open("c.json");
    await flush();
    s().setScroll("a.txt", 12);
    s().setTree("c.json", { all: true, flip: ["x"], top: 3 });
    await s().requestClose(["a.txt"]);
    await s().requestClose(["c.json"]);
    await s().requestClose(["b.txt"]);
    expect(s().closedTabs.map((c) => (c.kind === "file" ? c.path : c.view))).toEqual([
      "a.txt",
      "c.json",
      "b.txt",
    ]);
    s().open("b.txt"); // opened again by hand: passed over
    expect(s().reopenClosed()).toBe(true);
    expect(s().docs.find((d) => d.id === "c.json")?.tree).toEqual({
      all: true,
      flip: ["x"],
      top: 3,
    });
    expect(s().activeId).toBe("c.json");
    expect(s().reopenClosed()).toBe(true);
    expect(s().docs.find((d) => d.id === "a.txt")).toMatchObject({ mode: "edit", scrollTop: 12 });
    expect(s().focusRequest).toBe("a.txt");
    expect(s().reopenClosed()).toBe(false);
    expect(s().closedTabs).toEqual([]);
  });

  it("remembers views, not Settings, untitled documents or files deleted on disk; at most CLOSED_MAX", async () => {
    const { s, disk, flush } = setup();
    s().openView("settings");
    s().openView(D.commitView("abcdef12"));
    s().newUntitled();
    s().open("a.txt");
    await flush();
    delete disk["a.txt"];
    s().checkDisk(["a.txt"]);
    await flush();
    expect(s().docs.find((d) => d.id === "a.txt")?.sync.kind).toBe("deleted");
    const closing = s().requestClose(s().docs.map((d) => d.id));
    // The deleted file holds the only copy: asked about, discarded.
    await s().answerClose("discard");
    expect(await closing).toBe(true);
    expect(s().docs).toEqual([]);
    expect(s().closedTabs).toEqual([{ kind: "view", view: "commit:abcdef12" }]);
    for (let i = 0; i < CLOSED_MAX + 5; i++) {
      s().open(`f${i}.txt`, { defer: true });
      await s().requestClose([`f${i}.txt`]);
    }
    expect(s().closedTabs).toHaveLength(CLOSED_MAX);
    expect(s().reopenClosed()).toBe(true);
    expect(s().activeId).toBe(`f${CLOSED_MAX + 4}.txt`);
    s().reopenClosed();
    s().reopenClosed();
    expect(s().closedTabs).toHaveLength(CLOSED_MAX - 3);
  });

  it("moves a tab", () => {
    const { s } = setup();
    s().open("a.txt");
    s().open("b.txt");
    s().move("b.txt", 0);
    expect(s().docs.map((d) => d.id)).toEqual(["b.txt", "a.txt"]);
  });
});
