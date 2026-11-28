// What the Workspace panel needs from the composition root (src/bootstrap.ts): the widgets and the global settings
// (their order and visibility). Without a provider (shell tests) the panel shows a placeholder.
import { createContext } from "react";
import type { GlobalSettingsStore } from "../state/settingsStore";
import type { ProjectSettingsStore } from "../state/projectSettingsStore";
import type { WidgetDefinition } from "./registry";
import type { ViewId } from "../state/documents";
import type { DecisionsStore } from "../state/decisions";

export interface WorkspaceServices {
  widgets: readonly WidgetDefinition[];
  settings: GlobalSettingsStore;
  /** Each project's own settings (D-109): which widgets it shows, in what order; without it, the global ones. */
  projectSettings?: ProjectSettingsStore;
  /** Opens a project file in Documents (REQ-GIT-05). */
  openFile(projectId: string, path: string): void;
  /** Opens a view in the project's Documents (T-M10-04). */
  openView?(projectId: string, view: ViewId): void;
  /** Opens a project file in Documents in its Diff mode (F14-12). */
  openDiff?(projectId: string, path: string): void;
  /** Each project's decisions: the pending badge on the Workspace tab label (T-M7-02, D-161). */
  decisions?: DecisionsStore;
}

export const WorkspaceHost = createContext<WorkspaceServices | null>(null);
