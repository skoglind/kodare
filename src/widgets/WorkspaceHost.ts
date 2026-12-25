// Without a provider (shell tests) the panel shows a placeholder.
import { createContext, useCallback, useSyncExternalStore } from "react";
import type { WidgetSetting } from "../ipc/types";
import type { SetupServices } from "../ui/setup/setupOffer";
import { DEFAULT_WIDGETS, type GlobalSettingsStore } from "../state/settingsStore";
import type { ProjectSettingsStore } from "../state/projectSettingsStore";
import type { DiffOptions, WidgetBodyProps, WidgetDefinition } from "./registry";
import type { WidgetsChange } from "./headerMenu";
import type { ViewId } from "../state/documents";
import type { DecisionsStore } from "../state/decisions";
import type { TasksStore } from "../features/tasks";

export interface WorkspaceServices {
  widgets: readonly WidgetDefinition[];
  settings: GlobalSettingsStore;
  projectSettings?: ProjectSettingsStore;
  openFile(projectId: string, path: string, options?: { keep?: boolean }): void;
  openView?(projectId: string, view: ViewId, options?: { keep?: boolean }): void;
  openDiff?(projectId: string, path: string, options?: DiffOptions): void;
  decisions?: DecisionsStore;
  decisionsTab?: WidgetDefinition;
  writeWidgets?(projectId: string, change: WidgetsChange): Promise<void>;
  tasks?: { store: TasksStore; tab: WidgetDefinition };
  setup?: SetupServices;
}

/** What a widget of this project opens things with. */
export function openersOf(
  { openFile, openView, openDiff }: WorkspaceServices,
  projectId: string,
): Pick<WidgetBodyProps<unknown>, "openFile" | "openView" | "openDiff"> {
  return {
    openFile: (...of) => openFile(projectId, ...of),
    openView: openView && ((...of) => openView(projectId, ...of)),
    openDiff: openDiff && ((...of) => openDiff(projectId, ...of)),
  };
}

export const WorkspaceHost = createContext<WorkspaceServices | null>(null);

/** The project's own choice of widgets and tabs, else the global one. */
export const configuredWidgets = (
  services: WorkspaceServices | null,
  projectId: string,
): readonly WidgetSetting[] =>
  services?.projectSettings?.getState().byProject[projectId]?.settings?.workspace.widgets ??
  services?.settings.getState().settings?.workspace.widgets ??
  DEFAULT_WIDGETS;

export function useConfiguredWidgets(
  services: WorkspaceServices | null,
  projectId: string,
): readonly WidgetSetting[] {
  return useSyncExternalStore(
    useCallback(
      (changed) => {
        const project = services?.projectSettings?.subscribe(changed);
        const global = services?.settings.subscribe(changed);
        return () => {
          project?.();
          global?.();
        };
      },
      [services],
    ),
    () => configuredWidgets(services, projectId),
  );
}
