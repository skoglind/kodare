// TASK-000051 — the Tasks and Decisions tabs' own entries in `workspace.widgets`.
import { describe, expect, it } from "vitest";
import type { WidgetSetting } from "../ipc/types";
import { isOwnTab, tabShown } from "./registry";

const W = (id: WidgetSetting["id"], visible = true): WidgetSetting => ({ id, visible });

describe("tabShown", () => {
  it("reads the tab's own entry, else its widget's (a list from before), else shown", () => {
    expect(tabShown([W("tasks", false), W("tasksTab")], "tasksTab")).toBe(true);
    expect(tabShown([W("tasks"), W("tasksTab", false)], "tasksTab")).toBe(false);
    expect(tabShown([W("tasks", false)], "tasksTab")).toBe(false);
    expect(tabShown([W("decisions", false)], "tasksTab")).toBe(true);
    expect(tabShown([W("decisions", false)], "decisionsTab")).toBe(false);
    expect(tabShown([], "decisionsTab")).toBe(true);
  });

  it("knows the tabs from the widgets", () => {
    expect(isOwnTab("tasksTab")).toBe(true);
    expect(isOwnTab("decisionsTab")).toBe(true);
    expect(isOwnTab("tasks")).toBe(false);
    expect(isOwnTab("activity")).toBe(false);
  });
});
