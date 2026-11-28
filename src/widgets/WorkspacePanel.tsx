// The left panel's Workspace tab (REQ-WS-01..04): the visible widgets in the configured order, each a collapsible
// section (WidgetFrame). The order and visibility follow the project's settings live (AC-M9-05, D-109).
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { DEFAULT_WIDGETS } from "../state/settingsStore";
import type { ProjectSettingsState } from "../state/projectSettingsStore";
import { shownWidgets } from "./registry";
import type { WidgetId } from "../ipc/types";
import { WidgetFrame } from "./WidgetFrame";
import type { WorkspaceServices } from "./WorkspaceHost";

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
  const widgets = shownWidgets(configured ?? DEFAULT_WIDGETS, services.widgets).filter(
    (w) => !exclude.includes(w.id),
  );
  if (widgets.length === 0)
    return (
      <p className="widgets__empty">
        No widgets to show. Widgets are chosen in settings (workspace.widgets).
      </p>
    );
  return (
    <div className="widgets">
      {widgets.map((definition) => (
        <WidgetFrame
          key={definition.id}
          projectId={projectId}
          definition={definition}
          collapsed={collapsed.includes(definition.id)}
          shown={shown}
          onCollapse={(c) => onCollapse(definition.id, c)}
          openFile={(path) => services.openFile(projectId, path)}
          openView={services.openView ? (view) => services.openView!(projectId, view) : undefined}
          openDiff={services.openDiff ? (path) => services.openDiff!(projectId, path) : undefined}
        />
      ))}
    </div>
  );
}
