// All projects stay mounted, inactive ones hidden: terminals must survive tab switches.
import { SetupDialog } from "./setup/SetupDialog";
import { InStrip } from "./NoticeStrip";
import { TrustNotice } from "./documents/TrustNotice";
import { DraftRecovery } from "./documents/DraftRecovery";
import {
  lazy,
  memo,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { TerminalHost } from "../terminal/TerminalHost";
import { useAgent } from "../state/agents";
import {
  LEFT_TABS,
  leftTabOf,
  type ExplorerState,
  type LeftTab,
  type OpenProject,
} from "../state/projects";
import {
  openersOf,
  useConfiguredWidgets,
  WorkspaceHost,
  type WorkspaceServices,
} from "../widgets/WorkspaceHost";
import { WorkspacePanel } from "../widgets/WorkspacePanel";
import { DecisionBadge } from "../features/decisions";
import { TasksBadge, NO_TASKS, tasksAvailable } from "../features/tasks";
import { decisionsAvailable } from "../state/decisions";
import { WidgetPane, WidgetTabMenu } from "../widgets/WidgetPane";
import { setTabShown, widgetMenuActions } from "../widgets/headerMenu";
import { LeftTabRow, type TabChoice } from "./LeftTabRow";
import type { WidgetDefinition } from "../widgets/registry";
import { LEFT_TAB, tabTurnedOn } from "../widgets/leftTabs";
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
import { registerLists, type NoTab } from "./rowFocus";
import { Loading } from "./common/loadStates";

/** Its own chunk, loaded after the first paint of the terminals and the Explorer. */
const DocumentsPanel = lazy(() =>
  import("./documents/DocumentsPanel").then((m) => ({ default: m.DocumentsPanel })),
);

interface ProjectViewProps {
  project: OpenProject;
  active: boolean;
  /** Must be stable, so inactive views skip re-rendering while another project is dragged. */
  updateLayout(id: string, fn: (l: Layout) => Layout): void;
  /** Must be stable as well. */
  updateExplorer?(id: string, fn: (e: ExplorerState) => ExplorerState): void;
  setLeftTab?(id: string, tab: LeftTab): void;
  setWidgetCollapsed?(id: string, widget: string, collapsed: boolean): void;
}

interface DragStart {
  layout: Layout;
  explorer: number;
  documents: number;
  upper: number;
}

const NO_SUBSCRIBE = () => () => {};

interface LeftTabState {
  tab: LeftTab;
  /** What it shows; null for the panel's own two. */
  definition: WidgetDefinition | null;
  on: boolean;
  /** The folder it waits for is there. */
  available: boolean;
}

/** Of every tab this Kodare has, in the order of the row. */
function useLeftTabs(services: WorkspaceServices | null, projectId: string): LeftTabState[] {
  const configured = useConfiguredWidgets(services, projectId);
  const tasks = useSyncExternalStore((services?.tasks?.store ?? NO_TASKS).subscribe, () =>
    services?.tasks ? tasksAvailable(services.tasks.store.getState(), projectId) : false,
  );
  const decisions = useSyncExternalStore(services?.decisions?.subscribe ?? NO_SUBSCRIBE, () =>
    services?.decisions ? decisionsAvailable(services.decisions.getState(), projectId) : false,
  );
  const jira = services?.widgets.find((w) => w.id === LEFT_TAB.jira.setting);
  const of = (tab: LeftTab, definition: WidgetDefinition | undefined, available = true) =>
    definition ? [{ tab, definition, on: tabTurnedOn(configured, tab), available }] : [];
  const tabs: Record<LeftTab, LeftTabState[]> = {
    files: [{ tab: "files", definition: null, on: true, available: true }],
    workspace: [{ tab: "workspace", definition: null, on: true, available: true }],
    tasks: of("tasks", services?.tasks?.tab, tasks),
    decisions: of("decisions", services?.decisionsTab, decisions),
    jira: of("jira", jira),
  };
  return LEFT_TABS.flatMap((tab) => tabs[tab]);
}

const notShown = (tab: LeftTab, on: boolean): NoTab => {
  const { label, folder } = LEFT_TAB[tab];
  return on
    ? {
        why: `The ${label} tab needs the folder ${folder} in the AI workspace. Settings › Project creates it.`,
        setUp: true,
      }
    : { why: `The ${label} tab is turned off: turn it on with ⌄ beside the tabs.` };
};

export const ProjectView = memo(function ProjectView({
  project,
  active,
  updateLayout,
  updateExplorer,
  setLeftTab,
  setWidgetCollapsed,
}: ProjectViewProps) {
  /** The Explorer and the documents are made when the project is first shown; the terminals live from the start. */
  const [begun, setBegun] = useState(active);
  if (active && !begun) setBegun(true);
  const explorerServices = useContext(ExplorerHost);
  const workspaceServices = useContext(WorkspaceHost);
  const allTabs = useLeftTabs(workspaceServices, project.id);
  const shownTabs = allTabs.filter((t) => t.on && t.available);
  const tabChoices: TabChoice[] = allTabs.flatMap(({ tab, on, available }) => {
    const { setting, folder } = LEFT_TAB[tab];
    const waiting = available ? null : `Shown once the AI workspace has ${folder}`;
    return setting ? [{ tab, shown: on, waiting }] : [];
  });
  // The selected tab always keeps its place in the row. One that waits for its folder is only
  // turned on.
  const chooseTab = workspaceServices?.writeWidgets
    ? ({ tab, waiting }: TabChoice, shown: boolean) => {
        void workspaceServices.writeWidgets!(project.id, (now) =>
          setTabShown(now, LEFT_TAB[tab].setting!, shown),
        );
        if (shown && waiting === null) setLeftTab?.(project.id, tab);
      }
    : undefined;
  const tabMenu =
    workspaceServices &&
    ((definition: WidgetDefinition) =>
      widgetMenuActions({
        projectId: project.id,
        definition,
        openers: openersOf(workspaceServices, project.id),
        writeWidgets: workspaceServices.writeWidgets
          ? (change) => void workspaceServices.writeWidgets!(project.id, change)
          : undefined,
      }));
  const saved = leftTabOf(project.state);
  const leftTab: LeftTab = shownTabs.some((t) => t.tab === saved) ? saved : "files";
  const shownWidget = shownTabs.find((t) => t.tab === leftTab)?.definition;
  const tabsNow = useRef(allTabs);
  tabsNow.current = allTabs;
  useEffect(
    () =>
      registerLists(project.id, (tab) => {
        const state = tabsNow.current.find((t) => t.tab === tab);
        if (!state?.on || !state.available) return notShown(tab, state?.on ?? true);
        updateLayout(project.id, (l) => (l.explorerVisible ? l : { ...l, explorerVisible: true }));
        setLeftTab?.(project.id, tab);
        return true;
      }),
    [project.id, updateLayout, setLeftTab],
  );
  const documentsHost = useContext(DocumentsHost);
  const drafts = documentsHost?.drafts?.(project.id);
  const layout = project.state.layout;
  const [rootRef, size] = useElementSize<HTMLDivElement>(active);
  const [centreRef, centre] = useElementSize<HTMLDivElement>(active);
  const widths = effectiveWidths(layout, size.width);
  const heights = terminalHeights(layout, centre.height);
  const drag = useRef<DragStart | null>(null);

  // Sizes are computed from the layout at the drag's start, and only the dragged fields written
  // back, so a toggle pressed mid-drag is kept.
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
  const share = (px: number) => (size.width > 0 ? (px / size.width) * 100 : 0);

  const renderTerminal = useContext(TerminalHost);
  const agent = useAgent(project.id);
  const measured = centre.height > 0;
  // The hidden pane keeps its split size (never resized to 0).
  const pane = (i: 0 | 1) => {
    const role: TerminalRole = i === 0 ? "claude" : "personal";
    const title = i === 0 ? agent.name : "Personal";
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

  // A collapsed panel restyles its splitter instead of replacing it, so a drag that collapses or
  // reopens the panel continues.
  return (
    <div
      ref={rootRef}
      className="project"
      hidden={!active}
      role="region"
      aria-label={project.name}
      data-project-id={project.id}
    >
      {active && (
        <InStrip>
          {documentsHost?.trust && (
            <TrustNotice
              projectId={project.id}
              trust={documentsHost.trust}
              gate={documentsHost.gate}
            />
          )}
          {documentsHost?.trust && workspaceServices?.setup && (
            <SetupDialog
              projectId={project.id}
              name={project.name}
              services={workspaceServices.setup}
              trust={documentsHost.trust}
            />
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
          {/* Each tab's panel stays mounted once shown, so it keeps its state. */}
          <LeftTabRow
            projectId={project.id}
            tabs={shownTabs.map((t) => t.tab)}
            selected={leftTab}
            onSelect={(tab) => setLeftTab?.(project.id, tab)}
            active={active}
            choices={tabChoices}
            onChoose={chooseTab}
            menu={
              shownWidget &&
              tabMenu && (
                <WidgetTabMenu
                  key={leftTab}
                  projectId={project.id}
                  definition={shownWidget}
                  actions={tabMenu(shownWidget)}
                />
              )
            }
            badge={(tab) => (
              <>
                {tab === "decisions" && workspaceServices?.decisions && (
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
          {/* A hidden tab panel is laid out under the shown one, so its scroll positions are kept
             exactly. */}
          <div className="panel__tabpanels">
            <div
              className="panel__tabpanel"
              role="tabpanel"
              id={`left-panel-${project.id}-files`}
              aria-labelledby={`left-tab-${project.id}-files`}
              hidden={leftTab !== "files"}
            >
              {explorerServices && updateExplorer && begun ? (
                <ErrorBoundary area="The Explorer">
                  <ExplorerPanel
                    projectId={project.id}
                    root={project.root}
                    active={active}
                    explorer={project.state.explorer}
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
                <ErrorBoundary area="The Widgets panel">
                  <WorkspacePanel
                    projectId={project.id}
                    services={workspaceServices}
                    collapsed={project.state.workspace?.collapsed ?? []}
                    shown={active && leftTab === "workspace"}
                    onCollapse={(widget, c) => setWidgetCollapsed?.(project.id, widget, c)}
                  />
                </ErrorBoundary>
              ) : (
                <div className="panel__placeholder">Widgets</div>
              )}
            </div>
            {workspaceServices &&
              shownTabs.map(
                ({ tab, definition }) =>
                  definition && (
                    <div
                      key={tab}
                      className="panel__tabpanel"
                      role="tabpanel"
                      id={`left-panel-${project.id}-${tab}`}
                      aria-labelledby={`left-tab-${project.id}-${tab}`}
                      hidden={leftTab !== tab}
                    >
                      <WidgetPane
                        projectId={project.id}
                        definition={definition}
                        shown={active && leftTab === tab}
                        {...openersOf(workspaceServices, project.id)}
                      />
                    </div>
                  ),
              )}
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
          {!documentsHost && <header className="panel__header">Documents</header>}
          {documentsHost && begun ? (
            <ErrorBoundary area="Documents">
              <Suspense fallback={<Loading className="panel__placeholder" />}>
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
