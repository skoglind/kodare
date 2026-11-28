// One project's workspace: Explorer | terminals | Documents (REQ-LAY-01). Terminals, the Explorer and Documents come
// from their host contexts (placeholders without one, as in shell tests). All projects stay mounted; inactive ones
// are hidden (terminals must survive tab switches).
import { memo, useContext, useRef, useSyncExternalStore, type CSSProperties } from "react";
import type { GlobalSettingsStore } from "../state/settingsStore";
import { TerminalHost } from "../terminal/TerminalHost";
import { leftTabOf, type ExplorerState, type LeftTab, type OpenProject } from "../state/projects";
import { WorkspaceHost, type WorkspaceServices } from "../widgets/WorkspaceHost";
import { WorkspacePanel } from "../widgets/WorkspacePanel";
import { DecisionBadge } from "../widgets/decisions/DecisionBadge";
import { WidgetFrame } from "../widgets/WidgetFrame";
import { shownWidgets, TAB_WIDGETS, type WidgetDefinition } from "../widgets/registry";
import { DEFAULT_WIDGETS } from "../state/settingsStore";
import type { WidgetSetting } from "../ipc/types";
import { DocumentsHost } from "./documents/DocumentsHost";
import { DocumentsPanel } from "./documents/DocumentsPanel";
import { ExplorerHost } from "./explorer/ExplorerHost";
import { ExplorerPanel } from "./explorer/ExplorerPanel";
import {
  dragDocuments,
  dragExplorer,
  dragTerminalSplit,
  effectiveWidths,
  terminalHeights,
  toggleZoom,
  type Layout,
  type TerminalRole,
} from "../state/layout";
import { Splitter } from "./Splitter";
import { useElementSize } from "./useElementSize";

export interface ProjectViewProps {
  project: OpenProject;
  active: boolean;
  /** Must be stable (the store action), so inactive views skip re-rendering while another project is dragged. */
  updateLayout(id: string, fn: (l: Layout) => Layout): void;
  /** Must be stable as well (the store action). */
  updateExplorer?(id: string, fn: (e: ExplorerState) => ExplorerState): void;
  /** The left panel's tab and collapsed widgets (store actions, stable). */
  setLeftTab?(id: string, tab: LeftTab): void;
  setWidgetCollapsed?(id: string, widget: string, collapsed: boolean): void;
}

interface DragStart {
  layout: Layout;
  explorer: number;
  documents: number;
  upper: number;
}

const TERMINALS = [
  { role: "claude", title: "Claude Code" },
  { role: "personal", title: "Personal" },
] as const satisfies readonly { role: TerminalRole; title: string }[];

const NO_SUBSCRIBE = () => () => {};
/** The `explorer.showExcluded` setting (F14-10); null without settings (shell tests): the project's own state. */
function useShowExcluded(store: GlobalSettingsStore | undefined): boolean | null {
  return useSyncExternalStore(store?.subscribe ?? NO_SUBSCRIBE, () =>
    store ? (store.getState().settings?.explorer.showExcluded ?? false) : null,
  );
}

/** The project's widget list (order, visibility; D-109), else the global one; the defaults without settings. */
function useWidgetSettings(
  services: WorkspaceServices | null,
  projectId: string,
): readonly WidgetSetting[] {
  const own = useSyncExternalStore(
    services?.projectSettings?.subscribe ?? NO_SUBSCRIBE,
    () => services?.projectSettings?.getState().byProject[projectId]?.settings?.workspace.widgets,
  );
  const global = useSyncExternalStore(
    services?.settings.subscribe ?? NO_SUBSCRIBE,
    () => services?.settings.getState().settings?.workspace.widgets ?? DEFAULT_WIDGETS,
  );
  return own ?? global;
}

export const ProjectView = memo(function ProjectView({
  project,
  active,
  updateLayout,
  updateExplorer,
  setLeftTab,
  setWidgetCollapsed,
}: ProjectViewProps) {
  const explorerServices = useContext(ExplorerHost);
  const workspaceServices = useContext(WorkspaceHost);
  const showExcluded = useShowExcluded(workspaceServices?.settings);
  // Activity, Jira and Changelog in tabs of their own, when they exist and are shown (F14-04).
  const widgetSettings = useWidgetSettings(workspaceServices, project.id);
  const tabWidgets: WidgetDefinition[] = workspaceServices
    ? shownWidgets(widgetSettings, workspaceServices.widgets).filter((w) =>
        TAB_WIDGETS.includes(w.id),
      )
    : [];
  const tabs: [LeftTab, string][] = [
    ["files", "Files"],
    ["workspace", "Workspace"],
    ...tabWidgets.map((w) => [w.id as LeftTab, w.title] as [LeftTab, string]),
  ];
  const saved = leftTabOf(project.state);
  const leftTab: LeftTab = tabs.some(([t]) => t === saved) ? saved : "files";
  const documentsHost = useContext(DocumentsHost);
  const layout = project.state.layout;
  const [rootRef, size] = useElementSize<HTMLDivElement>(active);
  const [centreRef, centre] = useElementSize<HTMLDivElement>(active);
  const widths = effectiveWidths(layout, size.width);
  const heights = terminalHeights(layout, centre.height);
  const drag = useRef<DragStart | null>(null);

  // Sizes during a drag are computed from the drag-start layout and what was displayed then (a collapsed panel
  // starts at 0, so an edge drag follows the pointer). Only the dragged fields are written back, so a toggle
  // pressed mid-drag is kept.
  const begin = () => {
    drag.current = {
      layout,
      explorer: layout.explorerVisible ? widths.explorer : 0,
      documents: layout.documentsVisible ? widths.documents : 0,
      upper: heights[0],
    };
  };
  const onExplorerDrag = (dx: number) => {
    const s = drag.current;
    if (!s) return;
    const r = dragExplorer(s.layout, size.width, s.explorer + dx);
    updateLayout(project.id, (cur) => ({
      ...cur,
      explorerWidth: r.explorerWidth,
      explorerVisible: r.explorerVisible,
    }));
  };
  const onDocumentsDrag = (dx: number) => {
    const s = drag.current;
    if (!s) return;
    const r = dragDocuments(s.layout, size.width, s.documents - dx);
    updateLayout(project.id, (cur) => ({
      ...cur,
      documentsWidth: r.documentsWidth,
      documentsVisible: r.documentsVisible,
    }));
  };
  const onSplitDrag = (_: number, dy: number) => {
    const s = drag.current;
    if (!s) return;
    const r = dragTerminalSplit(s.layout, centre.height, s.upper + dy);
    updateLayout(project.id, (cur) => ({ ...cur, terminalSplit: r.terminalSplit }));
  };

  const renderTerminal = useContext(TerminalHost);
  const measured = centre.height > 0;
  // A zoomed pane fills the area; the other is hidden but keeps its split size (never resized to 0).
  const pane = (i: 0 | 1) => {
    const { role, title } = TERMINALS[i];
    const zoomed = layout.zoomedTerminal === role;
    const style: CSSProperties | undefined =
      measured && !zoomed ? { height: heights[i], flex: "none" } : undefined;
    return (
      <section
        key={role}
        className={`terminal${zoomed ? " terminal--zoomed" : ""}`}
        hidden={layout.zoomedTerminal !== null && !zoomed}
        style={style}
        data-terminal-role={role}
        tabIndex={0}
        aria-label={title}
      >
        {renderTerminal ? (
          renderTerminal({
            projectId: project.id,
            role,
            title,
            active,
            cwd: project.state.terminals[role].cwd,
            root: project.root,
            zoomed,
            toggleZoom: () => updateLayout(project.id, (l) => toggleZoom(l, role)),
          })
        ) : (
          <div className="terminal__placeholder">{title}</div>
        )}
      </section>
    );
  };

  // Each boundary has exactly one Splitter in a fixed position: a collapsed panel restyles it as an edge handle
  // instead of replacing it, so a drag that collapses or reopens the panel continues (AC-M1-27).
  return (
    <div
      ref={rootRef}
      className="project"
      hidden={!active}
      role="region"
      aria-label={project.name}
      data-project-id={project.id}
    >
      {layout.explorerVisible && (
        <aside className="panel panel--explorer" style={{ width: widths.explorer }}>
          {/* Files | Workspace (REQ-WS-01): both stay mounted, so each keeps its state (AC-M9-04). */}
          <header className="panel__header panel__tabs" role="tablist" aria-label="Left panel">
            {tabs.map(([tab, label], index) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`left-tab-${project.id}-${tab}`}
                className="panel__tab"
                aria-selected={leftTab === tab}
                aria-controls={`left-panel-${project.id}-${tab}`}
                tabIndex={leftTab === tab ? 0 : -1}
                onClick={() => setLeftTab?.(project.id, tab)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    const by = e.key === "ArrowRight" ? 1 : -1;
                    const next = tabs[(index + by + tabs.length) % tabs.length]![0];
                    setLeftTab?.(project.id, next);
                    document.getElementById(`left-tab-${project.id}-${next}`)?.focus();
                  }
                }}
              >
                {label}
                {tab === "workspace" && workspaceServices?.decisions && (
                  <DecisionBadge
                    decisions={workspaceServices.decisions}
                    projectId={project.id}
                    className="panel__tab-badge"
                  />
                )}
              </button>
            ))}
          </header>
          <div
            className="panel__tabpanel"
            role="tabpanel"
            id={`left-panel-${project.id}-files`}
            aria-labelledby={`left-tab-${project.id}-files`}
            hidden={leftTab !== "files"}
          >
            {explorerServices && updateExplorer ? (
              <ExplorerPanel
                projectId={project.id}
                root={project.root}
                active={active}
                explorer={
                  showExcluded === null
                    ? project.state.explorer
                    : { ...project.state.explorer, showExcluded }
                }
                updateExplorer={updateExplorer}
                services={explorerServices}
              />
            ) : (
              <div className="panel__placeholder">File tree</div>
            )}
          </div>
          <div
            className="panel__tabpanel"
            role="tabpanel"
            id={`left-panel-${project.id}-workspace`}
            aria-labelledby={`left-tab-${project.id}-workspace`}
            hidden={leftTab !== "workspace"}
          >
            {workspaceServices ? (
              <WorkspacePanel
                projectId={project.id}
                services={workspaceServices}
                collapsed={project.state.workspace?.collapsed ?? []}
                shown={active && leftTab === "workspace"}
                exclude={TAB_WIDGETS}
                onCollapse={(widget, c) => setWidgetCollapsed?.(project.id, widget, c)}
              />
            ) : (
              <div className="panel__placeholder">Widgets</div>
            )}
          </div>
          {workspaceServices &&
            tabWidgets.map((w) => (
              <div
                key={w.id}
                className="panel__tabpanel panel__tabpanel--widget"
                role="tabpanel"
                id={`left-panel-${project.id}-${w.id}`}
                aria-labelledby={`left-tab-${project.id}-${w.id}`}
                hidden={leftTab !== w.id}
              >
                <WidgetFrame
                  projectId={project.id}
                  definition={w}
                  collapsed={false}
                  standalone
                  shown={active && leftTab === w.id}
                  onCollapse={() => undefined}
                  openFile={(path) => workspaceServices.openFile(project.id, path)}
                  openDiff={
                    workspaceServices.openDiff
                      ? (path) => workspaceServices.openDiff!(project.id, path)
                      : undefined
                  }
                  openView={
                    workspaceServices.openView
                      ? (view) => workspaceServices.openView!(project.id, view)
                      : undefined
                  }
                />
              </div>
            ))}
        </aside>
      )}
      <Splitter
        key="explorer-boundary"
        orientation="vertical"
        label={layout.explorerVisible ? "Resize Explorer" : "Open Explorer"}
        className={layout.explorerVisible ? undefined : "splitter--edge splitter--edge-left"}
        onDragStart={begin}
        onDrag={onExplorerDrag}
      />

      <main ref={centreRef} className="centre">
        {pane(0)}
        {layout.zoomedTerminal === null && (
          <Splitter
            key="terminal-boundary"
            orientation="horizontal"
            label="Resize terminals"
            onDragStart={begin}
            onDrag={onSplitDrag}
          />
        )}
        {pane(1)}
      </main>

      <Splitter
        key="documents-boundary"
        orientation="vertical"
        label={layout.documentsVisible ? "Resize Documents" : "Open Documents"}
        className={layout.documentsVisible ? undefined : "splitter--edge splitter--edge-right"}
        onDragStart={begin}
        onDrag={onDocumentsDrag}
      />
      {layout.documentsVisible && (
        <aside className="panel panel--documents" style={{ width: widths.documents }}>
          {/* With a host the panel draws its own header: the "Documents | Settings" tabs (D-095). */}
          {!documentsHost && <header className="panel__header">Documents</header>}
          {documentsHost ? (
            <DocumentsPanel
              projectId={project.id}
              store={documentsHost.storeFor(project.id)}
              services={documentsHost}
            />
          ) : (
            <div className="panel__placeholder">Previews and editor</div>
          )}
        </aside>
      )}
    </div>
  );
});
