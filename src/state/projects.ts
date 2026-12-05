// Open projects (bottom tabs): pure transitions for REQ-PRJ-01..04 (AC-M1-09..12).
import type { OpenResult, ProjectState } from "../ipc/types";
import type { Layout, TerminalRole } from "./layout";

export interface OpenProject {
  /** Session id from the backend. */
  id: string;
  /** Canonical root; shown as the tab tooltip. */
  root: string;
  /** Root folder name; the tab label. */
  name: string;
  projectId: string;
  /** False when `.kodare/` cannot be written; state is then kept in memory only. */
  persistent: boolean;
  state: ProjectState;
}

export interface ProjectsModel {
  /** Tab order. */
  projects: OpenProject[];
  activeId: string | null;
}

export const EMPTY_PROJECTS: ProjectsModel = { projects: [], activeId: null };

/**
 * Adds a project returned by `project_open` and activates it. When the backend reports the root as already open
 * (same canonical path, AC-M1-09) the existing tab is activated instead; no duplicate is created.
 */
export function addOpened(m: ProjectsModel, r: OpenResult): ProjectsModel {
  if (m.projects.some((p) => p.id === r.id)) return { ...m, activeId: r.id };
  if (r.alreadyOpen || r.state === null) {
    // Backend knows a project the frontend does not (should not happen); nothing to show for it.
    return m;
  }
  const project: OpenProject = {
    id: r.id,
    root: r.root,
    name: r.name,
    projectId: r.projectId,
    persistent: r.persistent,
    state: r.state,
  };
  return { projects: [...m.projects, project], activeId: r.id };
}

export function activate(m: ProjectsModel, id: string): ProjectsModel {
  return m.projects.some((p) => p.id === id) ? { ...m, activeId: id } : m;
}

/** Activates the previous (-1) or next (+1) project, wrapping around (AC-M1-11). */
export function switchRelative(m: ProjectsModel, delta: -1 | 1): ProjectsModel {
  const n = m.projects.length;
  if (n === 0) return m;
  const i = m.projects.findIndex((p) => p.id === m.activeId);
  const next = m.projects[i < 0 ? 0 : (i + delta + n) % n];
  return next ? { ...m, activeId: next.id } : m;
}

/** Moves a project's tab one place left (-1) or right (+1); at either end nothing changes (T-INV-57, UX-16). */
export function move(m: ProjectsModel, id: string, delta: -1 | 1): ProjectsModel {
  const i = m.projects.findIndex((p) => p.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= m.projects.length) return m;
  const projects = [...m.projects];
  [projects[i], projects[j]] = [projects[j]!, projects[i]!];
  return { ...m, projects };
}

/** The folder names of a path, without empty parts (`/a/b/` → `a`, `b`). */
const segments = (path: string) => path.split("/").filter((s) => s !== "");

/**
 * A hint per project whose folder name another open project shares (T-INV-57, UX-16): its parent folders, as few as
 * tell the clashing ones apart (`work` for `/home/u/work/app` beside `/home/u/play/app`; `a/x` for `/a/x/app` beside
 * `/b/x/app`). Projects with a name of their own get none.
 */
export function nameHints(
  projects: readonly Pick<OpenProject, "id" | "name" | "root">[],
): Map<string, string> {
  const hints = new Map<string, string>();
  const byName = new Map<string, Pick<OpenProject, "id" | "name" | "root">[]>();
  for (const p of projects) byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const parents = group.map((p) => segments(p.root).slice(0, -1));
    const longest = Math.max(...parents.map((s) => s.length));
    for (let depth = 1; depth <= Math.max(1, longest); depth++) {
      const tails = parents.map((s) => s.slice(-depth).join("/"));
      if (new Set(tails).size === tails.length || depth >= longest) {
        group.forEach((p, i) => hints.set(p.id, tails[i] || "/"));
        break;
      }
    }
  }
  return hints;
}

/**
 * Removes a project. Closing the active tab activates its right neighbour, or the left one when it was last;
 * closing the last project leaves no active project (empty state, AC-M1-12).
 */
export function remove(m: ProjectsModel, id: string): ProjectsModel {
  const i = m.projects.findIndex((p) => p.id === id);
  if (i < 0) return m;
  const projects = m.projects.filter((p) => p.id !== id);
  if (m.activeId !== id) return { projects, activeId: m.activeId };
  const neighbour = projects[Math.min(i, projects.length - 1)];
  return { projects, activeId: neighbour?.id ?? null };
}

/** Replaces one project's state; other projects are untouched (each keeps its own layout, AC-M1-10). */
export function updateState(
  m: ProjectsModel,
  id: string,
  fn: (s: ProjectState) => ProjectState,
): ProjectsModel {
  if (!m.projects.some((p) => p.id === id)) return m;
  return {
    ...m,
    projects: m.projects.map((p) => (p.id === id ? { ...p, state: fn(p.state) } : p)),
  };
}

export function updateLayout(
  m: ProjectsModel,
  id: string,
  fn: (l: Layout) => Layout,
): ProjectsModel {
  return updateState(m, id, (s) => ({ ...s, layout: fn(s.layout) }));
}

export type ExplorerState = ProjectState["explorer"];

/** Open file tabs, the active one, mode and scroll per tab (AC-M3-27). */
export function setDocuments(
  m: ProjectsModel,
  id: string,
  documents: ProjectState["documents"],
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || JSON.stringify(project.state.documents) === JSON.stringify(documents)) return m;
  return updateState(m, id, (s) => ({ ...s, documents }));
}

/** Recently opened files for Ctrl+P (AC-M3-27). */
export function setRecents(m: ProjectsModel, id: string, recents: string[]): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || JSON.stringify(project.state.quickOpen.recents) === JSON.stringify(recents)) {
    return m;
  }
  return updateState(m, id, (s) => ({ ...s, quickOpen: { ...s.quickOpen, recents } }));
}

/** The left panel's tabs (REQ-WS-01). */
/** Files, Workspace, or a widget with a tab of its own (F14-04; Tasks T-TASK-d, Decisions TASK-000052). */
export type LeftTab =
  "files" | "workspace" | "tasks" | "decisions" | "activity" | "jira" | "changelog";
const LEFT_TABS: readonly string[] = [
  "files",
  "workspace",
  "tasks",
  "decisions",
  "activity",
  "jira",
  "changelog",
];
/** The saved tab; anything unknown (an edited project.json) is Files. */
export const leftTabOf = (s: ProjectState): LeftTab =>
  LEFT_TABS.includes(s.workspace?.tab ?? "") ? (s.workspace!.tab as LeftTab) : "files";

/** Selects the left panel's tab (saved per project, AC-M9-04). */
export function setLeftTab(m: ProjectsModel, id: string, tab: LeftTab): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || leftTabOf(project.state) === tab) return m;
  return updateState(m, id, (s) => ({ ...s, workspace: { ...workspaceOf(s), tab } }));
}

/** Collapses or expands widget `widget` (saved per project, REQ-WS-02). */
export function setWidgetCollapsed(
  m: ProjectsModel,
  id: string,
  widget: string,
  collapsed: boolean,
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project) return m;
  const ws = workspaceOf(project.state);
  if (ws.collapsed.includes(widget) === collapsed) return m;
  const list = collapsed ? [...ws.collapsed, widget] : ws.collapsed.filter((w) => w !== widget);
  return updateState(m, id, (s) => ({ ...s, workspace: { ...ws, collapsed: list } }));
}

/** The Activity widget's source choice (saved per project, T-INV-54, WB-17); null: all (the key is left out). */
export function setActivityShown(
  m: ProjectsModel,
  id: string,
  shown: string | null,
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project) return m;
  const ws = workspaceOf(project.state);
  if ((ws.activityShown ?? null) === shown) return m;
  const { activityShown: _old, ...rest } = ws;
  const next = shown === null ? rest : { ...rest, activityShown: shown };
  return updateState(m, id, (s) => ({ ...s, workspace: next }));
}

/** The Settings tabs whose Advanced group may be open (TASK-000112). */
export type SettingsAdvancedTab = "global" | "project";

/** The Settings tabs whose Advanced group is open (saved per project, TASK-000112); unknown ids are left out. */
export const settingsAdvancedOf = (s: ProjectState): SettingsAdvancedTab[] =>
  (s.settingsView?.advanced ?? []).filter(
    (t): t is SettingsAdvancedTab => t === "global" || t === "project",
  );

/** Opens or closes the Advanced group of Settings tab `tab` (saved per project, TASK-000112); none open: the key is
 * left out. */
export function setSettingsAdvanced(
  m: ProjectsModel,
  id: string,
  tab: SettingsAdvancedTab,
  open: boolean,
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project) return m;
  const now = settingsAdvancedOf(project.state);
  if (now.includes(tab) === open) return m;
  const advanced = open ? [...now, tab] : now.filter((t) => t !== tab);
  return updateState(m, id, (s) => {
    const { settingsView: _old, ...rest } = s;
    return advanced.length === 0 ? rest : { ...rest, settingsView: { advanced } };
  });
}

const workspaceOf = (s: ProjectState): ProjectState["workspace"] =>
  s.workspace ?? { tab: "files", collapsed: [] };

/** Expanded directories and the "Show excluded" toggle, saved to project.json (REQ-PER-02). */
export function updateExplorer(
  m: ProjectsModel,
  id: string,
  fn: (e: ExplorerState) => ExplorerState,
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project) return m;
  const next = fn(project.state.explorer);
  if (next === project.state.explorer) return m;
  return updateState(m, id, (s) => ({ ...s, explorer: next }));
}

/**
 * Records a terminal's working directory (relative to the root) in the project state, so it is saved to
 * project.json and the next session starts there (REQ-TERM-11, AC-M2-25). An unchanged directory keeps the model.
 */
export function setTerminalCwd(
  m: ProjectsModel,
  id: string,
  role: TerminalRole,
  cwd: string,
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || project.state.terminals[role].cwd === cwd) return m;
  return updateState(m, id, (s) => ({
    ...s,
    terminals: { ...s.terminals, [role]: { ...s.terminals[role], cwd } },
  }));
}

export function activeProject(m: ProjectsModel): OpenProject | null {
  return m.projects.find((p) => p.id === m.activeId) ?? null;
}
