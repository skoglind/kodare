import { StatusBar } from "./ui/StatusBar";
import { agentOf } from "./state/agents";
import type { Source } from "./state/sources";
import type { ComputerSource } from "./state/computer";
import type { AgentId, UsageData, GitStatus, RecentProject } from "./ipc/types";
import type { DecisionsStore } from "./state/decisions";
import { type DecisionNoticesStore, DecisionNotices } from "./features/decisions";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createStatusBarActions } from "./ui/statusbarActions";
import { WorkspaceHost } from "./widgets/WorkspaceHost";
import { useStore } from "zustand";
import { toIpcError } from "./ipc/errors";
import { StartScreen } from "./ui/StartScreen";
import { GlobalSettingsScreen } from "./ui/settings/GlobalSettingsScreen";
import type { SettingsViewServices } from "./ui/settings/services";
import { createActivityStore, projectActivity, type ActivityStoreApi } from "./state/activity";
import { markerOf, type ClaudeWaitingStore } from "./state/claudeWaiting";
import { useAgent } from "./state/agents";
import { useHeldWork, type IdlePauseStore, type UsageControlActions } from "./features/claude";
import { toggleDocuments, toggleExplorer, toggleZoom, type TerminalRole } from "./state/layout";
import type { ProjectStoreApi } from "./state/projectStore";
import { activeProject } from "./state/projects";
import { allWaits } from "./state/waits";
import type { ProjectState } from "./state/folderStore";
import { NO_TASKS } from "./features/tasks";
import type { WaitingFieldProps } from "./ui/WaitingField";
import { Notices } from "./ui/Notices";
import { NoticeStrip, StripSlot } from "./ui/NoticeStrip";
import { SetupGuide, type GuideServices } from "./ui/guide/SetupGuide";
import { expires } from "./state/notices";
import { SuccessToast } from "./ui/settings/statusNote";
import { RunNoticeCard } from "./ui/RunNoticeCard";
import type { RunNoticeStoreApi } from "./state/runNotice";
import { ProjectTabs } from "./ui/ProjectTabs";
import { ProjectView } from "./ui/ProjectView";
import { modalOpen } from "./ui/Dialog";
import {
  actOnTerminal,
  focusTerminal,
  installFocusReturn,
  lastTerminal,
  showTerminalEnd,
} from "./ui/focusReturn";
import { Announcer } from "./ui/announce";
import { AskingNotice } from "./ui/AskingNotice";
import { AboutDialog } from "./ui/AboutDialog";
import { diagnosticsDialog } from "./diagnostics";
import { DiagnosticsDialog, type DiagnosticsServices } from "./ui/DiagnosticsDialog";
import { CloseDialog } from "./ui/CloseDialog";
import { DiffCommentDialog, type DiffCommentServices } from "./ui/documents/DiffCommentDialog";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import type { CloseFlowStoreApi } from "./state/closeFlow";
import { QuickOpen, type QuickOpenSource } from "./ui/QuickOpen";
import {
  matchShortcut,
  projectSlot,
  shortcutLabel,
  shortcutStore,
  TERMINAL_KEEPS,
  isDocumentAction,
  type DocumentAction,
  type ShortcutAction,
} from "./state/shortcuts";
import { paletteCommands } from "./ui/commands";
import {
  cyclePanel,
  focusLeftTab,
  focusPanel,
  installPanelFocusMemory,
  panelOf,
} from "./ui/panelFocus";
import { showTab, type ListTab } from "./ui/rowFocus";
import { useRecentFolders } from "./ui/useRecentFolders";

export interface AppServices {
  /** Null when cancelled. */
  pickDirectory(): Promise<string | null>;
  toggleFullscreen(): Promise<void>;
  /** 0: back to the default. */
  adjustFontSize(step: 1 | -1 | 0): void;
  /** 0: back to 100 %. */
  adjustZoom(step: 1 | -1 | 0): void;
  newDocument(projectId: string): void;
  /** From the command palette, on the active document; their keys act in Documents itself. */
  documentCommand(projectId: string, action: DocumentAction): void;
  /** Asks about unsaved documents; false keeps the project open. */
  confirmCloseProject(projectId: string): Promise<boolean>;
  quickOpen: QuickOpenSource & {
    choose(projectId: string, path: string, line: number | null): void;
    /** A task or a decision: its view takes the focus. */
    chooseItem?(projectId: string, id: string): void;
  };
  diagnostics: DiagnosticsServices;
  /** In the system browser. */
  openUrl(url: string): Promise<void>;
  /** Each with whether it still exists. */
  recentProjects(): Promise<RecentProject[]>;
  copyText(text: string): Promise<void>;
  diffComments?: DiffCommentServices;
  /** `focus`: the keyboard moves there (a shortcut, a command). */
  openSettings(projectId: string, focus?: boolean): void;
  /** Where the project's AI workspace is set up. */
  openSetUp(projectId: string): void;
  /** The global settings in the start screen's place; without them Settings needs a project. */
  globalSettings?: SettingsViewServices;
  /** `offered`: whether it opens by itself (a first start). */
  guide?: GuideServices & { offered(): Promise<boolean> };
  /** Blocking ones first; a hint when none waits. */
  openNextDecision(projectId: string): void;
  openDecisionInbox(projectId: string): void;
  openDocumentsWindow(): void;
  /** `focus`: the view takes it, as by default. */
  openUsageRules(projectId: string, focus?: boolean): void;
  /** Of the agent's account. */
  usageOf(agent: AgentId): Source<UsageData> | null;
  computerSource: ComputerSource;
  gitSource(projectId: string): Source<GitStatus> | null;
  decisions: DecisionsStore;
  decisionNotices: DecisionNoticesStore;
  /** How the last run or this page's predecessor ended. */
  runNotice: RunNoticeStoreApi;
  claudeWaiting: ClaudeWaitingStore;
  waits?: Pick<WaitingFieldProps, "go" | "back">;
  idlePause: IdlePauseStore;
  usageControl: UsageControlActions;
}

interface AppProps {
  /** Created by the caller with persistence attached (src/state/persistence.ts). */
  store: ProjectStoreApi;
  activity?: ActivityStoreApi;
  closeFlow?: CloseFlowStoreApi;
  services: AppServices;
}

const NO_ACTIVITY = createActivityStore();

/** Only the commands are there. */
const NO_PROJECT: QuickOpenSource = {
  last: () => ({ files: [], limited: false }),
  refresh: async () => ({ files: [], limited: false }),
  recents: () => [],
};

/** `back`: where the focus returns when it closes. `n`: each opening starts anew. */
interface Palette {
  projectId: string | null;
  start: string;
  back: HTMLElement | null;
  n: number;
}

const focusedElement = (): HTMLElement | null =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

export function App({ store, services, activity = NO_ACTIVITY, closeFlow }: AppProps) {
  const [globalSettings, setGlobalSettings] = useState(false);
  const [guide, setGuide] = useState(false);
  useEffect(() => {
    let live = true;
    services.guide?.offered().then(
      (offered) => live && offered && setGuide(true),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [services.guide]);
  const [run] = useState(() => createActions(store, services, () => setGlobalSettings(true)));
  const activityState = useStore(activity);
  const waitingState = useStore(services.claudeWaiting);
  const saved = useStore(services.idlePause, (s) => s.saved);
  const projects = useStore(store, (s) => s.projects);
  const heldWork = useHeldWork(services.usageControl, projects);
  // Changed shortcut keys show in the tooltips at once.
  useStore(shortcutStore, (s) => s.bindings);
  const activeId = useStore(store, (s) => s.activeId);
  const hasProjects = projects.length > 0;
  useEffect(() => {
    if (hasProjects) setGlobalSettings(false);
  }, [hasProjects]);
  const notices = useStore(store, (s) => s.notices);
  // Warnings and errors go to the strip at the top, short info notices are the toast.
  const infoNotices = useMemo(() => notices.filter((n) => expires(n.level)), [notices]);
  const stripNotices = useMemo(() => notices.filter((n) => !expires(n.level)), [notices]);
  const [stripSlot, setStripSlot] = useState<HTMLElement | null>(null);
  const successToast = useCallback(
    (text: string) => store.getState().notify(text, "success"),
    [store],
  );
  const {
    updateLayout,
    updateExplorer,
    setLeftTab,
    setWidgetCollapsed,
    activate,
    close,
    dismissNotice,
  } = store.getState();
  /** Resolves to false when the project was kept open. */
  const closeProject = async (id: string): Promise<boolean> => {
    if (!(await services.confirmCloseProject(id))) return false;
    await close(id);
    return true;
  };
  const active = projects.find((p) => p.id === activeId) ?? null;
  const activeAgent = useAgent(activeId);
  const { recent, checkRecent, openRecent } = useRecentFolders(store, services);
  const workspace = useContext(WorkspaceHost);
  const statusBarActions = useMemo(
    () =>
      createStatusBarActions({
        store,
        workspace,
        openSettings: services.openSettings.bind(services),
        openUsageRules: services.openUsageRules.bind(services),
      }),
    [store, workspace, services],
  );
  const decisions = useStore(services.decisions, (s) => s.byProject);
  const tasks = useStore(workspace?.tasks?.store ?? NO_TASKS, (s) => s.byProject);
  const waits = useMemo(() => {
    const entriesOf = <E,>(p: ProjectState<{ entries: E[]; unavailable: unknown }> | undefined) =>
      p?.kind === "ready" && !p.summary.unavailable ? p.summary.entries : [];
    return allWaits(projects, {
      claude: waitingState,
      decisions: (id) => entriesOf(decisions[id]),
      tasks: (id) => entriesOf(tasks[id]),
    });
  }, [projects, waitingState, decisions, tasks]);
  const [about, setAbout] = useState(false);
  const diagnostics = useStore(diagnosticsDialog, (d) => d.open);
  const [palette, setPalette] = useState<Palette | null>(null);
  const palettes = useRef(0);
  const openPalette = useCallback(
    (start: string, back: HTMLElement | null) =>
      setPalette({ projectId: store.getState().activeId, start, back, n: ++palettes.current }),
    [store],
  );
  const latestActive = useRef(active);
  latestActive.current = active;
  const paletteOpen = useRef(false);
  const paletteInput = useRef<HTMLInputElement>(null);
  paletteOpen.current = palette !== null;
  // The palette belongs to one project.
  useEffect(() => {
    setPalette((p) => (p && p.projectId !== activeId ? null : p));
  }, [activeId]);

  // A click outside text fields, documents and keyboard-driven lists gives the focus back to the terminal that had it
  // last.
  useEffect(
    () =>
      installFocusReturn({
        activeProjectId: () => store.getState().activeId,
        blocked: modalOpen,
      }),
    [store],
  );
  // F6: each panel gets back what last had the focus in it.
  useEffect(() => installPanelFocusMemory(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A field that records a new shortcut gets the keys itself.
      if (e.target instanceof Element && e.target.closest("[data-shortcut-capture]")) return;
      // Alt+1 … Alt+9: taken from the terminals too.
      const slot = projectSlot(e);
      if (slot !== null) {
        e.preventDefault();
        e.stopPropagation();
        if (modalOpen()) return;
        const target = store.getState().projects[slot];
        if (target) store.getState().activate(target.id);
        return;
      }
      const action = matchShortcut(e);
      if (!action) return;
      // Ctrl+N in a terminal is the shell's (next history line).
      if (TERMINAL_KEEPS.has(action) && inTerminal(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      // The palette owns the keyboard: Ctrl+P returns to its field, other shortcuts wait.
      if (paletteOpen.current) {
        if (action === "quickOpen") paletteInput.current?.focus();
        return;
      }
      // Over a modal dialog other shortcuts would act behind it, or hide the panel of a close that waits for its
      // answer.
      const modal = modalOpen();
      const overModal =
        action === "toggleFullscreen" ||
        action === "fontBigger" ||
        action === "fontSmaller" ||
        action === "fontReset" ||
        action === "zoomIn" ||
        action === "zoomOut" ||
        action === "zoomReset";
      if (modal && !overModal) return;
      if (action === "quickOpen") {
        if (latestActive.current && !e.repeat) openPalette("", focusedElement());
        return;
      }
      if (action === "shortcutList") {
        if (!e.repeat) openPalette(">", focusedElement());
        return;
      }
      void run(action, e.repeat);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [run, services, store, openPalette]);

  const closePalette = () => {
    if (palette?.back?.isConnected) palette.back.focus();
    setPalette(null);
  };

  const asking = (
    <AskingNotice
      waiting={services.claudeWaiting}
      project={active}
      onShow={(id) => {
        void run("focusClaude");
        // After a zoomed Personal terminal has given way.
        setTimeout(() => showTerminalEnd(id, "claude"), 0);
      }}
    />
  );
  // Zoomed, the Claude Code terminal reaches the corner where the notices float: the box is in the strip then.
  const claudeZoomed = active?.state.layout.zoomedTerminal === "claude";

  return (
    <div id="app-root" className="app">
      <NoticeStrip notices={stripNotices} onDismiss={dismissNotice} projectSlot={setStripSlot}>
        <RunNoticeCard
          notice={services.runNotice}
          onDiagnostics={() => diagnosticsDialog.setState({ open: true })}
        />
        {claudeZoomed && asking}
      </NoticeStrip>
      <SuccessToast.Provider value={successToast}>
        <StripSlot.Provider value={stripSlot}>
          <div className="workspace">
            {projects.map((p) => (
              <ProjectView
                key={p.id}
                project={p}
                active={p.id === activeId}
                updateLayout={updateLayout}
                updateExplorer={updateExplorer}
                setLeftTab={setLeftTab}
                setWidgetCollapsed={setWidgetCollapsed}
              />
            ))}
            {projects.length === 0 && globalSettings && services.globalSettings && (
              <GlobalSettingsScreen
                services={services.globalSettings}
                onClose={() => {
                  setGlobalSettings(false);
                  setTimeout(
                    () => document.querySelector<HTMLElement>("[data-start-settings]")?.focus(),
                    0,
                  );
                }}
              />
            )}
            {projects.length === 0 && !(globalSettings && services.globalSettings) && (
              <StartScreen
                openKeys={shortcutLabel("openFolder")}
                settingsKeys={shortcutLabel("openSettings")}
                onSettings={services.globalSettings ? () => setGlobalSettings(true) : undefined}
                onGuide={services.guide ? () => setGuide(true) : undefined}
                onOpenFolder={() => void run("openFolder")}
                recent={recent}
                onOpenRecent={openRecent}
                onForgetRecent={(root) => store.getState().forgetRecent(root)}
                onShown={checkRecent}
                openUrl={services.openUrl}
              />
            )}
          </div>
        </StripSlot.Provider>
      </SuccessToast.Provider>
      {palette && (
        <QuickOpen
          key={palette.n}
          projectId={palette.projectId ?? ""}
          start={palette.start}
          inputRef={paletteInput}
          source={palette.projectId === null ? NO_PROJECT : services.quickOpen}
          onClose={closePalette}
          commands={{
            list: () =>
              paletteCommands(undefined, palette.projectId !== null, agentOf(palette.projectId)),
            // Run where the focus was before the palette: Zoom acts on the focused terminal, F6 moves on from there.
            run: (action) => {
              if (action === "shortcutList") return openPalette(">", palette.back);
              closePalette();
              void run(action);
            },
          }}
          onChoose={(path, line) => {
            setPalette(null);
            if (palette.projectId !== null)
              services.quickOpen.choose(palette.projectId, path, line);
          }}
          onChooseItem={(id) => {
            setPalette(null);
            if (palette.projectId !== null) services.quickOpen.chooseItem?.(palette.projectId, id);
          }}
        />
      )}
      <ProjectTabs
        activity={(id) => projectActivity(activityState, id)}
        claudeWaiting={(id) => markerOf(waitingState, id)}
        savedAt={(id) => saved[id] ?? null}
        decisions={services.decisions}
        tasks={workspace?.tasks?.store}
        projects={projects}
        activeId={activeId}
        explorerVisible={active ? active.state.layout.explorerVisible : null}
        documentsVisible={active ? active.state.layout.documentsVisible : null}
        onActivate={activate}
        onClose={(id) => closeProject(id)}
        onOpen={() => void run("openFolder")}
        recent={recent}
        onOpenRecent={openRecent}
        onRecentMenu={checkRecent}
        onMove={(id, delta) => store.getState().move(id, delta)}
        onCopyPath={(root) =>
          void services
            .copyText(root)
            .catch((e) =>
              store.getState().notify(`Could not copy the path: ${toIpcError(e).message}`),
            )
        }
        onToggleExplorer={() => void run("toggleExplorer")}
        onToggleDocuments={() => void run("toggleDocuments")}
        onAbout={() => setAbout(true)}
      />
      <ErrorBoundary area="The statusbar" look="line" className="statusbar">
        <StatusBar
          git={activeId !== null ? services.gitSource(activeId) : null}
          usage={activeAgent.abilities.usage ? services.usageOf(activeAgent.id) : null}
          agent={activeAgent}
          held={heldWork}
          computer={services.computerSource}
          projects={projects}
          waiting={services.waits && { waits, activeId, ...services.waits }}
          // Without a project, Settings has nowhere to open: the usage field is text then.
          actions={
            activeId !== null ? statusBarActions : { showProject: statusBarActions.showProject }
          }
        />
      </ErrorBoundary>
      {about && (
        <AboutDialog
          openUrl={services.openUrl}
          onDiagnostics={() => diagnosticsDialog.setState({ open: true })}
          onShortcuts={() => {
            setAbout(false);
            openPalette(">", document.querySelector<HTMLElement>("[data-about]"));
          }}
          onClose={() => setAbout(false)}
        />
      )}
      {diagnostics && (
        <DiagnosticsDialog
          services={services.diagnostics}
          onClose={() => diagnosticsDialog.setState({ open: false })}
        />
      )}
      <Notices
        notices={infoNotices}
        onDismiss={dismissNotice}
        onDismissAll={() => {
          for (const n of infoNotices) dismissNotice(n.id);
        }}
      >
        <DecisionNotices
          notices={services.decisionNotices}
          activeId={activeId}
          projectName={(id) => projects.find((p) => p.id === id)?.name ?? null}
        />
        {!claudeZoomed && asking}
      </Notices>
      {guide && services.guide && (
        <SetupGuide
          services={services.guide}
          onClose={() => setGuide(false)}
          onOpenFolder={() => void run("openFolder")}
        />
      )}
      {services.diffComments && (
        <DiffCommentDialog
          services={services.diffComments}
          projectName={(id) => projects.find((p) => p.id === id)?.name ?? ""}
        />
      )}
      {closeFlow && <CloseDialog flow={closeFlow} />}
      <Announcer />
    </div>
  );
}

/** Its xterm, header or find bar. */
function inTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-terminal-role]") !== null;
}

function focusedTerminal(projectId: string): TerminalRole | null {
  const el = document.activeElement?.closest<HTMLElement>("[data-terminal-role]");
  if (!el || el.closest<HTMLElement>("[data-project-id]")?.dataset.projectId !== projectId)
    return null;
  const role = el.dataset.terminalRole;
  return role === "claude" || role === "personal" ? role : null;
}

/**
 * Key repeat only applies to project switching; the folder picker never opens twice at once; fullscreen toggles
 * run one after another, as each reads the current state.
 */
function createActions(
  store: ProjectStoreApi,
  services: AppServices,
  showGlobalSettings?: () => void,
) {
  let picking = false;
  let fullscreen: Promise<void> = Promise.resolve();

  return async function run(action: ShortcutAction, repeat = false): Promise<void> {
    if (repeat && action !== "previousProject" && action !== "nextProject") return;
    const s = store.getState();
    const active = activeProject(s);
    if (isDocumentAction(action)) {
      if (active) services.documentCommand(active.id, action);
      return;
    }
    switch (action) {
      case "openFolder": {
        if (picking) return;
        picking = true;
        try {
          const path = await services.pickDirectory();
          if (path) await s.open(path);
        } catch (e) {
          s.notify(`Could not show the folder picker: ${toIpcError(e).message}`);
        } finally {
          picking = false;
        }
        return;
      }
      case "toggleFullscreen":
        fullscreen = fullscreen
          .then(() => services.toggleFullscreen())
          .catch((e) => s.notify(`Could not switch to full screen: ${toIpcError(e).message}`));
        return fullscreen;
      case "fontBigger":
        return services.adjustFontSize(1);
      case "fontSmaller":
        return services.adjustFontSize(-1);
      case "fontReset":
        return services.adjustFontSize(0);
      case "zoomIn":
        return services.adjustZoom(1);
      case "zoomOut":
        return services.adjustZoom(-1);
      case "zoomReset":
        return services.adjustZoom(0);
      case "previousProject":
        return s.switchRelative(-1);
      case "nextProject":
        return s.switchRelative(1);
      case "openSettings":
        if (s.projects.length === 0 && services.globalSettings) return showGlobalSettings?.();
        if (!active) return;
        return services.openSettings(active.id, true);
      case "nextDecision":
        if (!active) return;
        return services.openNextDecision(active.id);
      case "decisionInbox":
        if (!active) return;
        return services.openDecisionInbox(active.id);
      case "documentsWindow":
        return services.openDocumentsWindow();
      case "usageRules":
        if (!active) return;
        return services.openUsageRules(active.id);
      case "newDocument":
        if (!active) return;
        s.updateLayout(active.id, (l) =>
          l.documentsVisible ? l : { ...l, documentsVisible: true },
        );
        return services.newDocument(active.id);
      case "toggleExplorer":
      case "toggleDocuments": {
        if (!active) return;
        const panel = action === "toggleExplorer" ? "explorer" : "documents";
        // Hiding the panel that has the focus would drop it on the page: it goes to a terminal.
        const hadFocus = panelOf(active.id, document.activeElement) === panel;
        s.updateLayout(active.id, panel === "explorer" ? toggleExplorer : toggleDocuments);
        if (hadFocus && !focusPanel(active.id, "claude")) focusPanel(active.id, "personal");
        return;
      }
      case "nextPanel":
      case "previousPanel":
        if (active) cyclePanel(active.id, action === "nextPanel" ? 1 : -1);
        return;
      case "focusExplorer":
      case "focusDocuments": {
        if (!active) return;
        const panel = action === "focusExplorer" ? "explorer" : "documents";
        const key = panel === "explorer" ? "explorerVisible" : "documentsVisible";
        if (active.state.layout[key]) {
          focusPanel(active.id, panel);
          return;
        }
        s.updateLayout(active.id, (l) => ({ ...l, [key]: true }));
        setTimeout(() => focusPanel(active.id, panel), 0);
        return;
      }
      case "showFiles":
      case "showWorkspace":
      case "showTasks":
      case "showDecisions": {
        if (!active) return;
        const tab = action.slice("show".length).toLowerCase() as ListTab;
        const shown = showTab(active.id, tab);
        if (shown !== true) {
          const { why, setUp } = shown;
          const open = () => services.openSetUp(active.id);
          return s.notify(
            why,
            "info",
            undefined,
            setUp ? { label: "Open Settings", run: open } : undefined,
          );
        }
        // Once the panel or the tab has rendered.
        setTimeout(() => focusLeftTab(active.id, tab), 0);
        return;
      }
      case "searchInFiles": {
        // Shown first, so the field is rendered.
        if (!active) return;
        s.updateLayout(active.id, (l) => (l.explorerVisible ? l : { ...l, explorerVisible: true }));
        s.setLeftTab(active.id, "files");
        const field = () =>
          document.querySelector<HTMLInputElement>(
            `[data-search-in-files="${CSS.escape(active.id)}"]`,
          );
        const focus = () => {
          const el = field();
          el?.focus();
          el?.select();
        };
        // Now when it is already shown; again once a shown panel or tab has rendered.
        focus();
        setTimeout(focus, 0);
        return;
      }
      case "focusClaude":
      case "focusPersonal": {
        // The other terminal, zoomed, is restored first, so this one is visible.
        if (!active) return;
        const role: TerminalRole = action === "focusClaude" ? "claude" : "personal";
        const other: TerminalRole = role === "claude" ? "personal" : "claude";
        const zoomedOther = active.state.layout.zoomedTerminal === other;
        if (zoomedOther) s.updateLayout(active.id, (l) => toggleZoom(l, other));
        if (!zoomedOther) focusTerminal(active.id, role);
        else setTimeout(() => focusTerminal(active.id, role), 0);
        return;
      }
      case "restartShell":
      case "clearTerminal": {
        if (!active) return;
        const role = active.state.layout.zoomedTerminal ?? lastTerminal(active.id);
        const act = action === "restartShell" ? "restart" : "clear";
        // Once Quick open has given the focus back.
        setTimeout(() => actOnTerminal(active.id, role, act), 0);
        return;
      }
      case "zoomTerminal": {
        if (!active) return;
        // With no pane focused, a zoomed pane is restored.
        const role = focusedTerminal(active.id) ?? active.state.layout.zoomedTerminal;
        if (role) s.updateLayout(active.id, (l) => toggleZoom(l, role));
        return;
      }
    }
  };
}
