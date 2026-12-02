// What the Workspace panel needs from the composition root (src/bootstrap.ts): the widgets and the global settings
// (their order and visibility). Without a provider (shell tests) the panel shows a placeholder.
import { createContext } from "react";
import type { SetupServices } from "../ui/setup/setupOffer";
import type { GlobalSettingsStore } from "../state/settingsStore";
import type { ProjectSettingsStore } from "../state/projectSettingsStore";
import type { DiffOptions, WidgetDefinition } from "./registry";
import type { WidgetSetting } from "../ipc/types";
import type { ViewId } from "../state/documents";
import type { DecisionsStore } from "../state/decisions";
import type { TasksStore } from "../state/tasks";

export interface WorkspaceServices {
  widgets: readonly WidgetDefinition[];
  settings: GlobalSettingsStore;
  /** Each project's own settings (D-109): which widgets it shows, in what order; without it, the global ones. */
  projectSettings?: ProjectSettingsStore;
  /** Opens a project file in Documents (REQ-GIT-05). */
  openFile(projectId: string, path: string): void;
  /** Opens a view of Kodare's own in the project's Documents (Settings, an issue, a pull request, a decision, a
   * task, a commit). */
  openView?(projectId: string, view: ViewId): void;
  /** Opens a project file in Documents in its Diff mode (F14-12): a preview tab, or kept (`keep`, T-INV-35). */
  openDiff?(projectId: string, path: string, options?: DiffOptions): void;
  /** Each project's decisions: the pending badge on the Workspace tab label (T-M7-02, D-161), and whether the
   * Decisions tab shows (only while the AI workspace has a `decisions/` folder, `decisionsAvailable`). */
  decisions?: DecisionsStore;
  /** The Decisions tab's content (TASK-000052); without it no Decisions tab. */
  decisionsTab?: WidgetDefinition;
  /** Writes project `projectId`'s widget list (`workspace.widgets` in its own settings): the header menu's Hide and
   * Move (T-INV-52). A failure is said by the host; without it the menu offers Settings only. */
  writeWidgets?(projectId: string, widgets: readonly WidgetSetting[]): Promise<void>;
  /** Each project's tasks (T-TASK-d): the Tasks tab (its content, `tab`), its badge, and whether the Tasks widget and
   * tab show (only while the AI workspace has a `tasks/` folder, `tasksAvailable`). */
  tasks?: { store: TasksStore; tab: WidgetDefinition };
  /** Setting a project up for Kodare (TASK-000065): the dialog over the shown project; without it none. */
  setup?: SetupServices;
}

export const WorkspaceHost = createContext<WorkspaceServices | null>(null);
