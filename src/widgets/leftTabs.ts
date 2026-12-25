// The tabs of the left panel. What a tab is called, looks like and needs is said here only.
import type { WidgetId, WidgetSetting } from "../ipc/types";
import { LEFT_TABS, type LeftTab } from "../state/projects";

interface LeftTabInfo {
  label: string;
  /** Stroked shapes in a 16 × 16 box. */
  icon: string;
  /** Its name in `workspace.widgets`, where it is turned on and off; null: always there. */
  setting: WidgetId | null;
  /** Shown until it is turned off. */
  byDefault: boolean;
  /** The folder of the AI workspace it waits for. */
  folder: string | null;
}

export const LEFT_TAB: Record<LeftTab, LeftTabInfo> = {
  files: {
    label: "Files",
    icon: "M1.8 12V4a1 1 0 0 1 1-1h3.1l1.5 1.7h5.8a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z",
    setting: null,
    byDefault: true,
    folder: null,
  },
  workspace: {
    label: "Widgets",
    icon: "M2.5 2.5h4.6v4.6H2.5zM8.9 2.5h4.6v4.6H8.9zM2.5 8.9h4.6v4.6H2.5zM8.9 8.9h4.6v4.6H8.9z",
    setting: null,
    byDefault: true,
    folder: null,
  },
  tasks: {
    label: "Tasks",
    icon: "M4 2.5h8A1.5 1.5 0 0 1 13.5 4v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5zM5.2 8.2l2 2 3.6-4.1",
    setting: "tasksTab",
    byDefault: true,
    folder: "tasks/",
  },
  decisions: {
    label: "Decisions",
    // A question in a speech bubble: a way that parts in two reads as a Git branch.
    icon: "M8 1.6a6.2 5.6 0 0 1 0 11.2 7.5 7.5 0 0 1-1.9-.25L3.2 14.4l.3-2.9A5.4 5.4 0 0 1 1.8 7.2 6.2 5.6 0 0 1 8 1.6zM6.3 5.6a1.7 1.7 0 1 1 2.7 1.4c-.7.5-1 .7-1 1.3M8 10.1v.01",
    setting: "decisionsTab",
    byDefault: true,
    folder: "decisions/",
  },
  jira: {
    label: "Jira",
    icon: "M2.5 3h3v10h-3zM6.7 3h3v6h-3zM10.9 3h3v8h-3z",
    setting: "jira",
    byDefault: false,
    folder: null,
  },
};

const IN_TABS = new Set(LEFT_TABS.map((tab) => LEFT_TAB[tab].setting));
/** It has a tab of its own, and no place among the widgets. */
export const hasOwnTab = (id: WidgetId): boolean => IN_TABS.has(id);

export function tabTurnedOn(configured: readonly WidgetSetting[], tab: LeftTab): boolean {
  const { setting, byDefault } = LEFT_TAB[tab];
  return configured.find((w) => w.id === setting)?.visible ?? byDefault;
}
