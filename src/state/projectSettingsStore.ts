import { createStore, type StoreApi } from "zustand/vanilla";
import type { AgentId, EffectiveSettings, SharedConfig } from "../ipc/types";
import { without } from "./perProject";

export interface ProjectSettingsEntry {
  /** The global settings with what the project's file sets. Absent until read. */
  settings?: EffectiveSettings;
  /** The project's two files as read; null: neither file. */
  version: string | null;
  shared?: SharedConfig | null;
}

export interface ProjectSettingsState {
  byProject: Readonly<Record<string, ProjectSettingsEntry>>;
}

export type ProjectSettingsStore = StoreApi<ProjectSettingsState>;

export const createProjectSettingsStore = (): ProjectSettingsStore =>
  createStore<ProjectSettingsState>(() => ({ byProject: {} }));

/** The one that the project's upper terminal starts next, whatever runs there now. */
export const chosenAgent = (s: ProjectSettingsState, projectId: string): AgentId =>
  s.byProject[projectId]?.settings?.terminal.agent ?? "claude";

export function setProjectSettings(
  store: ProjectSettingsStore,
  id: string,
  entry: ProjectSettingsEntry,
): void {
  store.setState((s) => ({ byProject: { ...s.byProject, [id]: entry } }));
}

export function forgetProjectSettings(store: ProjectSettingsStore, id: string): void {
  store.setState((s) => (id in s.byProject ? { byProject: without(s.byProject, id) } : s));
}
