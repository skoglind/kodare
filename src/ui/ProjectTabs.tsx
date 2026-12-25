// Plain buttons with aria-current: a tab with its own close button does not fit the ARIA tab
// pattern.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ProjectActivity } from "../state/activity";
import { pausedTitle } from "../features/claude";
import { agentOf } from "../state/agents";
import { markerLabel, markerTitle, sinceText, type WaitingMark } from "../state/claudeWaiting";
import { nameHints, type OpenProject } from "../state/projects";
import type { DecisionsStore } from "../state/decisions";
import type { RecentFolder } from "../state/recentFolders";
import { DecisionBadge, pendingOf } from "../features/decisions";
import { inReviewOf, TasksBadge, type TasksStore } from "../features/tasks";
import { ContextMenu, isMenuKey, type MenuItem } from "./ContextMenu";
import { sidewaysWheel } from "./sidewaysWheel";
import { MenuButton } from "./MenuButton";
import { projectSlotLabel, shortcutLabel } from "../state/shortcuts";

interface ProjectTabsProps {
  projects: OpenProject[];
  activeId: string | null;
  explorerVisible: boolean | null;
  documentsVisible: boolean | null;
  onActivate(id: string): void;
  /** False: kept open after the user's answer. */
  onClose(id: string): void | Promise<boolean>;
  onOpen(): void;
  onToggleExplorer(): void;
  onToggleDocuments(): void;
  onAbout?(): void;
  activity?: (projectId: string) => ProjectActivity;
  claudeWaiting?: (projectId: string) => WaitingMark | null;
  savedAt?: (projectId: string) => number | null;
  decisions?: DecisionsStore;
  tasks?: TasksStore;
  recent?: readonly RecentFolder[];
  onOpenRecent?(root: string): void;
  onRecentMenu?(): void;
  onMove?(id: string, delta: -1 | 1): void;
  onCopyPath?(root: string): void;
}

interface Menu {
  id: string;
  x: number;
  y: number;
}

/** They describe the tab button, whose name stays the project's. */
function tabMarks(
  project: Pick<OpenProject, "id" | "name">,
  claude: WaitingMark | null,
  activity: ProjectActivity | undefined,
  savedAt: number | null,
) {
  const { id, name } = project;
  const agent = agentOf(id).name;
  const mark = (kind: string, label: string, title: string, look = kind) => ({
    id: `tab-${kind}-${id}`,
    className: `tab__marker tab__marker--${look}`,
    label,
    title,
  });
  return [
    claude &&
      mark(
        "claude",
        `${markerLabel(claude.kind, agent, name)}, ${sinceText(claude)}`,
        `${markerTitle(claude.kind, agent)}, ${sinceText(claude)}`,
        `claude-${claude.kind}${claude.seen ? " tab__marker--seen" : ""}`,
      ),
    activity?.busy && mark("busy", `A command is running in ${name}`, "A command is running"),
    activity?.unseen && mark("unseen", `New output in ${name}`, "New output"),
    savedAt !== null &&
      mark("saved", `${name}: ${pausedTitle(savedAt, agent)}`, pausedTitle(savedAt, agent)),
  ].filter((m) => !!m);
}

const NO_SUBSCRIBE = () => () => undefined;

/** The projects `has` is true of, as a string: a store update then re-renders only when it changes. */
function useProjectsWith<S>(
  store: { subscribe(changed: () => void): () => void; getState(): S } | undefined,
  projects: readonly OpenProject[],
  has: (state: S, projectId: string) => boolean,
): string {
  return useSyncExternalStore(store?.subscribe ?? NO_SUBSCRIBE, () => {
    if (!store) return "";
    const s = store.getState();
    const ids = projects.filter((q) => has(s, q.id)).map((q) => q.id);
    return ids.length > 0 ? `\n${ids.join("\n\n")}\n` : "";
  });
}

export function ProjectTabs(p: ProjectTabsProps) {
  const nav = useRef<HTMLElement>(null);
  const refocus = useRef<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const hints = useMemo(() => nameHints(p.projects), [p.projects]);
  const labelOf = (project: OpenProject) => {
    const hint = hints.get(project.id);
    return hint ? `${project.name} — ${hint}` : project.name;
  };

  useEffect(() => {
    if (p.activeId === null) return;
    nav.current
      ?.querySelector<HTMLElement>(`[data-project-tab="${CSS.escape(p.activeId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [p.activeId, p.projects.length]);

  const closeTab = (id: string) => {
    refocus.current = id;
    void Promise.resolve(p.onClose(id)).then((closed) => {
      if (closed === false && refocus.current === id) refocus.current = null;
    });
  };
  /** One after another: each may ask about its unsaved documents, and Cancel stops. */
  const closeOthers = async (id: string) => {
    for (const other of p.projects.filter((q) => q.id !== id)) {
      if ((await p.onClose(other.id)) === false) return;
    }
  };
  const tabButton = (id: string) =>
    nav.current?.querySelector<HTMLElement>(`[data-project-tab="${CSS.escape(id)}"]`) ?? null;
  const openTabMenu = (id: string, x: number, y: number) => setMenu({ id, x, y });
  const recentMenu = (p.recent?.length ?? 0) > 0 && p.onOpenRecent !== undefined;
  const addItems: MenuItem[] = [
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

  const tabItems = (project: OpenProject): MenuItem[] => {
    const i = p.projects.indexOf(project);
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
        // Reordering may take the focus off the moved button.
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
  const menuProject = menu ? p.projects.find((q) => q.id === menu.id) : undefined;
  useEffect(() => {
    if (menu && !menuProject) setMenu(null);
  }, [menu, menuProject]);
  const waitingIds = useProjectsWith(
    p.decisions,
    p.projects,
    (s, id) => pendingOf(s, id).pending > 0,
  );
  const reviewIds = useProjectsWith(p.tasks, p.projects, (s, id) => inReviewOf(s, id) > 0);

  // Only once the project is gone: while its close questions are open, the focus is theirs.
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
      <div ref={sidewaysWheel} className="tabs">
        {p.projects.map((project, index) => {
          const active = project.id === p.activeId;
          const slot = projectSlotLabel(index);
          const marks = tabMarks(
            project,
            p.claudeWaiting?.(project.id) ?? null,
            p.activity?.(project.id),
            p.savedAt?.(project.id) ?? null,
          );
          const decisionsId = `tab-decisions-${project.id}`;
          const tasksId = `tab-tasks-${project.id}`;
          const among = (ids: string) => ids.includes(`\n${project.id}\n`);
          const describedBy =
            [
              ...marks.map((m) => m.id),
              ...(among(waitingIds) ? [decisionsId] : []),
              ...(among(reviewIds) ? [tasksId] : []),
            ].join(" ") || undefined;
          return (
            <div key={project.id} className={`tab${active ? " tab--active" : ""}`}>
              {marks.map((m) => (
                <span
                  key={m.id}
                  id={m.id}
                  className={m.className}
                  role="img"
                  aria-label={m.label}
                  title={m.title}
                />
              ))}
              <button
                type="button"
                className="tab__label"
                aria-current={active ? "true" : undefined}
                aria-describedby={describedBy}
                title={project.root}
                aria-keyshortcuts={slot ?? undefined}
                // Drawn by CSS (::before), so the tab's name stays the project's.
                data-slot={slot ? index + 1 : undefined}
                data-project-tab={project.id}
                onClick={() => p.onActivate(project.id)}
                // The press does not start autoscroll.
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
                  if (isMenuKey(e)) {
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ id: project.id, x: r.left, y: r.top });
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
                  className="tab__badge"
                />
              )}
              {p.tasks && (
                <TasksBadge
                  tasks={p.tasks}
                  projectId={project.id}
                  id={tasksId}
                  className="tab__badge"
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
        {recentMenu ? (
          <MenuButton
            kind="plain"
            className="tabs__add"
            aria-label="Open folder"
            title="Open folder"
            menu="Open a folder"
            above
            onOpen={p.onRecentMenu}
            items={addItems}
          >
            +
          </MenuButton>
        ) : (
          <button
            type="button"
            className="tabs__add"
            aria-label="Open folder"
            title={`Open folder (${shortcutLabel("openFolder")})`}
            onClick={p.onOpen}
          >
            +
          </button>
        )}
      </div>
      {menu && menuProject && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Project ${labelOf(menuProject)}`}
          heading={labelOf(menuProject)}
          items={tabItems(menuProject)}
          back={() => tabButton(menu.id)}
          onClose={() => setMenu(null)}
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
          title="About Kodare, keyboard shortcuts"
          data-about=""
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
