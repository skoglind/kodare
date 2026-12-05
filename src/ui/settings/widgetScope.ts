// Where the widgets' choices are read and written (D-109): the Settings tab of a project shows and changes that
// project's own (its `.kodare/settings.json`; what it does not set shows the global value), a Settings view without a
// project the global ones. Writes go one at a time, each against the file as last read.
import { useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { EffectiveSettings, ProjectWritableSetting, WritableSetting } from "../../ipc/types";
import type { ProjectSettingsState } from "../../state/projectSettingsStore";
import { failedMessage, type SaveState } from "./GeneralSettings";
import type { SettingsViewServices } from "./SettingsView";

/** A widget choice: kept per project, and globally for a view without a project. `jira.jql` is project only: the
 * Jira form that writes it shows only in a project's Settings (TASK-000004). `explorer.exclude` is no widget choice: a
 * project's own patterns extend the global ones (SET-07) and have a field of their own; so has the indentation
 * (TASK-000103). */
export type WidgetKey =
  | Exclude<
      Extract<ProjectWritableSetting, WritableSetting>,
      "explorer.exclude" | "documents.indentWith" | "documents.tabWidth"
    >
  | "jira.jql";

export interface WidgetPatch {
  key: WidgetKey;
  value: unknown;
}

export interface WidgetScope {
  /** The settings as the project sees them (or the global ones); null until read. */
  settings: EffectiveSettings | null;
  /** The project's name when the choices are the project's; null: global. */
  projectName: string | null;
  /** Writes after any write still running; resolves to the outcome (never rejects). */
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
  const save = useMemo(() => {
    let queue: Promise<unknown> = Promise.resolve();
    return (patch: WidgetPatch[]): Promise<SaveState> => {
      const run = queue.then(async (): Promise<SaveState> => {
        try {
          if (project && projectId !== undefined)
            await project.write(
              projectId,
              patch,
              project.store.getState().byProject[projectId]?.version ?? null,
            );
          else {
            // The global file has no project-only key (the backend would refuse it as well).
            const global = patch.filter(
              (p): p is WidgetPatch & { key: WritableSetting } => p.key !== "jira.jql",
            );
            await services.write(global, services.store.getState().version);
          }
          return { kind: "saved" };
        } catch (e) {
          return { kind: "failed", message: failedMessage(e) };
        }
      });
      queue = run;
      return run;
    };
  }, [services, project, projectId]);
  return {
    settings: own ?? global,
    projectName: project && projectId !== undefined ? project.name(projectId) : null,
    save,
  };
}
