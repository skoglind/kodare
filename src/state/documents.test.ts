// T-M3-07 — documents model (AC-M3-16..18, -43; REQ-DOC-17).
import { describe, expect, it } from "vitest";
import type { Baseline, FileContent } from "../ipc/types";
import * as D from "./documents";

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "aa" };
const text = (t: string): FileContent => ({
  kind: "text",
  text: t,
  editable: true,
  baseline: base,
});
const ids = (m: D.DocumentsModel) => m.docs.map((d) => d.id);
const doc = (m: D.DocumentsModel, id: string) => m.docs.find((d) => d.id === id)!;

describe("Settings as the right panel's own tab (D-095)", () => {
  it("is never a neighbour, never in Close others / all; Documents returns to the document shown before", () => {
    let m = ["a", "b"].reduce((acc, p) => D.openFile(acc, p), D.EMPTY_DOCUMENTS);
    m = D.openView(m, "settings");
    m = D.openFile(m, "c");
    expect(D.fileTabs(m).map((d) => d.id)).toEqual(["a", "b", "c"]);
    expect(D.othersOf(m, "a").map((d) => d.id)).toEqual(["b", "c"]);
    expect(D.tabsOf(m, "b", "all").map((d) => d.id)).toEqual(["a", "b", "c"]);
    expect(D.tabsOf(m, "b", "right").map((d) => d.id)).toEqual(["b", "c"]);
    // Closing the active "b": its neighbour in the documents' row is "c", not Settings.
    m = D.close(D.activate(m, "b"), "b");
    expect(m.activeId).toBe("c");
    m = D.close(m, "c");
    expect(m.activeId).toBe("a");
    // Documents from Settings: the one shown before, else the right-most, else none.
    m = D.openFile(D.openView(m, "settings"), "d");
    m = D.activate(m, D.SETTINGS_ID);
    expect(D.showDocuments(m, "a").activeId).toBe("a");
    expect(D.showDocuments(m, "gone").activeId).toBe("d");
    expect(D.showDocuments(D.activate(m, "a"), "d").activeId).toBe("a");
    const only = D.openView(D.EMPTY_DOCUMENTS, "settings");
    expect(D.showDocuments(only, null)).toMatchObject({ activeId: null, docs: only.docs });
  });
});

describe("documents model", () => {
  it("opens tabs that stay, activates an open one again, picks the mode by type (AC-M3-16)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "src/a.rs");
    m = D.openFile(m, "README.md");
    expect(ids(m)).toEqual(["src/a.rs", "README.md"]);
    expect(m.activeId).toBe("README.md");
    expect(doc(m, "README.md").mode).toBe("preview");
    expect(doc(m, "src/a.rs").mode).toBe("view");
    expect(doc(m, "src/a.rs").title).toBe("a.rs");
    m = D.openFile(m, "src/a.rs");
    expect(ids(m)).toEqual(["src/a.rs", "README.md"]);
    expect(m.activeId).toBe("src/a.rs");
  });

  it("opens at a line, also when the tab exists (REQ-DOC-17)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt");
    m = D.openFile(m, "b.txt");
    m = D.openFile(m, "a.txt", { goto: { line: 3, range: [2, 5] }, mode: "edit" });
    expect(m.activeId).toBe("a.txt");
    expect(doc(m, "a.txt")).toMatchObject({ goto: { line: 3, range: [2, 5] }, mode: "edit" });
    expect(D.gotoDone(m, "a.txt").docs[0]!.goto).toBeNull();
  });

  it("opens at a heading (`other.md#usage`), also when the tab exists, keeping its mode (T-INV-66)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.md", { anchor: "usage" });
    expect(doc(m, "a.md")).toMatchObject({ anchor: "usage", mode: "preview" });
    m = D.anchorDone(m, "a.md");
    expect(doc(m, "a.md").anchor).toBeNull();
    m = D.openFile(m, "b.md");
    m = D.openFile(m, "a.md", { anchor: "install" });
    expect(m.activeId).toBe("a.md");
    expect(doc(m, "a.md")).toMatchObject({ anchor: "install", mode: "preview" });
    expect(D.anchorDone(D.anchorDone(m, "a.md"), "a.md").docs[0]!.anchor).toBeNull();
  });

  it("closing the active tab activates the right neighbour, else the left (AC-M3-17)", () => {
    let m = ["a", "b", "c"].reduce((acc, p) => D.openFile(acc, p), D.EMPTY_DOCUMENTS);
    m = D.activate(m, "b");
    m = D.close(m, "b");
    expect([ids(m), m.activeId]).toEqual([["a", "c"], "c"]);
    m = D.close(m, "c");
    expect([ids(m), m.activeId]).toEqual([["a"], "a"]);
    m = D.close(D.openFile(m, "x"), "a"); // an inactive tab: the active one stays
    expect(m.activeId).toBe("x");
    expect(D.close(m, "x")).toEqual(D.EMPTY_DOCUMENTS);
    const three = ["a", "b", "c"].reduce((acc, p) => D.openFile(acc, p), D.EMPTY_DOCUMENTS);
    expect(D.othersOf(three, "b").map((d) => d.id)).toEqual(["a", "c"]);
  });

  it("keeps mode, scroll and edits per tab; dirty until saved or edited back (AC-M3-16, -18)", () => {
    let m = D.loaded(D.openFile(D.EMPTY_DOCUMENTS, "a.txt", { token: 7 }), 7, text("one"));
    m = D.setMode(m, "a.txt", "edit");
    m = D.setScroll(m, "a.txt", 120);
    m = D.edit(m, "a.txt", "one!");
    m = D.openFile(m, "b.txt");
    const a = doc(m, "a.txt");
    expect([a.mode, a.scrollTop, D.currentText(a), D.isDirty(a)]).toEqual([
      "edit",
      120,
      "one!",
      true,
    ]);
    expect(D.isDirty(doc(D.edit(m, "a.txt", "one"), "a.txt"))).toBe(false);
    const after = D.saved(m, "a.txt", "one!", { ...base, size: 4 });
    expect(D.isDirty(doc(after, "a.txt"))).toBe(false);
    expect(doc(after, "a.txt").baseline?.size).toBe(4);
    expect(D.currentText(doc(after, "a.txt"))).toBe("one!");
  });

  it("numbers untitled documents with the lowest free number (AC-M3-43)", () => {
    let m = D.newUntitled(D.EMPTY_DOCUMENTS);
    m = D.newUntitled(m);
    expect(m.docs.map((d) => d.title)).toEqual(["Untitled-1", "Untitled-2"]);
    expect(doc(m, D.untitledId(2))).toMatchObject({ kind: "untitled", path: null, mode: "edit" });
    expect(D.isDirty(doc(m, D.untitledId(1)))).toBe(false);
    m = D.edit(m, D.untitledId(1), "hello");
    expect(D.isDirty(doc(m, D.untitledId(1)))).toBe(true);
    m = D.close(m, D.untitledId(2));
    m = D.newUntitled(m);
    expect(m.docs.map((d) => d.title)).toEqual(["Untitled-1", "Untitled-2"]);
  });

  it("binds a saved untitled document to its file, keeping place and mode (AC-M3-43)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "x.txt");
    m = D.newUntitled(m);
    m = D.openFile(m, "y.txt");
    m = D.activate(m, D.untitledId(1));
    m = D.edit(m, D.untitledId(1), "# Notes");
    m = D.bind(m, D.untitledId(1), "docs/notes.md", "# Notes", base);
    expect(ids(m)).toEqual(["x.txt", "docs/notes.md", "y.txt"]);
    expect(m.activeId).toBe("docs/notes.md");
    const bound = doc(m, "docs/notes.md");
    expect(bound).toMatchObject({
      kind: "file",
      path: "docs/notes.md",
      title: "notes.md",
      mode: "edit",
    });
    expect(D.isDirty(bound)).toBe(false);
  });

  it("tabs follow a rename or move of the file or a folder above it (AC-M3-34)", () => {
    let m = ["src/a.ts", "src/lib/b.ts", "srcx/c.ts", "d.md"].reduce(
      (acc, p) => D.openFile(acc, p),
      D.EMPTY_DOCUMENTS,
    );
    m = D.activate(m, "src/lib/b.ts");
    m = D.pathMoved(m, "src", "code");
    expect(ids(m)).toEqual(["code/a.ts", "code/lib/b.ts", "srcx/c.ts", "d.md"]);
    expect(m.activeId).toBe("code/lib/b.ts");
    m = D.pathMoved(m, "code/a.ts", "code/a.tsx");
    expect(doc(m, "code/a.tsx").title).toBe("a.tsx");
    expect(D.pathMoved(m, "nothing", "else")).toBe(m);
  });
});

describe("documents model, review fixes (T-M3-07)", () => {
  it("a read fills only the tab still waiting for it, also after a rename (F-T-M3-07-04, -12)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt", { token: 1 });
    m = D.pathMoved(m, "a.txt", "b.txt");
    m = D.loaded(m, 1, text("one"));
    expect(doc(m, "b.txt").load).toMatchObject({ status: "loaded" });
    // Closed and reopened: the first read's late result is ignored.
    let n = D.openFile(D.EMPTY_DOCUMENTS, "a.txt", { token: 1 });
    n = D.openFile(D.close(n, "a.txt"), "a.txt", { token: 2 });
    n = D.loaded(n, 1, text("stale"));
    expect(doc(n, "a.txt").load.status).toBe("loading");
    n = D.edit(D.loaded(n, 2, text("fresh")), "a.txt", "fresh!");
    expect(D.loaded(n, 2, text("again"))).toBe(n); // no second fill under an edit
    expect(
      D.loadFailed(D.openFile(D.EMPTY_DOCUMENTS, "x", { token: 3 }), 3, "gone").docs[0]!.load,
    ).toEqual({
      status: "error",
      message: "gone",
    });
  });

  it("untitled ids cannot collide with a file named untitled:1 (F-T-M3-07-13)", () => {
    let m = D.newUntitled(D.EMPTY_DOCUMENTS);
    m = D.openFile(m, "untitled:1");
    expect(m.docs.map((d) => d.id)).toEqual([D.untitledId(1), "untitled:1"]);
    expect(m.docs.map(D.domId)).toEqual(["/untitled/1", "untitled:1"]);
  });

  it("DOM ids of AI-workspace files and views cannot collide with a project file (T-M5-07)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "aiws:foo");
    m = D.openFile(m, "foo", { root: "aiWorkspace" });
    m = D.openView(m, "settings");
    m = D.openFile(m, "view-settings");
    expect(m.docs.map(D.domId)).toEqual([
      "aiws:foo",
      "/aiws/foo",
      "/view/settings",
      "view-settings",
    ]);
    expect(new Set(m.docs.map(D.domId)).size).toBe(4);
  });

  it("titles of non-UTF-8 names are decoded like the Explorer shows them (F-T-M3-07-14)", () => {
    expect(D.titleOf("dir/\u0000636166e9")).toBe("caf\ufffd");
    expect(D.titleOf("a/b.md")).toBe("b.md");
  });

  it("finds a dirty tab that a save-as would replace (F-T-M3-07-05)", () => {
    let m = D.loaded(D.openFile(D.EMPTY_DOCUMENTS, "a.txt", { token: 1 }), 1, text("a"));
    m = D.newUntitled(m);
    expect(D.dirtyTabAt(m, "a.txt", D.untitledId(1))).toBeUndefined();
    m = D.edit(m, "a.txt", "a!");
    expect(D.dirtyTabAt(m, "a.txt", D.untitledId(1))?.id).toBe("a.txt");
    expect(D.movedPath("src/a", "src", "code")).toBe("code/a");
    expect(D.movedPath("srcx", "src", "code")).toBe("srcx");
  });
});

describe("preview tabs (T-M4-10, REQ-DOC-18, AC-M4-16)", () => {
  const titles = (m: D.DocumentsModel) => m.docs.map((d) => `${d.title}${d.preview ? "*" : ""}`);

  it("a preview replaces the preview tab in its place; normal tabs stay", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "keep.rs");
    m = D.openFile(m, "a.rs", { preview: true });
    m = D.openFile(m, "z.rs");
    expect(titles(m)).toEqual(["keep.rs", "a.rs*", "z.rs"]);
    m = D.openFile(m, "b.rs", { preview: true });
    expect(titles(m)).toEqual(["keep.rs", "b.rs*", "z.rs"]);
    expect(m.activeId).toBe("b.rs");
    // A file already open in a normal tab is only activated.
    m = D.openFile(m, "keep.rs", { preview: true });
    expect(titles(m)).toEqual(["keep.rs", "b.rs*", "z.rs"]);
    expect(m.activeId).toBe("keep.rs");
  });

  it("opening to keep, a pin or an edit makes it a normal tab; the next preview opens a new tab", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.rs", { preview: true });
    m = D.openFile(m, "a.rs", { preview: false });
    expect(titles(m)).toEqual(["a.rs"]);
    m = D.openFile(m, "b.rs", { preview: true });
    m = D.pin(m, "b.rs");
    m = D.openFile(m, "c.rs", { preview: true, token: 7 });
    m = D.loaded(m, 7, text("x"));
    m = D.edit(m, "c.rs", "xy");
    m = D.openFile(m, "d.rs", { preview: true });
    expect(titles(m)).toEqual(["a.rs", "b.rs", "c.rs", "d.rs*"]);
    // A preview opened again as a preview, a mode switch or a scroll does not keep it.
    m = D.openFile(m, "d.rs", { preview: true });
    m = D.setMode(m, "d.rs", "edit");
    m = D.setScroll(m, "d.rs", 40);
    expect(m.docs[3]!.preview).toBe(true);
    // Editing back to the original does not turn it into a preview again.
    m = D.edit(m, "c.rs", "x");
    expect(m.docs[2]!.preview).toBe(false);
  });

  it("an untitled document and an open without `preview` are normal tabs", () => {
    let m = D.newUntitled(D.EMPTY_DOCUMENTS);
    m = D.openFile(m, "a.rs");
    expect(m.docs.map((d) => d.preview)).toEqual([false, false]);
  });
});

describe("image modes (D-060)", () => {
  it("SVG offers Image and Edit, other images only Image; a line in an SVG opens Edit", () => {
    expect(D.modesOfName("a.svg")).toEqual(["image", "edit", "diff"]);
    expect(D.modesOfName("a.png")).toEqual(["image"]);
    expect(D.defaultMode("b/a.JPG")).toBe("image");
    expect(D.textModeFor("a.svg")).toBe("edit");
    // The tree formats: Tree / Edit, no View (D-064); a "go to line" opens Edit.
    expect(D.modesOfName("a.json")).toEqual(["tree", "edit", "diff"]);
    expect(D.modesOfName("a.css")).toEqual(["tree", "edit", "diff"]);
    expect(D.textModeFor("/p/a.yaml")).toBe("edit");
    const m = D.openFile(D.EMPTY_DOCUMENTS, "a.svg", { goto: { line: 2 } });
    expect(m.docs[0]!.mode).toBe("edit");
  });
});

describe("documents.defaultMode (T-INV-73, DOC-06)", () => {
  it("opens plain text and code in Edit when set; files with a view of their own keep it", () => {
    expect(D.defaultMode("src/a.rs")).toBe("view");
    expect(D.defaultMode("src/a.rs", "view")).toBe("view");
    expect(D.defaultMode("src/a.rs", "edit")).toBe("edit");
    expect(D.defaultMode("notes.txt", "edit")).toBe("edit");
    for (const [name, mode] of [
      ["README.md", "preview"],
      ["index.html", "rendered"],
      ["data.csv", "table"],
      ["a.json", "tree"],
      ["logo.svg", "image"],
      ["a.png", "image"],
    ] as const)
      expect(D.defaultMode(name, "edit")).toBe(mode);
    const m = D.openFile(D.EMPTY_DOCUMENTS, "src/a.rs", { textMode: "edit" });
    expect(m.docs[0]!.mode).toBe("edit");
    // An explicit mode and a line still decide.
    expect(
      D.openFile(D.EMPTY_DOCUMENTS, "a.rs", { textMode: "edit", mode: "diff" }).docs[0]!.mode,
    ).toBe("diff");
    expect(
      D.openFile(D.EMPTY_DOCUMENTS, "a.rs", { textMode: "edit", goto: { line: 3 } }).docs[0]!.mode,
    ).toBe("view");
  });
});

describe("GitHub pull-request views (T-CHG-13)", () => {
  it("round-trip through the view id; only checked repository names and numbers are views", () => {
    const view = D.githubPrView("octo/hello", 7);
    expect(view).toBe("github:octo/hello#7");
    expect(D.githubPrOf(view)).toEqual({ repo: "octo/hello", number: 7 });
    expect(D.viewTitle(view)).toBe("hello#7");
    expect(D.isViewId(view)).toBe(true);
    for (const bad of [
      "github:octo#7",
      "github:../x#1",
      "github:a/b#x",
      "github:a/b/c#1",
      "github:a b/c#1",
    ])
      expect(D.isViewId(bad), bad).toBe(false);
  });
});

describe("Git diff views (T-INV-33, WA-04)", () => {
  it("round-trip through the view id; only relative paths without dot components are views", () => {
    const view = D.gitDiffView("src/gone.ts");
    expect(view).toBe("gitdiff:src/gone.ts");
    expect(D.gitDiffPathOf(view)).toBe("src/gone.ts");
    expect(D.viewTitle(view)).toBe("gone.ts (diff)");
    expect(D.isViewId(view)).toBe(true);
    for (const bad of [
      "gitdiff:",
      "gitdiff:/etc/passwd",
      "gitdiff:../x",
      "gitdiff:a//b",
      "gitdiff:a/./b",
    ])
      expect(D.isViewId(bad), bad).toBe(false);
    const m = D.openView(D.EMPTY_DOCUMENTS, view);
    expect(m.docs[0]!.title).toBe("gone.ts (diff)");
  });
});

describe("commit and history views (T-INV-36)", () => {
  it("a commit view names a hash of 4 to 64 hex digits; its title is the short hash", () => {
    const view = D.commitView("abcdef1234567890");
    expect(view).toBe("commit:abcdef1234567890");
    expect(D.commitOf(view)).toBe("abcdef1234567890");
    expect(D.viewTitle(view)).toBe("abcdef12");
    expect(D.isViewId(view)).toBe(true);
    for (const bad of [
      "commit:",
      "commit:abc",
      "commit:HEAD",
      "commit:--all",
      `commit:${"a".repeat(65)}`,
    ])
      expect(D.isViewId(bad), bad).toBe(false);
  });

  it("a history view names a project path or the project folder", () => {
    expect(D.gitHistoryView("src/a.ts")).toBe("githistory:src/a.ts");
    expect(D.gitHistoryPathOf("githistory:src/a.ts")).toBe("src/a.ts");
    expect(D.viewTitle(D.gitHistoryView("src/a.ts"))).toBe("a.ts (history)");
    expect(D.gitHistoryPathOf("githistory:")).toBe("");
    expect(D.viewTitle(D.gitHistoryView(""))).toBe("History");
    expect(D.isViewId("githistory:")).toBe(true);
    for (const bad of ["githistory:/etc", "githistory:../x", "githistory:a//b", "githistory:./a"])
      expect(D.isViewId(bad), bad).toBe(false);
  });
});
