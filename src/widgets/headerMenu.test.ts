// T-INV-52 — the widget header menu's actions (WB-33).
import { describe, expect, it, vi } from "vitest";
import type { WidgetSetting } from "../ipc/types";
import { settingsTabRequest } from "../ui/settings/fieldDrafts";
import { hideWidget, setTabShown, showWidget, swapWidgets, widgetMenuActions } from "./headerMenu";

const LIST: WidgetSetting[] = [
  { id: "git", visible: true },
  { id: "agents", visible: false },
  { id: "github", visible: true },
  { id: "tasksTab", visible: true },
];

describe("widget header menu", () => {
  it("swaps two entries and keeps the others in place", () => {
    expect(swapWidgets(LIST, "git", "github").map((w) => w.id)).toEqual([
      "github",
      "agents",
      "git",
      "tasksTab",
    ]);
    expect(swapWidgets(LIST, "git", "jira")).toEqual(LIST);
  });

  it("hides an entry, adding it to a list without one", () => {
    expect(hideWidget(LIST, "github")[2]).toEqual({ id: "github", visible: false });
    expect(hideWidget(LIST, "decisionsTab").at(-1)).toEqual({
      id: "decisionsTab",
      visible: false,
    });
  });

  it("Move up / down with the shown neighbours, null at an end; Hide by the setting's entry", () => {
    const writeWidgets = vi.fn();
    const a = widgetMenuActions({
      projectId: "p1",
      id: "github",
      configured: LIST,
      neighbours: { before: "git", after: null },
      writeWidgets,
    });
    expect(a.moveDown).toBeNull();
    expect(a.openSettings).toBeUndefined();
    a.moveUp!();
    expect(writeWidgets).toHaveBeenLastCalledWith(swapWidgets(LIST, "github", "git"));
    a.hide!();
    expect(writeWidgets).toHaveBeenLastCalledWith(hideWidget(LIST, "github"));
    // A tab of its own: no Move; the Tasks tab hides its own entry.
    const tab = widgetMenuActions({
      projectId: "p1",
      id: "tasks",
      settingId: "tasksTab",
      configured: LIST,
      writeWidgets,
    });
    expect(tab.moveUp).toBeUndefined();
    tab.hide!();
    expect(writeWidgets).toHaveBeenLastCalledWith(hideWidget(LIST, "tasksTab"));
  });

  it("Settings for this widget opens Settings › Project at its subgroup", () => {
    const openView = vi.fn();
    const a = widgetMenuActions({ projectId: "p9", id: "jira", configured: LIST, openView });
    expect(a.hide).toBeUndefined();
    a.openSettings!(true);
    expect(openView).toHaveBeenCalledWith("settings");
    expect(settingsTabRequest.getState().want.p9).toBe("project");
    expect(settingsTabRequest.getState().section.p9).toEqual({
      tab: "project",
      id: "settings-widget-jira",
      focus: true,
    });
  });

  it("showWidget puts the widget last, shown; setTabShown changes a tab in place (TASK-000109)", () => {
    const list: WidgetSetting[] = [
      { id: "git", visible: true },
      { id: "agents", visible: false },
      { id: "jira", visible: false },
    ];
    expect(showWidget(list, "agents")).toEqual([
      { id: "git", visible: true },
      { id: "jira", visible: false },
      { id: "agents", visible: true },
    ]);
    // A list written before it had the entry.
    expect(showWidget(list, "claude").at(-1)).toEqual({ id: "claude", visible: true });
    expect(setTabShown(list, "jira", true)).toEqual([
      { id: "git", visible: true },
      { id: "agents", visible: false },
      { id: "jira", visible: true },
    ]);
    expect(setTabShown(list, "tasksTab", false).at(-1)).toEqual({ id: "tasksTab", visible: false });
  });

  it("offers Settings for this widget only to a widget with settings of its own (TASK-000109)", () => {
    const actions = (id: "git" | "github" | "decisions", settingId?: "decisionsTab") =>
      widgetMenuActions({ projectId: "p1", id, settingId, configured: [], openView: vi.fn() });
    expect(actions("git").openSettings).toBeUndefined();
    expect(actions("github").openSettings).toBeDefined();
    // The Decisions tab stands for its widget.
    expect(actions("decisions", "decisionsTab").openSettings).toBeDefined();
  });
});
