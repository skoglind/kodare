// One project's workspace: Explorer | terminals | Documents (REQ-LAY-01). Terminals, the Explorer and Documents come
// from their host contexts (placeholders without one, as in shell tests). All projects stay mounted; inactive ones
// are hidden (terminals must survive tab switches).
import { SetupDialog } from "./setup/SetupDialog";
import { InStrip } from "./NoticeStrip";
import { TrustNotice } from "./documents/TrustNotice";
import { DraftRecovery } from "./documents/DraftRecovery";
import {
  lazy,
  memo,
  Suspense,
  useContext,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import type { GlobalSettingsStore } from "../state/settingsStore";
import { TerminalHost } from "../terminal/TerminalHost";
import { leftTabOf, type ExplorerState, type LeftTab, type OpenProject } from "../state/projects";
import { WorkspaceHost, type WorkspaceServices } from "../widgets/WorkspaceHost";
import { WorkspacePanel } from "../widgets/WorkspacePanel";
import { DecisionBadge } from "../widgets/decisions/DecisionBadge";
import { TasksBadge } from "../widgets/tasks/TasksBadge";
import { NO_TASKS, tasksAvailable } from "../state/tasks";
import { decisionsAvailable } from "../state/decisions";
import { WidgetFrame } from "../widgets/WidgetFrame";
import { setTabShown, widgetMenuActions } from "../widgets/headerMenu";
import { LeftTabRow, type TabChoice } from "./LeftTabRow";
import type { WidgetId, WidgetSetting } from "../ipc/types";
import {
  OPTIONAL_TABS,
  shownWidgets,
  TAB_WIDGETS,
  tabShown,
  type WidgetDefinition,
} from "../widgets/registry";
import { DEFAULT_WIDGETS } from "../state/settingsStore";
import { DocumentsHost } from "./documents/DocumentsHost";
import { ExplorerHost } from "./explorer/ExplorerHost";
import { ExplorerPanel } from "./explorer/ExplorerPanel";
import {
  DEFAULT_LAYOUT,
  dragDocuments,
  dragExplorer,
  dragTerminalSplit,
  effectiveWidths,
  terminalHeights,
  toggleZoom,
  type Layout,
  type TerminalRole,
} from "../state/layout";
import { ErrorBoundary } from "./ErrorBoundary";
import { Splitter } from "./Splitter";
import { useElementSize } from "./useElementSize";
import { forwardPaneFocus } from "./focusReturn";

/** The Documents panel with its editors (CodeMirror, ProseMirror, the grammars, Markdown): its own chunk, loaded after
 * the first paint of the terminals and the Explorer (T-INV-71, STAB-21). */
const DocumentsPanel = lazy(() =>
  import("./documents/DocumentsPanel").then((m) => ({ default: m.DocumentsPanel })),
);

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

/** The Tasks or Decisions tab: whether Kodare has it at all (`exists`), whether it is on in the settings (its own
 * choice since TASK-000051, not the widget's) and whether the AI workspace has its folder (T-TASK-d, TASK-000052;
 * D-200: "default on when `tasks/` exists"). It shows when all three hold; the tab row's ⌄ turns it on and off. */
interface OwnTabState {
  exists: boolean;
  on: boolean;
  available: boolean;
}

function useTasksTab(
  services: WorkspaceServices | null,
  projectId: string,
  settings: readonly WidgetSetting[],
): OwnTabState {
  const available = useSyncExternalStore((services?.tasks?.store ?? NO_TASKS).subscribe, () =>
    services?.tasks ? tasksAvailable(services.tasks.store.getState(), projectId) : false,
  );
  return {
    exists: services?.tasks !== undefined && !!services?.widgets.some((w) => w.id === "tasks"),
    on: tabShown(settings, "tasksTab"),
    available,
  };
}

function useDecisionsTab(
  services: WorkspaceServices | null,
  projectId: string,
  settings: readonly WidgetSetting[],
): OwnTabState {
  const available = useSyncExternalStore(services?.decisions?.subscribe ?? NO_SUBSCRIBE, () =>
    services?.decisions ? decisionsAvailable(services.decisions.getState(), projectId) : false,
  );
  return {
    exists:
      services?.decisionsTab !== undefined && !!services?.widgets.some((w) => w.id === "decisions"),
    on: tabShown(settings, "decisionsTab"),
    available,
  };
}

const showsTab = (t: OwnTabState) => t.exists && t.on && t.available;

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
  // Tasks in a tab of its own right after Workspace (T-TASK-d), beside its widget in the Workspace tab.
  const tasksTabState = useTasksTab(workspaceServices, project.id, widgetSettings);
  const tasksTab = showsTab(tasksTabState);
  // Decisions in a tab of its own after Tasks (TASK-000052), beside its widget in the Workspace tab.
  const decisionsTabState = useDecisionsTab(workspaceServices, project.id, widgetSettings);
  const decisionsTab = showsTab(decisionsTabState);
  // The tab row's ⌄ (TASK-000109): the optional tabs Kodare has, on or off, and why one that is on does not show yet.
  const tabChoices: TabChoice[] = workspaceServices
    ? OPTIONAL_TABS.flatMap(({ id, label }): TabChoice[] => {
        if (id === "tasksTab" || id === "decisionsTab") {
          const t = id === "tasksTab" ? tasksTabState : decisionsTabState;
          const folder = id === "tasksTab" ? "tasks/" : "decisions/";
          return t.exists
            ? [
                {
                  id,
                  label,
                  shown: t.on,
                  waiting: t.available ? null : `Shown once the AI workspace has ${folder}`,
                },
              ]
            : [];
        }
        return workspaceServices.widgets.some((w) => w.id === id)
          ? [
              {
                id,
                label,
                shown: widgetSettings.find((w) => w.id === id)?.visible ?? false,
                waiting: null,
              },
            ]
          : [];
      })
    : [];
  // A tab turned on is also selected (TASK-000109): it is what one wants to see, and the selected tab always keeps its
  // place in the row. One that waits for its folder is only turned on.
  const chooseTab = workspaceServices?.writeWidgets
    ? (id: WidgetId, shown: boolean) => {
        void workspaceServices.writeWidgets!(project.id, setTabShown(widgetSettings, id, shown));
        const tab = (
          id === "tasksTab" ? "tasks" : id === "decisionsTab" ? "decisions" : id
        ) as LeftTab;
        const waiting = tabChoices.find((c) => c.id === id)?.waiting ?? null;
        if (shown && waiting === null) setLeftTab?.(project.id, tab);
      }
    : undefined;
  const tabs: [LeftTab, string][] = [
    ["files", "Files"],
    ["workspace", "Workspace"],
    ...(tasksTab ? [["tasks", "Tasks"] as [LeftTab, string]] : []),
    ...(decisionsTab ? [["decisions", "Decisions"] as [LeftTab, string]] : []),
    ...tabWidgets.map((w) => [w.id as LeftTab, w.title] as [LeftTab, string]),
  ];
  // A tab's header menu (T-INV-52): Settings for this widget and Hide (no Move: the tabs keep their order).
  const tabMenu = (id: WidgetId, settingId: WidgetId = id) =>
    workspaceServices
      ? widgetMenuActions({
          projectId: project.id,
          id,
          settingId,
          configured: widgetSettings,
          openView: workspaceServices.openView
            ? (view) => workspaceServices.openView!(project.id, view)
            : undefined,
          writeWidgets: workspaceServices.writeWidgets
            ? (next) => void workspaceServices.writeWidgets!(project.id, next)
            : undefined,
        })
      : undefined;
  const saved = leftTabOf(project.state);
  const leftTab: LeftTab = tabs.some(([t]) => t === saved) ? saved : "files";
  const documentsHost = useContext(DocumentsHost);
  const drafts = documentsHost?.drafts?.(project.id);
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

  // Enter or a double click on a splitter (T-INV-46, UX-12): its boundary at the default place, a collapsed panel
  // shown again.
  const resetExplorer = () =>
    updateLayout(project.id, (cur) => ({
      ...cur,
      explorerWidth: DEFAULT_LAYOUT.explorerWidth,
      explorerVisible: true,
    }));
  const resetDocuments = () =>
    updateLayout(project.id, (cur) => ({
      ...cur,
      documentsWidth: DEFAULT_LAYOUT.documentsWidth,
      documentsVisible: true,
    }));
  const resetSplit = () =>
    updateLayout(project.id, (cur) => ({ ...cur, terminalSplit: DEFAULT_LAYOUT.terminalSplit }));
  /** A width as the share of the window, for the splitter's aria-valuenow. */
  const share = (px: number) => (size.width > 0 ? (px / size.width) * 100 : 0);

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
        // A click on the pane's header (or Tab) focuses the pane: the focus moves on into the terminal (T-UX-01).
        onFocus={forwardPaneFocus}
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
      {/* The shown project's questions in the notice strip at the top (TASK-000085, DEC-000038): set it up
          (TASK-000065), trust it (D-135), drafts from an earlier session (J12) — whether its panels show or not. */}
      {active && (
        <InStrip>
          {workspaceServices?.setup && (
            <SetupDialog
              projectId={project.id}
              name={project.name}
              services={workspaceServices.setup}
            />
          )}
          {documentsHost?.trust && (
            <TrustNotice projectId={project.id} trust={documentsHost.trust} />
          )}
          {drafts && (
            <DraftRecovery
              drafts={drafts}
              onRestore={() =>
                updateLayout(project.id, (l) =>
                  l.documentsVisible ? l : { ...l, documentsVisible: true },
                )
              }
            />
          )}
        </InStrip>
      )}
      {layout.explorerVisible && (
        <aside className="panel panel--explorer" style={{ width: widths.explorer }}>
          {/* Files | Workspace (REQ-WS-01): both stay mounted, so each keeps its state (AC-M9-04). */}
          <LeftTabRow
            projectId={project.id}
            tabs={tabs}
            selected={leftTab}
            onSelect={(tab) => setLeftTab?.(project.id, tab)}
            active={active}
            choices={tabChoices}
            onChoose={chooseTab}
            badge={(tab) => (
              <>
                {(tab === "workspace" || tab === "decisions") && workspaceServices?.decisions && (
                  <DecisionBadge
                    decisions={workspaceServices.decisions}
                    projectId={project.id}
                    className="panel__tab-badge"
                  />
                )}
                {tab === "tasks" && workspaceServices?.tasks && (
                  <TasksBadge
                    tasks={workspaceServices.tasks.store}
                    projectId={project.id}
                    className="panel__tab-badge"
                  />
                )}
              </>
            )}
          />
          {/* The tab panels share one box: a hidden one is laid out in it under the shown one, so its scroll
              positions are kept exactly (AC-M9-04, F-M9-R-06). */}
          <div className="panel__tabpanels">
            <div
              className="panel__tabpanel"
              role="tabpanel"
              id={`left-panel-${project.id}-files`}
              aria-labelledby={`left-tab-${project.id}-files`}
              hidden={leftTab !== "files"}
            >
              {explorerServices && updateExplorer ? (
                // Each panel has its own error boundary: one that throws leaves the terminals running (T-INV-08).
                <ErrorBoundary area="The Explorer">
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
                </ErrorBoundary>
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
                <ErrorBoundary area="The Workspace panel">
                  <WorkspacePanel
                    projectId={project.id}
                    services={workspaceServices}
                    collapsed={project.state.workspace?.collapsed ?? []}
                    shown={active && leftTab === "workspace"}
                    exclude={TAB_WIDGETS}
                    onCollapse={(widget, c) => setWidgetCollapsed?.(project.id, widget, c)}
                  />
                </ErrorBoundary>
              ) : (
                <div className="panel__placeholder">Widgets</div>
              )}
            </div>
            {tasksTab && workspaceServices?.tasks && (
              <div
                className="panel__tabpanel panel__tabpanel--widget"
                role="tabpanel"
                id={`left-panel-${project.id}-tasks`}
                aria-labelledby={`left-tab-${project.id}-tasks`}
                hidden={leftTab !== "tasks"}
              >
                <WidgetFrame
                  projectId={project.id}
                  definition={workspaceServices.tasks.tab}
                  domKey="tasks-tab"
                  collapsed={false}
                  standalone
                  menu={tabMenu("tasks", "tasksTab")}
                  shown={active && leftTab === "tasks"}
                  onCollapse={() => undefined}
                  openFile={(path) => workspaceServices.openFile(project.id, path)}
                />
              </div>
            )}
            {decisionsTab && workspaceServices?.decisionsTab && (
              <div
                className="panel__tabpanel panel__tabpanel--widget"
                role="tabpanel"
                id={`left-panel-${project.id}-decisions`}
                aria-labelledby={`left-tab-${project.id}-decisions`}
                hidden={leftTab !== "decisions"}
              >
                <WidgetFrame
                  projectId={project.id}
                  definition={workspaceServices.decisionsTab}
                  domKey="decisions-tab"
                  collapsed={false}
                  standalone
                  menu={tabMenu("decisions", "decisionsTab")}
                  shown={active && leftTab === "decisions"}
                  onCollapse={() => undefined}
                  openFile={(path) => workspaceServices.openFile(project.id, path)}
                  // A row opens its decision as a Documents tab; the auto mode chip opens the setting.
                  openView={
                    workspaceServices.openView
                      ? (view) => workspaceServices.openView!(project.id, view)
                      : undefined
                  }
                />
              </div>
            )}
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
                    menu={tabMenu(w.id)}
                    shown={active && leftTab === w.id}
                    onCollapse={() => undefined}
                    openFile={(path) => workspaceServices.openFile(project.id, path)}
                    openDiff={
                      workspaceServices.openDiff
                        ? (path, options) => workspaceServices.openDiff!(project.id, path, options)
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
          </div>
        </aside>
      )}
      <Splitter
        key="explorer-boundary"
        orientation="vertical"
        label={layout.explorerVisible ? "Resize Explorer" : "Open Explorer"}
        className={layout.explorerVisible ? undefined : "splitter--edge splitter--edge-left"}
        onDragStart={begin}
        onDrag={onExplorerDrag}
        onReset={resetExplorer}
        valueNow={share(layout.explorerVisible ? widths.explorer : 0)}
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
            onReset={resetSplit}
            valueNow={layout.terminalSplit * 100}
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
        onReset={resetDocuments}
        valueNow={share(layout.documentsVisible ? widths.documents : 0)}
      />
      {layout.documentsVisible && (
        <aside className="panel panel--documents" style={{ width: widths.documents }}>
          {/* With a host the panel draws its own header: the "Documents | Settings" tabs (D-095). */}
          {!documentsHost && <header className="panel__header">Documents</header>}
          {documentsHost ? (
            <ErrorBoundary area="Documents">
              <Suspense fallback={<div className="panel__placeholder">Loading…</div>}>
                <DocumentsPanel
                  projectId={project.id}
                  store={documentsHost.storeFor(project.id)}
                  services={documentsHost}
                />
              </Suspense>
            </ErrorBoundary>
          ) : (
            <div className="panel__placeholder">Previews and editor</div>
          )}
        </aside>
      )}
    </div>
  );
});
