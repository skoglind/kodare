// The global settings as last loaded (T-M9-02): what the Workspace panel shows and in which order, and the baseline
// the Settings view writes against (AC-M9-03). Updated by the settings live reload (session/settingsReload.ts).
import { createStore, type StoreApi } from "zustand/vanilla";
import type { EffectiveSettings, WidgetSetting } from "../ipc/types";

export interface GlobalSettingsState {
  /** Null until the first load (or when it failed). */
  settings: EffectiveSettings | null;
  /** The file as read (`SettingsLoaded.globalVersion`). */
  version: string | null;
  /**
   * The Settings view's unsaved widget choices (null: none). Kept here, not in the view, so they survive switching
   * tabs; one for the app, as the file is one (F-M9-A-01).
   */
  widgetsDraft: readonly WidgetSetting[] | null;
}

export type GlobalSettingsStore = StoreApi<GlobalSettingsState>;

export const createGlobalSettingsStore = (): GlobalSettingsStore =>
  createStore<GlobalSettingsState>(() => ({ settings: null, version: null, widgetsDraft: null }));

/** The widget order and visibility before settings are loaded, as the backend's default (REQ-WS-04): every widget
 * shown but the tabs of their own Jira, Activity and Changelog (TASK-000109). */
export const DEFAULT_WIDGETS: readonly WidgetSetting[] = [
  { id: "decisions", visible: true },
  { id: "tasks", visible: true },
  // The tabs of their own start off (TASK-000109, DEC-000051 `default_tabs`: Tasks and Decisions only); the tab
  // row's ⌄ turns them on.
  { id: "jira", visible: false },
  { id: "github", visible: true },
  { id: "git", visible: true },
  { id: "agents", visible: true },
  { id: "claude", visible: true },
  { id: "activity", visible: false },
  { id: "changelog", visible: false },
  { id: "tasksTab", visible: true },
  { id: "decisionsTab", visible: true },
];
