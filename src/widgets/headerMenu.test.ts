// T-INV-52 — the widget header menu's actions (WB-33).
import { describe, expect, it, vi } from "vitest";
import type { WidgetSetting } from "../ipc/types";
import { settingsTabRequest } from "../ui/settings/fieldDrafts";
import { hideWidget, swapWidgets, widgetMenuActions } from "./headerMenu";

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
});
