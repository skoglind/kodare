// Bottom bar: panel toggles and one tab per open project with a `+` control (AC-M1-02, AC-M1-07, AC-M1-08).
// Tabs carry terminal activity markers: a running job and unseen output in a background project (AC-M2-24).
// Tabs are plain buttons marked with aria-current (a tab with its own close button does not fit the ARIA tab
// pattern); keyboard-operable splitters are deferred (F-T-M1-06-07).
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ProjectActivity } from "../state/activity";
import type { OpenProject } from "../state/projects";
import type { DecisionsStore } from "../state/decisions";
import { DecisionBadge, pendingOf } from "../widgets/decisions/DecisionBadge";
import { projectSlotLabel, shortcutLabel } from "./shortcuts";

export interface ProjectTabsProps {
  projects: OpenProject[];
  activeId: string | null;
  explorerVisible: boolean | null;
  documentsVisible: boolean | null;
  onActivate(id: string): void;
  /** Resolves whether the project closed (false: kept open after the user's answer). */
  onClose(id: string): void | Promise<boolean>;
  onOpen(): void;
  onToggleExplorer(): void;
  onToggleDocuments(): void;
  /** Opens About Kodare (version, third-party licences, T-M4-08); no button without it. */
  onAbout?(): void;
  /** Terminal activity markers per project (AC-M2-24); none when absent. */
  activity?: (projectId: string) => ProjectActivity;
  /** Each project's pending decisions as a badge on its tab (T-M7-02, D-161); none when absent. */
  decisions?: DecisionsStore;
}

const NO_SUBSCRIBE = () => () => undefined;

export function ProjectTabs(p: ProjectTabsProps) {
  const nav = useRef<HTMLElement>(null);
  /** The project whose close button was used, until it is gone or its close was cancelled. */
  const refocus = useRef<string | null>(null);
  // The projects with decisions waiting ("\nid\n…"; a string, so a store update re-renders only when it changes):
  // their tab is described by the badge too.
  const waitingIds = useSyncExternalStore(p.decisions?.subscribe ?? NO_SUBSCRIBE, () => {
    const s = p.decisions?.getState();
    if (!s) return "";
    const ids = p.projects.filter((q) => pendingOf(s, q.id).pending > 0).map((q) => q.id);
    return ids.length > 0 ? `\n${ids.join("\n\n")}\n` : "";
  });

  // After closing a tab with its button, keep keyboard focus in the bar: on the new active tab, else on `+`. Only once
  // the project is gone: while its close questions are open (and their save dialogs), the focus is theirs (T-M4-06).
  useEffect(() => {
    const closing = refocus.current;
    if (closing === null || p.projects.some((q) => q.id === closing)) return;
    refocus.current = null;
    const target =
      nav.current?.querySelector<HTMLElement>(`[data-project-tab="${p.activeId}"]`) ??
      nav.current?.querySelector<HTMLElement>(".tabs__add");
    target?.focus();
  }, [p.activeId, p.projects]);

  return (
    <nav ref={nav} className="bottombar" aria-label="Projects">
      <PanelToggle
        label="Explorer"
        pressed={p.explorerVisible}
        shortcut={shortcutLabel("toggleExplorer")}
        onClick={p.onToggleExplorer}
      />
      <div className="tabs">
        {p.projects.map((project, index) => {
          const active = project.id === p.activeId;
          // Alt+1 … Alt+9 select the first nine tabs (D-104); the number is shown on the tab.
          const slot = projectSlotLabel(index);
          const marks = p.activity?.(project.id);
          // The markers describe the tab button (its name stays the project name, F-T-M2-07-05).
          const busyId = `tab-busy-${project.id}`;
          const unseenId = `tab-unseen-${project.id}`;
          const decisionsId = `tab-decisions-${project.id}`;
          const waiting = waitingIds.includes(`\n${project.id}\n`);
          const describedBy =
            [marks?.busy && busyId, marks?.unseen && unseenId, waiting && decisionsId]
              .filter(Boolean)
              .join(" ") || undefined;
          return (
            <div key={project.id} className={`tab${active ? " tab--active" : ""}`}>
              {marks?.busy && (
                <span
                  id={busyId}
                  className="tab__marker tab__marker--busy"
                  role="img"
                  aria-label={`A command is running in ${project.name}`}
                  title="A command is running"
                />
              )}
              {marks?.unseen && (
                <span
                  id={unseenId}
                  className="tab__marker tab__marker--unseen"
                  role="img"
                  aria-label={`New output in ${project.name}`}
                  title="New output"
                />
              )}
              <button
                type="button"
                className="tab__label"
                aria-current={active ? "true" : undefined}
                aria-describedby={describedBy}
                title={project.root}
                aria-keyshortcuts={slot ?? undefined}
                // The number is drawn by CSS (::before), so the tab's name stays the project's (F-T-M2-07-05).
                data-slot={slot ? index + 1 : undefined}
                data-project-tab={project.id}
                onClick={() => p.onActivate(project.id)}
              >
                {project.name}
              </button>
              {p.decisions && (
                <DecisionBadge
                  decisions={p.decisions}
                  projectId={project.id}
                  id={decisionsId}
                  className="tab__decisions"
                />
              )}
              <button
                type="button"
                className="tab__close"
                aria-label={`Close ${project.name}`}
                title={`Close ${project.name}`}
                onClick={() => {
                  const id = project.id;
                  refocus.current = id;
                  void Promise.resolve(p.onClose(id)).then((closed) => {
                    // Kept open (Cancel): nothing to refocus later.
                    if (closed === false && refocus.current === id) refocus.current = null;
                  });
                }}
              >
                ×
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="tabs__add"
          aria-label="Open folder"
          title={`Open folder (${shortcutLabel("openFolder")})`}
          onClick={p.onOpen}
        >
          +
        </button>
      </div>
      <PanelToggle
        label="Documents"
        pressed={p.documentsVisible}
        shortcut={shortcutLabel("toggleDocuments")}
        onClick={p.onToggleDocuments}
      />
      {p.onAbout && (
        <button
          type="button"
          className="bottombar__toggle"
          aria-label="About Kodare"
          title="About Kodare"
          onClick={p.onAbout}
        >
          ?
        </button>
      )}
    </nav>
  );
}

function PanelToggle(props: {
  label: string;
  pressed: boolean | null;
  shortcut: string;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className="bottombar__toggle"
      aria-pressed={props.pressed ?? false}
      disabled={props.pressed === null}
      title={`${props.pressed ? "Hide" : "Show"} ${props.label} (${props.shortcut})`}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}
