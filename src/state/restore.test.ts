import { describe, expect, it } from "vitest";
import * as D from "./documents";
import { plausiblePath } from "./paths";
import { restorableTabs, savedDocuments } from "./restore";

describe("documents in project.json", () => {
  it("restores only plausible relative paths", () => {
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

  it("a view tab is saved once by its id and restored active; an id that is no view is dropped", () => {
    const view = D.taskViewOf("TASK-000003");
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt");
    m = D.openView(m, view);
    m = D.openView(m, view); // once
    const saved = savedDocuments(m);
    expect(saved).toEqual({
      tabs: [
        { path: "a.txt", mode: "view", scrollTop: 0 },
        { path: "", view, mode: "view", scrollTop: 0 },
      ],
      active: 1,
    });
    const bad = { path: "", view: "task:TASK-3/../x", mode: "view", scrollTop: 0 };
    const r = restorableTabs({ ...saved, tabs: [bad, ...saved.tabs], active: 2 });
    expect(r.tabs.map((t) => t.view ?? t.path)).toEqual(["a.txt", view]);
    expect(r.active).toBe(D.viewTabId(view));
  });
});
