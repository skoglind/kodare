// T-M1-05 — pure project transitions (AC-M1-09 U, AC-M1-10, AC-M1-11, AC-M1-12 U).
import { describe, expect, it } from "vitest";
import { opened } from "../test/fixtures";
import * as P from "./projects";

const three = (): P.ProjectsModel =>
  [opened("a", "/x/a"), opened("b", "/x/b"), opened("c", "/x/c")].reduce(
    P.addOpened,
    P.EMPTY_PROJECTS,
  );

describe("opening (AC-M1-09)", () => {
  it("appends in open order and activates the new project", () => {
    const m = three();
    expect(m.projects.map((p) => p.name)).toEqual(["a", "b", "c"]);
    expect(m.activeId).toBe("c");
  });

  it("an already-open root activates the existing tab without a duplicate", () => {
    const m = P.addOpened(three(), opened("a", "/x/a", { alreadyOpen: true, state: null }));
    expect(m.projects).toHaveLength(3);
    expect(m.activeId).toBe("a");
  });
});

describe("switching (AC-M1-11)", () => {
  it("previous/next wrap around", () => {
    const m = three(); // active c
    expect(P.switchRelative(m, 1).activeId).toBe("a");
    expect(P.switchRelative(m, -1).activeId).toBe("b");
    expect(P.switchRelative(P.activate(m, "a"), -1).activeId).toBe("c");
  });

  it("does nothing without projects", () => {
    expect(P.switchRelative(P.EMPTY_PROJECTS, 1)).toEqual(P.EMPTY_PROJECTS);
  });

  it("activating an unknown id is ignored", () => {
    expect(P.activate(three(), "zz").activeId).toBe("c");
  });
});

describe("closing (AC-M1-12)", () => {
  it("closing the active tab activates its right neighbour", () => {
    const m = P.remove(P.activate(three(), "b"), "b");
    expect(m.projects.map((p) => p.id)).toEqual(["a", "c"]);
    expect(m.activeId).toBe("c");
  });

  it("closing the active last tab activates its left neighbour", () => {
    expect(P.remove(three(), "c").activeId).toBe("b");
  });

  it("closing an inactive tab keeps the active one", () => {
    expect(P.remove(three(), "a").activeId).toBe("c");
  });

  it("closing the last project leaves the empty state", () => {
    const one = P.addOpened(P.EMPTY_PROJECTS, opened("a", "/x/a"));
    expect(P.remove(one, "a")).toEqual(P.EMPTY_PROJECTS);
  });
});

describe("per-project state (AC-M1-10)", () => {
  it("each project keeps its own layout", () => {
    let m = three();
    m = P.updateLayout(m, "a", (l) => ({ ...l, explorerWidth: 300, documentsVisible: false }));
    m = P.updateLayout(m, "b", (l) => ({ ...l, documentsWidth: 600 }));
    const layout = (id: string) => m.projects.find((p) => p.id === id)!.state.layout;
    expect(layout("a")).toMatchObject({
      explorerWidth: 300,
      documentsWidth: 520,
      documentsVisible: false,
    });
    expect(layout("b")).toMatchObject({
      explorerWidth: 260,
      documentsWidth: 600,
      documentsVisible: true,
    });
    expect(layout("c")).toMatchObject({ explorerWidth: 260, documentsWidth: 520 });
    // Switching tabs does not touch any project's state.
    expect(P.switchRelative(m, 1).projects).toBe(m.projects);
  });

  it("activeProject returns the active tab or null", () => {
    expect(P.activeProject(three())?.id).toBe("c");
    expect(P.activeProject(P.EMPTY_PROJECTS)).toBeNull();
  });
});

describe("setTerminalCwd (T-M2-07)", () => {
  it("records one terminal's directory and keeps the model when it is unchanged", () => {
    const m = P.addOpened(P.EMPTY_PROJECTS, opened("p1", "/a"));
    const next = P.setTerminalCwd(m, "p1", "personal", "src");
    expect(next.projects[0]!.state.terminals).toEqual({
      claude: { cwd: null },
      personal: { cwd: "src" },
    });
    expect(P.setTerminalCwd(next, "p1", "personal", "src")).toBe(next);
    expect(P.setTerminalCwd(next, "nope", "claude", "x")).toBe(next);
  });
});

describe("updateExplorer (REQ-PER-02)", () => {
  it("changes one project's explorer state and keeps the model when nothing changed", () => {
    const m = P.addOpened(P.EMPTY_PROJECTS, opened("p1", "/a"));
    const next = P.updateExplorer(m, "p1", (e) => ({ ...e, expanded: ["src"] }));
    expect(next.projects[0]!.state.explorer.expanded).toEqual(["src"]);
    expect(P.updateExplorer(next, "p1", (e) => e)).toBe(next);
    expect(P.updateExplorer(next, "nope", (e) => ({ ...e, showExcluded: true }))).toBe(next);
  });
});

describe("left panel tab and collapsed widgets (T-M9-02, AC-M9-04, REQ-WS-02)", () => {
  const one = () => P.addOpened(P.EMPTY_PROJECTS, opened("p1", "/x/p"));
  it("selects the tab; an unknown saved tab is Files; unchanged keeps the model", () => {
    const m = one();
    expect(P.leftTabOf(m.projects[0]!.state)).toBe("files");
    const next = P.setLeftTab(m, "p1", "workspace");
    expect(P.leftTabOf(next.projects[0]!.state)).toBe("workspace");
    expect(P.setLeftTab(next, "p1", "workspace")).toBe(next);
    const odd = { ...m.projects[0]!.state, workspace: { tab: "bogus", collapsed: [] } };
    expect(P.leftTabOf(odd)).toBe("files");
  });

  it("collapses and expands a widget once", () => {
    const m = P.setWidgetCollapsed(one(), "p1", "git", true);
    expect(m.projects[0]!.state.workspace.collapsed).toEqual(["git"]);
    expect(P.setWidgetCollapsed(m, "p1", "git", true)).toBe(m);
    const back = P.setWidgetCollapsed(m, "p1", "git", false);
    expect(back.projects[0]!.state.workspace.collapsed).toEqual([]);
    expect(P.setWidgetCollapsed(back, "nope", "git", true)).toBe(back);
  });
});
