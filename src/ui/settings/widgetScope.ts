// In a project's Settings the choices are its own (what it does not set shows the global value),
// without a project the global ones.
import { useCallback } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { EffectiveSettings, ProjectWritableSetting, WritableSetting } from "../../ipc/types";
import type { ProjectSettingsState } from "../../state/projectSettingsStore";
import { outcomeOf, type SaveState } from "./fields";
import type { SettingsViewServices } from "./services";

/** `jira.jql` is project only. */
export type WidgetKey =
  | Exclude<
      Extract<ProjectWritableSetting, WritableSetting>,
      "explorer.exclude" | "claude.maxAgents" | "claude.keepGoingAfterMinutes" | `tasks.${string}`
    >
  | "jira.jql";

export interface WidgetPatch {
  key: WidgetKey;
  value: unknown;
}

export interface WidgetScope {
  /** As the project sees them, or the global ones; null until read. */
  settings: EffectiveSettings | null;
  /** Null: the choices are global. */
  projectName: string | null;
  /** Resolves to the outcome (never rejects). */
  save(patch: WidgetPatch[]): Promise<SaveState>;
}

const NO_PROJECTS = createStore<ProjectSettingsState>(() => ({ byProject: {} }));

export function useWidgetScope(
  services: SettingsViewServices,
  projectId: string | undefined,
): WidgetScope {
  const project = projectId !== undefined ? services.project : undefined;
  const global = useStore(services.store, (s) => s.settings);
  const own = useStore(project?.store ?? NO_PROJECTS, (s) =>
    projectId !== undefined ? s.byProject[projectId]?.settings : undefined,
  );
  const save = useCallback(
    (patch: WidgetPatch[]): Promise<SaveState> => {
      if (project && projectId !== undefined) return outcomeOf(project.write(projectId, patch));
      // The global file has no project-only key (the backend would refuse it as well).
      const global = patch.filter(
        (p): p is WidgetPatch & { key: WritableSetting } => p.key !== "jira.jql",
      );
      return outcomeOf(services.write(global));
    },
    [services, project, projectId],
  );
  return {
    settings: own ?? global,
    projectName: project && projectId !== undefined ? project.name(projectId) : null,
    save,
  };
}
