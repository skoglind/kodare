// Application shell: project views, bottom bar, notices and global shortcuts.
import { StatusBar } from "./ui/StatusBar";
import type { Source } from "./state/sources";
import type { AgentsList, UsageSnapshot, GitStatus, RecentProject } from "./ipc/types";
import type { DecisionsStore } from "./state/decisions";
import type { DecisionNoticesStore } from "./state/decisionNotices";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createStatusBarActions } from "./ui/statusbarActions";
import { WorkspaceHost } from "./widgets/WorkspaceHost";
import { useStore } from "zustand";
import { toIpcError } from "./ipc/errors";
import { recentFolders } from "./state/recentFolders";
import { StartScreen } from "./ui/StartScreen";
import { GlobalSettingsScreen } from "./ui/settings/GlobalSettingsScreen";
import type { SettingsViewServices } from "./ui/settings/SettingsView";
import { createActivityStore, projectActivity, type ActivityStoreApi } from "./state/activity";
import {
  backgroundWaiting,
  createClaudeWaiting,
  markerOf,
  type ClaudeWaitingStore,
} from "./state/claudeWaiting";
import { createClaudeHooks, type ClaudeHooksStore } from "./state/claudeHooks";
import { toggleDocuments, toggleExplorer, toggleZoom, type TerminalRole } from "./state/layout";
import type { ProjectStoreApi } from "./state/projectStore";
import { activeProject } from "./state/projects";
import { Notices } from "./ui/Notices";
import { NoticeStrip, StripSlot } from "./ui/NoticeStrip";
import { SetupGuide, type GuideServices } from "./ui/guide/SetupGuide";
import { clearGuideRequest, guideRequest } from "./ui/guide/guideRequest";
import { expires } from "./state/notices";
import { SuccessToast } from "./ui/settings/statusNote";
import { DecisionNotices } from "./ui/DecisionNotices";
import { RunNoticeCard } from "./ui/RunNoticeCard";
import { UpdateNoticeCard } from "./ui/UpdateNoticeCard";
import type { UpdateNoticeStoreApi } from "./state/updateNotice";
import type { UpdateCheck } from "./ipc/types";
import type { RunNoticeStoreApi } from "./state/runNotice";
import { ProjectTabs } from "./ui/ProjectTabs";
import { ProjectView } from "./ui/ProjectView";
import { focusAfterDialog, modalOpen } from "./ui/Dialog";
import { focusTerminal, installFocusReturn } from "./ui/focusReturn";
import { AboutDialog } from "./ui/AboutDialog";
import { DiagnosticsDialog, type DiagnosticsServices } from "./ui/DiagnosticsDialog";
import { CloseDialog } from "./ui/CloseDialog";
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
} from "./ui/shortcuts";
import { paletteCommands } from "./ui/commands";
import { cyclePanel, focusPanel, installPanelFocusMemory, panelOf } from "./ui/panelFocus";

/** Native services the shell needs; injected so it can be tested without Tauri. */
export interface AppServices {
  /** Native directory picker; null when cancelled. */
  pickDirectory(): Promise<string | null>;
  toggleFullscreen(): Promise<void>;
  /** Terminal font size for all terminals: +1, -1 or back to the default (REQ-TERM-14). */
  adjustFontSize(step: 1 | -1 | 0): void;
  /** Every window's zoom (`appearance.zoom`, T-INV-73): a step in, out, or back to 100 %; absent: the keys do nothing. */
  adjustZoom?(step: 1 | -1 | 0): void;
  /** A new untitled document in the project's Documents (REQ-DOC-14); absent without Documents. */
  newDocument?(projectId: string): void;
  /**
   * A document-tab command run from the command palette on the project's active document (T-INV-64): save, close,
   * reopen, next / previous tab, Edit ↔ view. Their keys act in Documents itself (DocumentsPanel).
   */
  documentCommand?(projectId: string, action: DocumentAction): void;
  /** Before a project closes: asks about its unsaved documents; false keeps it open. */
  confirmCloseProject?(projectId: string): Promise<boolean>;
  /** Ctrl+P (REQ-NAV-01..04): the files to choose from, and opening the chosen one at a line, revealed. */
  quickOpen?: QuickOpenSource & {
    choose(projectId: string, path: string, line: number | null): void;
  };
  /** "Copy diagnostics" in About Kodare (REQ-DIAG-01); absent in tests without it. */
  diagnostics?: DiagnosticsServices;
  /** Opens a web address in the system browser (the links in About Kodare and on the start screen). */
  openUrl?(url: string): Promise<void>;
  /** The recent folders the backend knows, each with whether it still exists (T-INV-57); absent: none checked. */
  recentProjects?(): Promise<RecentProject[]>;
  /** Puts text on the clipboard (a project tab's Copy path, T-INV-57); absent: no such item. */
  copyText?(text: string): Promise<void>;
  /** Opens the Settings view as a Documents tab of the project (REQ-SET-01, T-M9-06). */
  openSettings?(projectId: string): void;
  /** The Settings view with no folder open (T-INV-76, SET-06): the global settings in the start screen's place
   * (Ctrl+, or the start screen's Settings button); absent: Settings needs a project. */
  globalSettings?: SettingsViewServices;
  /** The setup guide (TASK-000087): `offered` says whether it opens by itself (a first start). */
  guide?: GuideServices & { offered(): Promise<boolean> };
  /** The project's next waiting decision as a Documents tab (blocking first), or a hint (T-INV-48, WB-26). */
  openNextDecision?(projectId: string): void;
  /** The Decision Inbox window on the project (T-INV-48, WB-26). */
  openDecisionInbox?(projectId: string): void;
  /** The Documents window (TASK-000090). */
  openDocumentsWindow?(): void;
  /** The shared Claude Code sessions source, for the statusbar (T-M10-06). */
  agentsSource?(all: boolean): Source<AgentsList>;
  /** The Claude usage snapshot, for the statusbar (T-M13-03). */
  usageSource?: Source<UsageSnapshot | null>;
  /** A project's shared Git source, for the statusbar (T-M9-05); absent in tests without one. */
  gitSource?(projectId: string): Source<GitStatus> | null;
  /** Each project's decisions, for the pending badge on its tab (T-M7-02, D-161). */
  decisions?: DecisionsStore;
  /** One notice per new pending decision and auto mode's countdown with Pause (T-M7-05, D-161, D-165). */
  decisionNotices?: DecisionNoticesStore;
  /** How the last run or this page's predecessor ended, with Copy diagnostics and the drafts offer (T-INV-16). */
  runNotice?: RunNoticeStoreApi;
  /** Claude Code asking / waiting for the user per project: tab markers and the statusbar (T-INV-19). */
  claudeWaiting?: ClaudeWaitingStore;
  /** Each project's Claude terminal hook status: the statusbar's Claude count follows it (T-INV-53). */
  claudeHooks?: ClaudeHooksStore;
  /** "Kodare X is available" from the automatic check (T-INV-27, opt-in). */
  updateNotice?: UpdateNoticeStoreApi;
  /** About's "Check for updates": asks once (T-INV-27). */
  checkUpdates?(): Promise<UpdateCheck | null>;
}

export interface AppProps {
  /** Created by the caller with persistence attached (src/state/persistence.ts). */
  store: ProjectStoreApi;
  /** Terminal activity shown as tab markers (AC-M2-24); omitted in tests without terminals. */
  activity?: ActivityStoreApi;
  /** The close questions (T-M4-06); omitted in tests that do not close. */
  closeFlow?: CloseFlowStoreApi;
  services: AppServices;
}

/** Stand-in for apps rendered without terminals: never shows a marker. */
const NO_ACTIVITY = createActivityStore();
/** The same for Claude Code's waiting markers (T-INV-19). */
const NO_WAITING = createClaudeWaiting({ isActive: () => false });
const NO_HOOKS = createClaudeHooks();

export function App({ store, services, activity = NO_ACTIVITY, closeFlow }: AppProps) {
  // Settings with no folder open (SET-06): shown in the start screen's place until closed or a folder opens.
  const [globalSettings, setGlobalSettings] = useState(false);
  // TASK-000087: the setup guide, open by itself at a first start, or from the start screen / Settings.
  const [guideOffered, setGuide] = useState(false);
  // Settings' "Setup guide…" (TASK-000087, TASK-000112).
  const guideAsked = useStore(guideRequest, (s) => s.open);
  const guide = guideOffered || guideAsked;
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
  const waitingState = useStore(services.claudeWaiting ?? NO_WAITING);
  const projects = useStore(store, (s) => s.projects);
  // Changed shortcut keys show in the tooltips at once (D-108).
  useStore(shortcutStore, (s) => s.bindings);
  const activeId = useStore(store, (s) => s.activeId);
  // A folder opened from the global settings replaces them; closing it later shows the start screen.
  const hasProjects = projects.length > 0;
  useEffect(() => {
    if (hasProjects) setGlobalSettings(false);
  }, [hasProjects]);
  const claudeHook = useStore(services.claudeHooks ?? NO_HOOKS, (s) =>
    activeId !== null ? (s.byProject[activeId] ?? null) : null,
  );
  const notices = useStore(store, (s) => s.notices);
  // TASK-000085 (DEC-000038): warnings and errors go to the strip at the top, short info notices stay the toast.
  const infoNotices = useMemo(() => notices.filter((n) => expires(n.level)), [notices]);
  const stripNotices = useMemo(() => notices.filter((n) => !expires(n.level)), [notices]);
  const [stripSlot, setStripSlot] = useState<HTMLElement | null>(null);
  // Settings' "Saved." and the like: the green toast (TASK-000085).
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
  // Unsaved documents are asked about first (F-T-M3-07-01).
  /** Resolves whether the project closed (false: kept open after the questions). */
  const closeProject = async (id: string): Promise<boolean> => {
    if (services.confirmCloseProject && !(await services.confirmCloseProject(id))) return false;
    await close(id);
    return true;
  };
  const active = projects.find((p) => p.id === activeId) ?? null;
  // Recent folders that are not open (T-INV-57, UX-03): on the start screen and in the `+` menu; whether each still
  // exists is asked of the backend when they are shown.
  const recentRoots = useStore(store, (s) => s.recent);
  const [recentExists, setRecentExists] = useState<ReadonlyMap<string, boolean>>(new Map());
  const checkRecent = useCallback(() => {
    services
      .recentProjects?.()
      .then((list) => setRecentExists(new Map(list.map((r) => [r.root, r.exists]))))
      .catch(() => undefined);
  }, [services]);
  const recent = useMemo(
    () =>
      recentFolders(
        recentRoots,
        projects.map((p) => p.root),
        recentExists,
      ),
    [recentRoots, projects, recentExists],
  );
  /** A recent folder that cannot be opened (gone meanwhile) is checked again, so the list says so. */
  const openRecent = (root: string) =>
    void store
      .getState()
      .open(root)
      .then((id) => id === null && checkRecent());
  // What the statusbar's fields open (T-INV-51, D-196).
  const workspace = useContext(WorkspaceHost);
  const statusBarActions = useMemo(
    () =>
      createStatusBarActions({
        store,
        workspace,
        openSettings: services.openSettings?.bind(services),
      }),
    [store, workspace, services],
  );
  const [about, setAbout] = useState(false);
  const [diagnostics, setDiagnostics] = useState(false);
  // Where the focus was when About opened (the ? button): it goes back there on close (F-T-M4-08-03).
  const aboutBack = useRef<HTMLElement | null>(null);
  // The quick-open palette, and where the focus returns when it closes (REQ-NAV-01).
  const [palette, setPalette] = useState<{ projectId: string; back: HTMLElement | null } | null>(
    null,
  );
  const latestActive = useRef(active);
  latestActive.current = active;
  const paletteOpen = useRef(false);
  const paletteInput = useRef<HTMLInputElement>(null);
  paletteOpen.current = palette !== null;
  // The palette belongs to one project: switching or closing it closes the palette (F-T-M3-12-07).
  useEffect(() => {
    setPalette((p) => (p && p.projectId !== activeId ? null : p));
  }, [activeId]);

  // A pointer click outside text fields, documents and keyboard-driven lists gives the typing focus back to the
  // terminal that had it last (T-UX-01, D-194).
  useEffect(
    () =>
      installFocusReturn({
        activeProjectId: () => store.getState().activeId,
        blocked: () => paletteOpen.current || modalOpen(),
      }),
    [store],
  );
  // Each panel gets back what last had the focus in it (F6, T-INV-56).
  useEffect(() => installPanelFocusMemory(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A field that records a new shortcut gets the keys itself (Settings, D-108).
      if (e.target instanceof Element && e.target.closest("[data-shortcut-capture]")) return;
      // Alt+1 … Alt+9 select a project tab (D-104): taken from the terminals too; not behind the palette or a dialog.
      const slot = projectSlot(e);
      if (slot !== null) {
        e.preventDefault();
        e.stopPropagation();
        if (paletteOpen.current || modalOpen()) return;
        const target = store.getState().projects[slot];
        if (target) store.getState().activate(target.id);
        return;
      }
      const action = matchShortcut(e);
      if (!action) return;
      // Ctrl+N in a terminal is the shell's (next history line; DEC-000015 `ctrl_pn`): the key goes on to xterm.
      if (TERMINAL_KEEPS.has(action) && inTerminal(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      // While the palette is open it owns the keyboard: Ctrl+P returns to its field, other shortcuts wait.
      if (paletteOpen.current) {
        if (action === "quickOpen") paletteInput.current?.focus();
        return;
      }
      // Not over a modal dialog (save, close questions): anything but the window's own size, its zoom and the terminal
      // font would act behind it, or hide the dialog's panel while a close waits for it (F-M3-T-06, F-T-M4-06-07).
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
        const project = latestActive.current;
        if (project && services.quickOpen && !e.repeat) {
          setPalette(
            (p) =>
              p ?? {
                projectId: project.id,
                back: document.activeElement instanceof HTMLElement ? document.activeElement : null,
              },
          );
        }
        return;
      }
      void run(action, e.repeat);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [run, services, store]);

  const closePalette = () => {
    // Back where the focus was; an element gone meanwhile leaves it on the page.
    if (palette?.back?.isConnected) palette.back.focus();
    setPalette(null);
  };

  return (
    <div id="app-root" className="app">
      <NoticeStrip notices={stripNotices} onDismiss={dismissNotice} projectSlot={setStripSlot}>
        {services.runNotice && (
          <RunNoticeCard
            notice={services.runNotice}
            onDiagnostics={services.diagnostics ? () => setDiagnostics(true) : undefined}
          />
        )}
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
                  // Back on the start screen, the focus goes to its Settings button.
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
      {palette && services.quickOpen && (
        <QuickOpen
          projectId={palette.projectId}
          inputRef={paletteInput}
          source={services.quickOpen}
          onClose={closePalette}
          commands={{
            list: () => paletteCommands(),
            // Run where the focus was before the palette (Zoom acts on the focused terminal, F6 moves on from there).
            run: (action) => {
              closePalette();
              void run(action);
            },
          }}
          onChoose={(path, line) => {
            setPalette(null);
            services.quickOpen!.choose(palette.projectId, path, line);
          }}
        />
      )}
      <ProjectTabs
        activity={(id) => projectActivity(activityState, id)}
        claudeWaiting={(id) => markerOf(waitingState, id, activeId)}
        decisions={services.decisions}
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
        onCopyPath={
          services.copyText
            ? (root) =>
                void services.copyText!(root).catch((e) =>
                  store.getState().notify(`Could not copy the path: ${toIpcError(e).message}`),
                )
            : undefined
        }
        onToggleExplorer={() => void run("toggleExplorer")}
        onToggleDocuments={() => void run("toggleDocuments")}
        onAbout={() => {
          aboutBack.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setAbout(true);
        }}
      />
      {/* A field that throws leaves one line with Reload in the statusbar's place (T-INV-08). */}
      <ErrorBoundary area="The statusbar" look="line" className="statusbar">
        <StatusBar
          git={activeId !== null ? (services.gitSource?.(activeId) ?? null) : null}
          agents={services.agentsSource?.(false) ?? null}
          usage={services.usageSource ?? null}
          projectId={activeId}
          claudeHook={claudeHook}
          claudeWaiting={backgroundWaiting(waitingState, projects, activeId).map((w) => ({
            id: w.project.id,
            name: w.project.name,
            kind: w.kind,
          }))}
          // Without a project, Settings has nowhere to open: the usage field is text then.
          actions={
            activeId !== null ? statusBarActions : { showProject: statusBarActions.showProject }
          }
        />
      </ErrorBoundary>
      {about && (
        <AboutDialog
          openUrl={services.openUrl}
          onDiagnostics={services.diagnostics ? () => setDiagnostics(true) : undefined}
          checkUpdates={services.checkUpdates}
          onClose={() => {
            setAbout(false);
            const back = aboutBack.current;
            aboutBack.current = null;
            focusAfterDialog(() => back);
          }}
        />
      )}
      {diagnostics && services.diagnostics && (
        <DiagnosticsDialog services={services.diagnostics} onClose={() => setDiagnostics(false)} />
      )}
      {/* The everyday notices at the bottom right (the user, 2026-12-02): short info, a new version and the decision
          notices; the strip at the top is for trust and the rare, important ones. */}
      <Notices
        notices={infoNotices}
        onDismiss={dismissNotice}
        onDismissAll={() => {
          for (const n of infoNotices) dismissNotice(n.id);
        }}
      >
        {services.updateNotice && (
          <UpdateNoticeCard notice={services.updateNotice} openUrl={services.openUrl} />
        )}
        {services.decisionNotices && (
          <DecisionNotices
            notices={services.decisionNotices}
            activeId={activeId}
            projectName={(id) => projects.find((p) => p.id === id)?.name ?? null}
          />
        )}
      </Notices>
      {guide && services.guide && (
        <SetupGuide
          services={services.guide}
          onClose={() => {
            setGuide(false);
            clearGuideRequest();
          }}
          onOpenFolder={() => void run("openFolder")}
        />
      )}
      {closeFlow && <CloseDialog flow={closeFlow} />}
    </div>
  );
}

/** Whether a key press on `target` happens in a terminal pane (its xterm, header or find bar). */
function inTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-terminal-role]") !== null;
}

/** The terminal pane that has keyboard focus in the given project, if any. */
function focusedTerminal(projectId: string): TerminalRole | null {
  const el = document.activeElement?.closest<HTMLElement>("[data-terminal-role]");
  if (!el || el.closest<HTMLElement>("[data-project-id]")?.dataset.projectId !== projectId)
    return null;
  const role = el.dataset.terminalRole;
  return role === "claude" || role === "personal" ? role : null;
}

/**
 * Shortcut and control actions. Key repeat only applies to project switching; the folder picker is never opened
 * twice at once; fullscreen toggles run one after another (each reads the current state).
 */
export function createActions(
  store: ProjectStoreApi,
  services: AppServices,
  /** Ctrl+, with no folder open (SET-06): the global settings in the start screen's place. */
  showGlobalSettings?: () => void,
) {
  let picking = false;
  let fullscreen: Promise<void> = Promise.resolve();

  return async function run(action: ShortcutAction, repeat = false): Promise<void> {
    if (repeat && action !== "previousProject" && action !== "nextProject") return;
    const s = store.getState();
    const active = activeProject(s);
    if (isDocumentAction(action)) {
      if (active) services.documentCommand?.(active.id, action);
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
          .catch((e) => s.notify(`Could not toggle fullscreen: ${toIpcError(e).message}`));
        return fullscreen;
      case "fontBigger":
        return services.adjustFontSize(1);
      case "fontSmaller":
        return services.adjustFontSize(-1);
      case "fontReset":
        return services.adjustFontSize(0);
      case "zoomIn":
        return services.adjustZoom?.(1);
      case "zoomOut":
        return services.adjustZoom?.(-1);
      case "zoomReset":
        return services.adjustZoom?.(0);
      case "previousProject":
        return s.switchRelative(-1);
      case "nextProject":
        return s.switchRelative(1);
      case "openSettings":
        // With no folder open there are no Documents: the global settings instead (SET-06).
        if (s.projects.length === 0 && services.globalSettings) return showGlobalSettings?.();
        if (!active || !services.openSettings) return;
        return services.openSettings(active.id);
      case "nextDecision":
        if (!active || !services.openNextDecision) return;
        return services.openNextDecision(active.id);
      case "decisionInbox":
        if (!active || !services.openDecisionInbox) return;
        return services.openDecisionInbox(active.id);
      case "documentsWindow":
        return services.openDocumentsWindow?.();
      case "newDocument":
        if (!active || !services.newDocument) return;
        s.updateLayout(active.id, (l) =>
          l.documentsVisible ? l : { ...l, documentsVisible: true },
        );
        return services.newDocument(active.id);
      case "toggleExplorer":
      case "toggleDocuments": {
        if (!active) return;
        const panel = action === "toggleExplorer" ? "explorer" : "documents";
        // Hiding the panel that has the focus would drop it on the page: it goes to a terminal (UX-01).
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
        // Shown first when hidden; focused once it has rendered.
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
      case "searchInFiles": {
        // The Explorer's "Search in files" field gets the focus (UX-14): the Explorer and its Files tab are shown
        // first, so the field is rendered.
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
        // The terminal of the active project gets the typing focus (T-UX-01, D-194; T-INV-56); the other terminal,
        // zoomed, is restored first, so this one is visible.
        if (!active) return;
        const role: TerminalRole = action === "focusClaude" ? "claude" : "personal";
        const other: TerminalRole = role === "claude" ? "personal" : "claude";
        const zoomedOther = active.state.layout.zoomedTerminal === other;
        if (zoomedOther) s.updateLayout(active.id, (l) => toggleZoom(l, other));
        if (!zoomedOther) focusTerminal(active.id, role);
        else setTimeout(() => focusTerminal(active.id, role), 0);
        return;
      }
      case "zoomTerminal": {
        if (!active) return;
        // Zooms the focused pane; with no pane focused, a zoomed pane is restored.
        const role = focusedTerminal(active.id) ?? active.state.layout.zoomedTerminal;
        if (role) s.updateLayout(active.id, (l) => toggleZoom(l, role));
        return;
      }
    }
  };
}
