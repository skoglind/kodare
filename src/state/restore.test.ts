import { describe, expect, it } from "vitest";
import * as D from "./documents";
import { plausiblePath, restorableRecents, restorableTabs, savedDocuments } from "./restore";

describe("documents in project.json (AC-M3-27)", () => {
  it("saves file tabs with mode and scroll, never untitled documents; the active one among them", () => {
    let m = D.EMPTY_DOCUMENTS;
    m = D.openFile(m, "README.md");
    m = D.newUntitled(m);
    m = D.openFile(m, "src/a.rs", { mode: "edit" });
    m = D.setScroll(m, "src/a.rs", 120);
    expect(savedDocuments(m)).toEqual({
      tabs: [
        { path: "README.md", mode: "preview", scrollTop: 0 },
        { path: "src/a.rs", mode: "edit", scrollTop: 120 },
      ],
      active: 1,
    });
    m = D.activate(m, m.docs[1]!.id); // the untitled document
    expect(savedDocuments(m).active).toBeNull();
  });

  it("saves the preview tab's flag only when set (AC-M4-16)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.rs");
    m = D.openFile(m, "b.rs", { preview: true });
    expect(savedDocuments(m).tabs).toEqual([
      { path: "a.rs", mode: "view", scrollTop: 0 },
      { path: "b.rs", mode: "view", scrollTop: 0, preview: true },
    ]);
  });

  it("saves and restores a tab's tree state, dropping a malformed one (AC-M4-17)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "package.json");
    expect(m.docs[0]!.mode).toBe("tree");
    m = D.setTree(m, "package.json", { all: false, flip: ["scripts"], top: 3 });
    const saved = savedDocuments(m);
    expect(saved.tabs).toEqual([
      {
        path: "package.json",
        mode: "tree",
        scrollTop: 0,
        tree: { all: false, flip: ["scripts"], top: 3 },
      },
    ]);
    expect(restorableTabs(saved).tabs[0]!.tree).toEqual({ all: false, flip: ["scripts"], top: 3 });
    const bad = { ...saved, tabs: [{ ...saved.tabs[0]!, tree: { all: 1, flip: "x" } as never }] };
    expect(restorableTabs(bad).tabs[0]!.tree).toBeNull();
  });

  it("restores only plausible relative paths (REQ-SEC-04)", () => {
    for (const ok of ["a.md", "src/a.rs", ".env", "a b/c", "\u00006869/x"]) {
      expect(plausiblePath(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      "/etc/passwd",
      "../x",
      "a/../../x",
      "a//b",
      "./a",
      "a/",
      "a\nb",
      "\u0000zz",
      7,
      null,
    ]) {
      expect(plausiblePath(bad), String(bad)).toBe(false);
    }
  });

  it("drops implausible and repeated tabs; the active tab is kept by path", () => {
    const r = restorableTabs({
      tabs: [
        { path: "../secret", mode: "view", scrollTop: 0 },
        { path: "a.md", mode: "edit", scrollTop: 30 },
        { path: "a.md", mode: "view", scrollTop: 0 },
        { path: "b.rs", mode: "view", scrollTop: -5, preview: true },
      ],
      active: 3,
    });
    expect(r).toEqual({
      tabs: [
        { path: "a.md", view: null, mode: "edit", scrollTop: 30, preview: false, tree: null },
        { path: "b.rs", view: null, mode: "view", scrollTop: 0, preview: true, tree: null },
      ],
      active: "b.rs",
    });
    expect(
      restorableTabs({ tabs: [{ path: "/abs", mode: "", scrollTop: 0 }], active: 0 }).active,
    ).toBeNull();
  });

  it("the Settings view tab is saved and restored by its view id; unknown views are dropped (T-M9-06)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.md");
    m = D.openView(m, "settings");
    m = D.openView(m, "settings"); // once
    const saved = savedDocuments(m);
    expect(saved).toEqual({
      tabs: [
        expect.objectContaining({ path: "a.md" }),
        { path: "", view: "settings", mode: "view", scrollTop: 0 },
      ],
      active: 1,
    });
    const r = restorableTabs({
      ...saved,
      tabs: [...saved.tabs, { path: "", view: "nope", mode: "view", scrollTop: 0 }],
    });
    expect(r.tabs.map((t) => [t.path, t.view])).toEqual([
      ["a.md", null],
      [D.viewTabId("settings"), "settings"],
    ]);
    expect(r.active).toBe(D.viewTabId("settings"));
  });

  it("an agent output tab of an older version is not restored (removed by T-CHG-19; F-M10-S-05)", () => {
    const r = restorableTabs({
      tabs: [{ path: "", view: "agent-log:d8da2696", mode: "view", scrollTop: 0 }],
      active: 0,
    });
    expect(r.tabs).toEqual([]);
  });

  it("a Jira issue tab is saved and restored (T-M11-04); a bad key is dropped", () => {
    let m = D.openView(D.EMPTY_DOCUMENTS, "jira:ABC-7");
    const saved = savedDocuments(m);
    expect(saved.tabs).toEqual([{ path: "", view: "jira:ABC-7", mode: "view", scrollTop: 0 }]);
    const r = restorableTabs({
      tabs: [...saved.tabs, { path: "", view: "jira:abc-1/../x", mode: "view", scrollTop: 0 }],
      active: 0,
    });
    expect(r.tabs.map((t) => t.view)).toEqual(["jira:ABC-7"]);
    m = D.openView(m, "jira:ABC-7");
    expect(m.docs).toHaveLength(1);
    expect(m.docs[0]!.title).toBe("ABC-7");
  });

  it("a pull-request tab is saved and restored (D-098; T-INV-64, DOC-12); a bad repository is dropped", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt");
    m = D.openView(m, D.githubPrView("octo/kodare", 12));
    const saved = savedDocuments(m);
    expect(saved).toEqual({
      tabs: [
        { path: "a.txt", mode: "view", scrollTop: 0 },
        { path: "", view: "github:octo/kodare#12", mode: "view", scrollTop: 0 },
      ],
      active: 1,
    });
    const r = restorableTabs({
      tabs: [
        ...saved.tabs,
        { path: "", view: "github:../x#1", mode: "view", scrollTop: 0 },
        { path: "", view: "github:octo/kodare#x", mode: "view", scrollTop: 0 },
      ],
      active: 1,
    });
    expect(r.tabs.map((t) => t.view)).toEqual([null, "github:octo/kodare#12"]);
    expect(r.active).toBe(D.viewTabId("github:octo/kodare#12"));
  });

  it("a decision tab is saved with the file tabs and restored in its place, active (T-M7-01, AC-M7-08)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt");
    m = D.openView(m, D.decisionViewOf("DEC-000012"));
    m = D.openFile(m, "b.txt");
    m = D.activate(m, D.viewTabId("decision:DEC-000012"));
    const saved = savedDocuments(m);
    expect(saved.tabs.map((t) => t.view ?? t.path)).toEqual([
      "a.txt",
      "decision:DEC-000012",
      "b.txt",
    ]);
    expect(saved.active).toBe(1);
    // The saved layout as project.json holds it (JSON round trip); a malformed id is dropped.
    const r = restorableTabs(
      JSON.parse(
        JSON.stringify({
          ...saved,
          tabs: [
            ...saved.tabs,
            { path: "", view: "decision:DEC-12/../x", mode: "view", scrollTop: 0 },
            { path: "", view: "decision:DEC-000000", mode: "view", scrollTop: 0 },
          ],
        }),
      ),
    );
    expect(r.tabs.map((t) => t.view ?? t.path)).toEqual(["a.txt", "decision:DEC-000012", "b.txt"]);
    expect(r.active).toBe(D.viewTabId("decision:DEC-000012"));
    let back = D.EMPTY_DOCUMENTS;
    for (const t of r.tabs) back = t.view ? D.openView(back, t.view) : D.openFile(back, t.path);
    const tab = back.docs.find((d) => d.kind === "view")!;
    expect(D.decisionOf(D.viewOf(tab)!)).toBe("DEC-000012");
    expect(tab.title).toBe("DEC-000012");
    expect(D.domId(tab)).toBe("/view/decision:DEC-000012");
  });

  it("a task tab is saved and restored like a decision's; a malformed id is dropped (T-TASK-e)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt");
    m = D.openView(m, D.taskViewOf("TASK-000003"));
    const saved = savedDocuments(m);
    expect(saved.tabs.map((t) => t.view ?? t.path)).toEqual(["a.txt", "task:TASK-000003"]);
    expect(saved.active).toBe(1);
    const r = restorableTabs(
      JSON.parse(
        JSON.stringify({
          ...saved,
          tabs: [
            ...saved.tabs,
            { path: "", view: "task:TASK-3/../x", mode: "view", scrollTop: 0 },
            { path: "", view: "task:TASK-000000", mode: "view", scrollTop: 0 },
          ],
        }),
      ),
    );
    expect(r.tabs.map((t) => t.view ?? t.path)).toEqual(["a.txt", "task:TASK-000003"]);
    expect(r.active).toBe(D.viewTabId("task:TASK-000003"));
    const back = D.openView(D.EMPTY_DOCUMENTS, r.tabs[1]!.view!);
    expect(D.taskOf(D.viewOf(back.docs[0]!)!)).toBe("TASK-000003");
    expect(back.docs[0]!.title).toBe("TASK-000003");
    expect(D.isViewId("task:TASK-000003")).toBe(true);
    expect(D.isViewId("task:nope")).toBe(false);
    expect(D.taskOf("decision:DEC-000001")).toBeNull();
  });

  it("recents: plausible, unique, at most 50", () => {
    const many = Array.from({ length: 70 }, (_, i) => `f${i}`);
    expect(restorableRecents(["a", "/x", "a", "b", 3])).toEqual(["a", "b"]);
    expect(restorableRecents(many)).toHaveLength(50);
    expect(restorableRecents("nope")).toEqual([]);
  });
});

describe("documents of the AI workspace in project.json (T-M5-02)", () => {
  it("saves an AI-workspace tab with its root and restores it as its own tab", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "notes.md");
    m = D.openFile(m, "notes.md", { root: "aiWorkspace", mode: "edit" });
    const saved = savedDocuments(m);
    expect(saved).toEqual({
      tabs: [
        { path: "notes.md", mode: "preview", scrollTop: 0 },
        { path: "notes.md", mode: "edit", scrollTop: 0, root: "aiWorkspace" },
      ],
      active: 1,
    });
    const r = restorableTabs(saved);
    expect(r.tabs.map((t) => [t.path, t.root, t.mode])).toEqual([
      ["notes.md", undefined, "preview"],
      ["notes.md", "aiWorkspace", "edit"],
    ]);
    expect(r.active).toBe(D.fileDocId("notes.md", "aiWorkspace"));
  });

  it("restores the user's prompt copy as a tab of Kodare's prompts folder (TASK-000076)", () => {
    const m = D.openFile(D.EMPTY_DOCUMENTS, "workspace-init.md", { root: "prompts", mode: "edit" });
    const r = restorableTabs(savedDocuments(m));
    expect(r.tabs.map((t) => [t.path, t.root])).toEqual([["workspace-init.md", "prompts"]]);
  });

  it("drops a tab with a root it does not know; a tab without a root is the project's", () => {
    const r = restorableTabs({
      tabs: [
        { path: "a.md", mode: "edit", scrollTop: 0, root: "elsewhere" },
        { path: "a.md", mode: "edit", scrollTop: 0, root: "project" },
        { path: "b.md", mode: "edit", scrollTop: 0 },
      ],
      active: 0,
    });
    expect(r.tabs.map((t) => [t.path, t.root])).toEqual([
      ["a.md", undefined],
      ["b.md", undefined],
    ]);
    expect(r.active).toBeNull();
  });
});
