// Application shell: project views, bottom bar, notices and global shortcuts.
import { StatusBar } from "./ui/StatusBar";
import type { Source } from "./state/sources";
import type { AgentsList, UsageSnapshot, GitStatus } from "./ipc/types";
import type { DecisionsStore } from "./state/decisions";
import type { DecisionNoticesStore } from "./state/decisionNotices";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import logoUrl from "../assets/brand/kodare-paths.svg";
import { toIpcError } from "./ipc/errors";
import { createActivityStore, projectActivity, type ActivityStoreApi } from "./state/activity";
import { toggleDocuments, toggleExplorer, toggleZoom, type TerminalRole } from "./state/layout";
import type { ProjectStoreApi } from "./state/projectStore";
import { activeProject } from "./state/projects";
import { Notices } from "./ui/Notices";
import { DecisionNotices } from "./ui/DecisionNotices";
import { ProjectTabs } from "./ui/ProjectTabs";
import { ProjectView } from "./ui/ProjectView";
import { focusAfterDialog, modalOpen } from "./ui/Dialog";
import { AboutDialog } from "./ui/AboutDialog";
import { DiagnosticsDialog, type DiagnosticsServices } from "./ui/DiagnosticsDialog";
import { CloseDialog } from "./ui/CloseDialog";
import type { CloseFlowStoreApi } from "./state/closeFlow";
import { QuickOpen, type QuickOpenSource } from "./ui/QuickOpen";
import {
  matchShortcut,
  projectSlot,
  shortcutLabel,
  shortcutStore,
  type ShortcutAction,
} from "./ui/shortcuts";

/** Native services the shell needs; injected so it can be tested without Tauri. */
export interface AppServices {
  /** Native directory picker; null when cancelled. */
  pickDirectory(): Promise<string | null>;
  toggleFullscreen(): Promise<void>;
  /** Terminal font size for all terminals: +1, -1 or back to the default (REQ-TERM-14). */
  adjustFontSize(step: 1 | -1 | 0): void;
  /** A new untitled document in the project's Documents (REQ-DOC-14); absent without Documents. */
  newDocument?(projectId: string): void;
  /** Before a project closes: asks about its unsaved documents; false keeps it open. */
  confirmCloseProject?(projectId: string): Promise<boolean>;
  /** Ctrl+P (REQ-NAV-01..04): the files to choose from, and opening the chosen one at a line, revealed. */
  quickOpen?: QuickOpenSource & {
    choose(projectId: string, path: string, line: number | null): void;
  };
  /** "Copy diagnostics" in About Kodare (REQ-DIAG-01); absent in tests without it. */
  diagnostics?: DiagnosticsServices;
  /** Opens a web address in the system browser (the link in About Kodare). */
  openUrl?(url: string): Promise<void>;
  /** Opens the Settings view as a Documents tab of the project (REQ-SET-01, T-M9-06). */
  openSettings?(projectId: string): void;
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

export function App({ store, services, activity = NO_ACTIVITY, closeFlow }: AppProps) {
  const [run] = useState(() => createActions(store, services));
  const activityState = useStore(activity);
  const projects = useStore(store, (s) => s.projects);
  // Changed shortcut keys show in the tooltips at once (D-108).
  useStore(shortcutStore, (s) => s.bindings);
  const activeId = useStore(store, (s) => s.activeId);
  const notices = useStore(store, (s) => s.notices);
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
      e.preventDefault();
      e.stopPropagation();
      // While the palette is open it owns the keyboard: Ctrl+P returns to its field, other shortcuts wait.
      if (paletteOpen.current) {
        if (action === "quickOpen") paletteInput.current?.focus();
        return;
      }
      // Not over a modal dialog (save, close questions): anything but the window's own size and the terminal font
      // would act behind it, or hide the dialog's panel while a close waits for it (F-M3-T-06, F-T-M4-06-07).
      const modal = modalOpen();
      const overModal =
        action === "toggleFullscreen" ||
        action === "fontBigger" ||
        action === "fontSmaller" ||
        action === "fontReset";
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
        {projects.length === 0 && (
          <div className="empty">
            <img className="empty__logo" src={logoUrl} alt="" width={48} height={48} />
            <p className="empty__text">No folder is open.</p>
            <button type="button" className="empty__open" onClick={() => void run("openFolder")}>
              Open folder
            </button>
            <p className="empty__hint">{shortcutLabel("openFolder")}</p>
          </div>
        )}
      </div>
      {palette && services.quickOpen && (
        <QuickOpen
          projectId={palette.projectId}
          inputRef={paletteInput}
          source={services.quickOpen}
          onClose={closePalette}
          onChoose={(path, line) => {
            setPalette(null);
            services.quickOpen!.choose(palette.projectId, path, line);
          }}
        />
      )}
      <ProjectTabs
        activity={(id) => projectActivity(activityState, id)}
        decisions={services.decisions}
        projects={projects}
        activeId={activeId}
        explorerVisible={active ? active.state.layout.explorerVisible : null}
        documentsVisible={active ? active.state.layout.documentsVisible : null}
        onActivate={activate}
        onClose={(id) => closeProject(id)}
        onOpen={() => void run("openFolder")}
        onToggleExplorer={() => void run("toggleExplorer")}
        onToggleDocuments={() => void run("toggleDocuments")}
        onAbout={() => {
          aboutBack.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setAbout(true);
        }}
      />
      <StatusBar
        git={activeId !== null ? (services.gitSource?.(activeId) ?? null) : null}
        agents={services.agentsSource?.(false) ?? null}
        usage={services.usageSource ?? null}
        projectId={activeId}
      />
      {about && (
        <AboutDialog
          openUrl={services.openUrl}
          onDiagnostics={services.diagnostics ? () => setDiagnostics(true) : undefined}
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
      <Notices notices={notices} onDismiss={dismissNotice}>
        {services.decisionNotices && (
          <DecisionNotices
            notices={services.decisionNotices}
            activeId={activeId}
            projectName={(id) => projects.find((p) => p.id === id)?.name ?? null}
          />
        )}
      </Notices>
      {closeFlow && <CloseDialog flow={closeFlow} />}
    </div>
  );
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
export function createActions(store: ProjectStoreApi, services: AppServices) {
  let picking = false;
  let fullscreen: Promise<void> = Promise.resolve();

  return async function run(action: ShortcutAction, repeat = false): Promise<void> {
    if (repeat && action !== "previousProject" && action !== "nextProject") return;
    const s = store.getState();
    const active = activeProject(s);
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
      case "previousProject":
        return s.switchRelative(-1);
      case "nextProject":
        return s.switchRelative(1);
      case "openSettings":
        if (!active || !services.openSettings) return;
        return services.openSettings(active.id);
      case "newDocument":
        if (!active || !services.newDocument) return;
        s.updateLayout(active.id, (l) =>
          l.documentsVisible ? l : { ...l, documentsVisible: true },
        );
        return services.newDocument(active.id);
      case "toggleExplorer":
        return active ? s.updateLayout(active.id, toggleExplorer) : undefined;
      case "toggleDocuments":
        return active ? s.updateLayout(active.id, toggleDocuments) : undefined;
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
