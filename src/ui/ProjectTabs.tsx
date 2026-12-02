// Bottom bar: panel toggles and one tab per open project with a `+` control (AC-M1-02, AC-M1-07, AC-M1-08).
// Tabs carry terminal activity markers: a running job and unseen output in a background project (AC-M2-24), and
// Claude Code asking or waiting for the user there (T-INV-19, WB-01).
// Tabs are plain buttons marked with aria-current (a tab with its own close button does not fit the ARIA tab
// pattern); keyboard-operable splitters are deferred (F-T-M1-06-07).
// T-INV-57 (UX-16, UX-03): two projects with the same folder name show their parent folders; a middle click closes a
// tab; a tab menu (right click, the context menu key or Shift+F10) closes, closes the others, moves the tab or copies
// its path; with recent folders that are not open, `+` is a menu of them under "Open folder…". Many tabs scroll with a
// thin scrollbar of their own (WebKitGTK's overlay one covered them) and the wheel, the active one kept in view.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ProjectActivity } from "../state/activity";
import { markerLabel, markerTitle, type WaitingKind } from "../state/claudeWaiting";
import { nameHints, type OpenProject } from "../state/projects";
import type { DecisionsStore } from "../state/decisions";
import type { RecentFolder } from "../state/recentFolders";
import { DecisionBadge, pendingOf } from "../widgets/decisions/DecisionBadge";
import { ContextMenu, type MenuItem } from "./ContextMenu";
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
  /** Claude Code asking / waiting for the user in a background project, not yet seen (T-INV-19); none when absent. */
  claudeWaiting?: (projectId: string) => WaitingKind | null;
  /** Each project's pending decisions as a badge on its tab (T-M7-02, D-161); none when absent. */
  decisions?: DecisionsStore;
  /** Recent folders not open now (T-INV-57): with any, `+` opens a menu of them; without, it opens the picker. */
  recent?: readonly RecentFolder[];
  onOpenRecent?(root: string): void;
  /** The `+` menu opened: the recent folders are checked again. */
  onRecentMenu?(): void;
  /** Moves a tab one place (the tab menu's Move left / Move right); no such items without it. */
  onMove?(id: string, delta: -1 | 1): void;
  /** Copies a project's folder path (the tab menu's Copy path); no such item without it. */
  onCopyPath?(root: string): void;
}

type Menu =
  { kind: "tab"; id: string; x: number; y: number } | { kind: "add"; x: number; y: number };

const NO_SUBSCRIBE = () => () => undefined;

export function ProjectTabs(p: ProjectTabsProps) {
  const nav = useRef<HTMLElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  /** The project whose close button was used, until it is gone or its close was cancelled. */
  const refocus = useRef<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const hints = useMemo(() => nameHints(p.projects), [p.projects]);
  /** The tab's name with its parent folders when another open project has the same name ("app — work"). */
  const labelOf = (project: OpenProject) => {
    const hint = hints.get(project.id);
    return hint ? `${project.name} — ${hint}` : project.name;
  };

  // The active tab stays in view in an overflowing bar (Alt+N, a project opened from the command line).
  useEffect(() => {
    if (p.activeId === null) return;
    nav.current
      ?.querySelector<HTMLElement>(`[data-project-tab="${CSS.escape(p.activeId)}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [p.activeId, p.projects.length]);

  // A vertical wheel scrolls an overflowing bar sideways (a mouse has no horizontal wheel). Not passive: the page
  // itself must not scroll.
  useEffect(() => {
    const el = tabs.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (el.scrollWidth <= el.clientWidth) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const closeTab = (id: string) => {
    refocus.current = id;
    void Promise.resolve(p.onClose(id)).then((closed) => {
      // Kept open (Cancel): nothing to refocus later.
      if (closed === false && refocus.current === id) refocus.current = null;
    });
  };
  /** Closes the other projects one after another (each may ask about its unsaved documents; Cancel stops). */
  const closeOthers = async (id: string) => {
    for (const other of p.projects.filter((q) => q.id !== id)) {
      if ((await p.onClose(other.id)) === false) return;
    }
  };
  const tabButton = (id: string) =>
    nav.current?.querySelector<HTMLElement>(`[data-project-tab="${CSS.escape(id)}"]`) ?? null;
  const addButton = () => nav.current?.querySelector<HTMLElement>(".tabs__add") ?? null;
  /** The menu closed (Escape, a choice, a click outside): the focus, if it was in the menu, goes back where it opened. */
  const closeMenu = () => {
    const opened = menu;
    setMenu(null);
    const focused = document.activeElement;
    const inMenu = focused instanceof Element && focused.closest(".menu") !== null;
    if (!opened || !(inMenu || focused === null || focused === document.body)) return;
    (opened.kind === "tab" ? tabButton(opened.id) : addButton())?.focus();
  };
  const openTabMenu = (id: string, x: number, y: number) => setMenu({ kind: "tab", id, x, y });
  /** `+` is a menu while there are recent folders to offer. */
  const recentMenu = (p.recent?.length ?? 0) > 0 && p.onOpenRecent !== undefined;
  const onAdd = (button: HTMLElement) => {
    if (!recentMenu) {
      p.onOpen();
      return;
    }
    p.onRecentMenu?.();
    const r = button.getBoundingClientRect();
    setMenu({ kind: "add", x: r.left, y: r.top });
  };

  const menuItems = (m: Menu): MenuItem[] => {
    if (m.kind === "add") {
      return [
        {
          label: "Open folder…",
          hint: shortcutLabel("openFolder") || undefined,
          onSelect: p.onOpen,
        },
        ...(p.recent ?? []).map((f) => ({
          label: `${f.name} — ${f.parent}${f.exists === false ? " (not found)" : ""}`,
          disabled: f.exists === false,
          onSelect: () => p.onOpenRecent?.(f.root),
        })),
      ];
    }
    const i = p.projects.findIndex((q) => q.id === m.id);
    const project = p.projects[i];
    if (!project) return [];
    const items: MenuItem[] = [
      { label: "Close", onSelect: () => closeTab(project.id) },
      {
        label: "Close other projects",
        disabled: p.projects.length < 2,
        onSelect: () => void closeOthers(project.id),
      },
    ];
    if (p.onMove) {
      const moveTo = (delta: -1 | 1) => () => {
        p.onMove?.(project.id, delta);
        // Reordering may take the focus off the moved button: it gets it back once rendered.
        setTimeout(() => tabButton(project.id)?.focus(), 0);
      };
      items.push(
        { label: "Move left", disabled: i === 0, onSelect: moveTo(-1) },
        { label: "Move right", disabled: i === p.projects.length - 1, onSelect: moveTo(1) },
      );
    }
    if (p.onCopyPath) {
      const copy = p.onCopyPath;
      items.push({ label: "Copy path", onSelect: () => copy(project.root) });
    }
    return items;
  };
  const menuProject = menu?.kind === "tab" ? p.projects.find((q) => q.id === menu.id) : undefined;
  // A tab closed meanwhile (from elsewhere) takes its menu with it.
  useEffect(() => {
    if (menu?.kind === "tab" && !menuProject) setMenu(null);
  }, [menu, menuProject]);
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
      <div ref={tabs} className="tabs">
        {p.projects.map((project, index) => {
          const active = project.id === p.activeId;
          // Alt+1 … Alt+9 select the first nine tabs (D-104); the number is shown on the tab.
          const slot = projectSlotLabel(index);
          const marks = p.activity?.(project.id);
          const claude = p.claudeWaiting?.(project.id) ?? null;
          // The markers describe the tab button (its name stays the project name, F-T-M2-07-05).
          const busyId = `tab-busy-${project.id}`;
          const unseenId = `tab-unseen-${project.id}`;
          const claudeId = `tab-claude-${project.id}`;
          const decisionsId = `tab-decisions-${project.id}`;
          const waiting = waitingIds.includes(`\n${project.id}\n`);
          const describedBy =
            [
              claude && claudeId,
              marks?.busy && busyId,
              marks?.unseen && unseenId,
              waiting && decisionsId,
            ]
              .filter(Boolean)
              .join(" ") || undefined;
          return (
            <div key={project.id} className={`tab${active ? " tab--active" : ""}`}>
              {claude && (
                <span
                  id={claudeId}
                  className={`tab__marker tab__marker--claude-${claude}`}
                  role="img"
                  aria-label={markerLabel(claude, project.name)}
                  title={markerTitle(claude)}
                />
              )}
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
                aria-haspopup="menu"
                title={project.root}
                aria-keyshortcuts={slot ?? undefined}
                // The number is drawn by CSS (::before), so the tab's name stays the project's (F-T-M2-07-05).
                data-slot={slot ? index + 1 : undefined}
                data-project-tab={project.id}
                onClick={() => p.onActivate(project.id)}
                // A middle click closes the tab, as on a document tab (UX-16); its press does not start autoscroll.
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) closeTab(project.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openTabMenu(project.id, e.clientX, e.clientY);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ kind: "tab", id: project.id, x: r.left, y: r.top });
                  }
                }}
              >
                {project.name}
                {hints.has(project.id) && (
                  <>
                    {" "}
                    <span className="tab__hint">— {hints.get(project.id)}</span>
                  </>
                )}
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
                aria-label={`Close ${labelOf(project)}`}
                title={`Close ${labelOf(project)}`}
                onClick={() => closeTab(project.id)}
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
          aria-haspopup={recentMenu ? "menu" : undefined}
          aria-expanded={recentMenu ? menu?.kind === "add" : undefined}
          title={
            recentMenu
              ? "Open a folder or a recent one"
              : `Open folder (${shortcutLabel("openFolder")})`
          }
          onClick={(e) => onAdd(e.currentTarget)}
        >
          +
        </button>
      </div>
      {menu && (menu.kind === "add" || menuProject) && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          above={menu.kind === "add"}
          label={menu.kind === "add" ? "Open a folder" : `Project ${labelOf(menuProject!)}`}
          heading={menu.kind === "add" ? undefined : labelOf(menuProject!)}
          items={menuItems(menu)}
          onClose={closeMenu}
        />
      )}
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
