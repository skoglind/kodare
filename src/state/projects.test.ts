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

describe("tab order and names (T-INV-57, UX-16)", () => {
  it("moves a tab one place left or right; never past either end", () => {
    const m = three();
    const names = (x: P.ProjectsModel) => x.projects.map((p) => p.name);
    expect(names(P.move(m, "b", -1))).toEqual(["b", "a", "c"]);
    expect(names(P.move(m, "b", 1))).toEqual(["a", "c", "b"]);
    expect(P.move(m, "a", -1)).toBe(m);
    expect(P.move(m, "c", 1)).toBe(m);
    expect(P.move(m, "nope", 1)).toBe(m);
    // The active tab stays active.
    expect(P.move(m, "c", -1).activeId).toBe("c");
  });

  it("gives projects with the same folder name their parent folders, as few as tell them apart", () => {
    const p = (id: string, root: string) => ({ id, root, name: root.split("/").pop()! });
    const hints = P.nameHints([
      p("1", "/home/u/work/app"),
      p("2", "/home/u/play/app"),
      p("3", "/home/u/web"),
      p("4", "/a/x/lib"),
      p("5", "/b/x/lib"),
    ]);
    expect(Object.fromEntries(hints)).toEqual({ "1": "work", "2": "play", "4": "a/x", "5": "b/x" });
    // A project at the top level: its parent is `/`.
    expect(Object.fromEntries(P.nameHints([p("1", "/app"), p("2", "/srv/app")]))).toEqual({
      "1": "/",
      "2": "srv",
    });
    expect(P.nameHints([p("1", "/x/a"), p("2", "/x/b")]).size).toBe(0);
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
    // The Decisions tab is kept across a restart like the Tasks tab (TASK-000052).
    expect(P.leftTabOf(P.setLeftTab(m, "p1", "decisions").projects[0]!.state)).toBe("decisions");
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

  it("keeps the Activity widget's source choice; all leaves the key out (T-INV-54)", () => {
    const m = P.setActivityShown(P.setWidgetCollapsed(one(), "p1", "git", true), "p1", "git");
    expect(m.projects[0]!.state.workspace).toMatchObject({
      collapsed: ["git"],
      activityShown: "git",
    });
    expect(P.setActivityShown(m, "p1", "git")).toBe(m);
    const all = P.setActivityShown(m, "p1", null);
    expect(all.projects[0]!.state.workspace).toEqual({ tab: "files", collapsed: ["git"] });
    expect(P.setActivityShown(all, "p1", null)).toBe(all);
    expect(P.setActivityShown(all, "nope", "git")).toBe(all);
  });

  it("keeps the open Advanced groups of Settings; none open leaves the key out (TASK-000112)", () => {
    const m = P.setSettingsAdvanced(one(), "p1", "global", true);
    expect(m.projects[0]!.state.settingsView).toEqual({ advanced: ["global"] });
    expect(P.setSettingsAdvanced(m, "p1", "global", true)).toBe(m);
    const both = P.setSettingsAdvanced(m, "p1", "project", true);
    expect(P.settingsAdvancedOf(both.projects[0]!.state)).toEqual(["global", "project"]);
    const none = P.setSettingsAdvanced(
      P.setSettingsAdvanced(both, "p1", "global", false),
      "p1",
      "project",
      false,
    );
    expect(none.projects[0]!.state).not.toHaveProperty("settingsView");
    expect(P.setSettingsAdvanced(none, "nope", "global", true)).toBe(none);
    // An edited project.json: unknown ids are ignored.
    const edited = { ...one().projects[0]!.state, settingsView: { advanced: ["x", "project"] } };
    expect(P.settingsAdvancedOf(edited)).toEqual(["project"]);
  });
});
