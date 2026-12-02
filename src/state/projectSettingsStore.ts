// Each open project's own settings as last read from its `.kodare/settings.json` (D-103, D-109): what the project's
// widgets show (which ones, in what order, their choices) and the baseline the Settings view writes against. Filled by the settings reload
// (session/settingsReload.ts) when a project opens and when its file changes; a project not read yet has no entry.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { EffectiveSettings, SharedConfig } from "../ipc/types";

export interface GithubPrefs {
  notifications: boolean;
  showOwner: boolean;
  /** `workspace.github.repos` (TASK-000031): the repositories ticked for the widget; null or absent: the project
   * root's own. */
  repos?: string[] | null;
}

export const DEFAULT_GITHUB_PREFS: GithubPrefs = { notifications: true, showOwner: true };

export interface ProjectSettingsEntry {
  github: GithubPrefs;
  /** The settings as this project sees them: the global ones with what its file sets (D-109) — which widgets are
   * shown and in what order, the Agents and Jira choices. Absent until read with them. */
  settings?: EffectiveSettings;
  /** The project's two files as read (`SettingsLoaded.projectVersion`; null: neither file). */
  version: string | null;
  /** Its shareable configuration (Q2, D-147): where the shared keys come from, the offers. Absent until read. */
  shared?: SharedConfig | null;
}

export interface ProjectSettingsState {
  byProject: Readonly<Record<string, ProjectSettingsEntry>>;
}

export type ProjectSettingsStore = StoreApi<ProjectSettingsState>;

export const createProjectSettingsStore = (): ProjectSettingsStore =>
  createStore<ProjectSettingsState>(() => ({ byProject: {} }));

/** Records project `id`'s settings as read. */
export function setProjectSettings(
  store: ProjectSettingsStore,
  id: string,
  entry: ProjectSettingsEntry,
): void {
  store.setState((s) => ({ byProject: { ...s.byProject, [id]: entry } }));
}

/** Forgets a closed project's settings. */
export function forgetProjectSettings(store: ProjectSettingsStore, id: string): void {
  store.setState((s) => {
    if (!(id in s.byProject)) return s;
    const { [id]: _gone, ...rest } = s.byProject;
    return { byProject: rest };
  });
}

/** Project `id`'s settings as it sees them, else the global ones (`fallback`). */
export function settingsOf(
  state: ProjectSettingsState,
  id: string | undefined,
  fallback: EffectiveSettings | null,
): EffectiveSettings | null {
  return (id !== undefined ? state.byProject[id]?.settings : undefined) ?? fallback;
}
