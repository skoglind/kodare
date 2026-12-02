// The left panel's Workspace tab (REQ-WS-01..04): the visible widgets in the configured order, each a collapsible
// section (WidgetFrame). The order and visibility follow the project's settings live (AC-M9-05, D-109).
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { DEFAULT_WIDGETS } from "../state/settingsStore";
import type { ProjectSettingsState } from "../state/projectSettingsStore";
import { NO_TASKS, tasksAvailable } from "../state/tasks";
import { shownWidgets } from "./registry";
import type { WidgetId, WidgetSetting } from "../ipc/types";
import type { ViewId } from "../state/documents";
import { WidgetFrame } from "./WidgetFrame";
import { SettingsButton } from "./SettingsButton";
import type { SettingsLink } from "./registry";
import type { WorkspaceServices } from "./WorkspaceHost";
import { widgetMenuActions } from "./headerMenu";

export interface WorkspacePanelProps {
  projectId: string;
  services: WorkspaceServices;
  /** Ids of collapsed widgets (project.json). */
  collapsed: readonly string[];
  /** The panel is on screen (active project, Workspace tab, panel open). */
  shown: boolean;
  onCollapse(widget: string, collapsed: boolean): void;
  /** Widgets shown elsewhere (in left-panel tabs of their own, F14-04). */
  exclude?: readonly WidgetId[];
}

/** Settings › Project › Widgets: which widgets a project shows. */
const WIDGETS_SETTINGS: SettingsLink = {
  label: "Open Settings",
  tab: "project",
  section: "settings-widgets",
};

const NO_PROJECTS = createStore<ProjectSettingsState>(() => ({ byProject: {} }));

export function WorkspacePanel({
  projectId,
  services,
  collapsed,
  shown,
  onCollapse,
  exclude = [],
}: WorkspacePanelProps) {
  const global = useStore(services.settings, (s) => s.settings?.workspace.widgets);
  const own = useStore(
    services.projectSettings ?? NO_PROJECTS,
    (s) => s.byProject[projectId]?.settings?.workspace.widgets,
  );
  const configured = own ?? global;
  // The Tasks widget shows only while the AI workspace has a `tasks/` folder (T-TASK-d).
  const tasksShown = useStore(services.tasks?.store ?? NO_TASKS, (s) =>
    services.tasks ? tasksAvailable(s, projectId) : true,
  );
  const widgets = shownWidgets(configured ?? DEFAULT_WIDGETS, services.widgets).filter(
    (w) => !exclude.includes(w.id) && (w.id !== "tasks" || tasksShown),
  );
  // No raw setting keys in the text, and a button to where the widgets are chosen (T-INV-38, WB-34).
  if (widgets.length === 0)
    return (
      <div className="widgets__empty">
        <p>No widgets to show. Choose them in Settings › Widgets.</p>
        <SettingsButton
          projectId={projectId}
          openView={services.openView ? (view) => services.openView!(projectId, view) : undefined}
          link={WIDGETS_SETTINGS}
        />
      </div>
    );
  const openView = services.openView
    ? (view: ViewId) => services.openView!(projectId, view)
    : undefined;
  const writeWidgets = services.writeWidgets
    ? (next: readonly WidgetSetting[]) => void services.writeWidgets!(projectId, next)
    : undefined;
  return (
    <div className="widgets">
      {widgets.map((definition, k) => (
        <WidgetFrame
          key={definition.id}
          projectId={projectId}
          definition={definition}
          collapsed={collapsed.includes(definition.id)}
          shown={shown}
          onCollapse={(c) => onCollapse(definition.id, c)}
          openFile={(path) => services.openFile(projectId, path)}
          openView={openView}
          // The header menu (T-INV-52): Move swaps with the widget shown before or after it.
          menu={widgetMenuActions({
            projectId,
            id: definition.id,
            configured: configured ?? DEFAULT_WIDGETS,
            neighbours: {
              before: widgets[k - 1]?.id ?? null,
              after: widgets[k + 1]?.id ?? null,
            },
            openView,
            writeWidgets,
          })}
          openDiff={
            services.openDiff
              ? (path, options) => services.openDiff!(projectId, path, options)
              : undefined
          }
        />
      ))}
    </div>
  );
}
