import { createStore, type StoreApi } from "zustand/vanilla";
import type { EffectiveSettings, WidgetSetting } from "../ipc/types";

export interface GlobalSettingsState {
  /** Null until the first load (or when it failed). */
  settings: EffectiveSettings | null;
  /** The baseline the Settings view writes against. */
  version: string | null;
  /** The Settings view's unsaved choices, kept here so they survive switching tabs. */
  widgetsDraft: readonly WidgetSetting[] | null;
}

export type GlobalSettingsStore = StoreApi<GlobalSettingsState>;

export const createGlobalSettingsStore = (): GlobalSettingsStore =>
  createStore<GlobalSettingsState>(() => ({ settings: null, version: null, widgetsDraft: null }));

/** Before the settings are loaded; the same as the backend's default. */
export const DEFAULT_WIDGETS: readonly WidgetSetting[] = [
  { id: "jira", visible: false },
  { id: "github", visible: true },
  { id: "git", visible: true },
  { id: "claude", visible: true },
  { id: "usage", visible: true },
  { id: "pictures", visible: true },
  { id: "tasksTab", visible: true },
  { id: "decisionsTab", visible: true },
];
