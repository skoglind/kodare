// The left panel's Workspace tab (REQ-WS-01..04): the visible widgets in the configured order, each a collapsible
// section (WidgetFrame). The order and visibility follow the project's settings live (AC-M9-05, D-109). + Add widget
// at the end lists the widgets not shown and puts the chosen one last (TASK-000109, DEC-000051): with ⋯ › Remove and
// Move up / down, the Workspace is arranged where it is, not in Settings.
import { useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { DEFAULT_WIDGETS } from "../state/settingsStore";
import type { ProjectSettingsState } from "../state/projectSettingsStore";
import { NO_TASKS, tasksAvailable } from "../state/tasks";
import {
  isOwnTab,
  shownWidgets,
  TAB_WIDGETS,
  WIDGET_SUMMARY,
  type WidgetDefinition,
} from "./registry";
import type { WidgetId, WidgetSetting } from "../ipc/types";
import type { ViewId } from "../state/documents";
import { WidgetFrame } from "./WidgetFrame";
import type { WorkspaceServices } from "./WorkspaceHost";
import { showWidget, widgetMenuActions } from "./headerMenu";
import { ContextMenu } from "../ui/ContextMenu";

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
  // The Tasks widget shows only while the AI workspace has a `tasks/` folder (T-TASK-d).
  const tasksShown = useStore(services.tasks?.store ?? NO_TASKS, (s) =>
    services.tasks ? tasksAvailable(s, projectId) : true,
  );
  const list = configured ?? DEFAULT_WIDGETS;
  const widgets = shownWidgets(list, services.widgets).filter(
    (w) => !exclude.includes(w.id) && (w.id !== "tasks" || tasksShown),
  );
  const openView = services.openView
    ? (view: ViewId) => services.openView!(projectId, view)
    : undefined;
  const writeWidgets = services.writeWidgets
    ? (next: readonly WidgetSetting[]) => void services.writeWidgets!(projectId, next)
    : undefined;
  // The Workspace's widgets that are not shown (those in tabs of their own are chosen at the tab row's ⌄).
  const addable = services.widgets.filter(
    (w) =>
      !exclude.includes(w.id) &&
      !TAB_WIDGETS.includes(w.id) &&
      !isOwnTab(w.id) &&
      !list.some((x) => x.id === w.id && x.visible),
  );
  const add = writeWidgets ? (
    <AddWidget addable={addable} onAdd={(id) => writeWidgets(showWidget(list, id))} />
  ) : null;
  if (widgets.length === 0)
    return (
      <div className="widgets__empty">
        <p>No widgets in the Workspace.</p>
        {add}
      </div>
    );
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
            configured: list,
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
      {add}
    </div>
  );
}

/** + Add widget and its menu: each widget not shown, with a line on what it shows. None left: nothing. */
function AddWidget({
  addable,
  onAdd,
}: {
  addable: readonly WidgetDefinition[];
  onAdd(id: WidgetId): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  if (addable.length === 0) return null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="widgets__add"
        aria-haspopup="menu"
        aria-expanded={open !== null}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // `detail` is 0 for Enter / Space (no pointer click).
          setOpen(open ? null : { x: r.left, y: r.bottom, keyboard: e.detail === 0 });
        }}
      >
        + Add widget
      </button>
      {open && (
        <ContextMenu
          x={open.x}
          y={open.y}
          label="Add widget"
          items={addable.map((w) => ({
            label: w.title,
            detail: WIDGET_SUMMARY[w.id],
            onSelect: () => onAdd(w.id),
          }))}
          onClose={() => {
            setOpen(null);
            if (open.keyboard) button.current?.focus();
          }}
        />
      )}
    </>
  );
}
