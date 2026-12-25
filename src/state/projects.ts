import type { OpenResult, ProjectState } from "../ipc/types";
import type { Layout, TerminalRole } from "./layout";
import { segments } from "./paths";

export interface OpenProject {
  /** Session id from the backend. */
  id: string;
  /** Canonical root. */
  root: string;
  name: string;
  projectId: string;
  /** False when `.kodare/` cannot be written: state is then kept in memory only. */
  persistent: boolean;
  state: ProjectState;
}

export interface ProjectsModel {
  projects: OpenProject[];
  activeId: string | null;
}

export const EMPTY_PROJECTS: ProjectsModel = { projects: [], activeId: null };

/** An already open root (same canonical path) is activated instead. */
export function addOpened(m: ProjectsModel, r: OpenResult): ProjectsModel {
  if (m.projects.some((p) => p.id === r.id)) return { ...m, activeId: r.id };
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

export function switchRelative(m: ProjectsModel, delta: -1 | 1): ProjectsModel {
  const n = m.projects.length;
  if (n === 0) return m;
  const i = m.projects.findIndex((p) => p.id === m.activeId);
  const next = m.projects[i < 0 ? 0 : (i + delta + n) % n];
  return next ? { ...m, activeId: next.id } : m;
}

export function move(m: ProjectsModel, id: string, delta: -1 | 1): ProjectsModel {
  const i = m.projects.findIndex((p) => p.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= m.projects.length) return m;
  const projects = [...m.projects];
  [projects[i], projects[j]] = [projects[j]!, projects[i]!];
  return { ...m, projects };
}

/**
 * As few parent folders as tell the clashing ones apart (`work` for `/home/u/work/app` beside
 * `/home/u/play/app`).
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

/** The right neighbour becomes active, or the left one when it was last. */
export function remove(m: ProjectsModel, id: string): ProjectsModel {
  const i = m.projects.findIndex((p) => p.id === id);
  if (i < 0) return m;
  const projects = m.projects.filter((p) => p.id !== id);
  if (m.activeId !== id) return { projects, activeId: m.activeId };
  const neighbour = projects[Math.min(i, projects.length - 1)];
  return { projects, activeId: neighbour?.id ?? null };
}

function updateState(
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

export function setDocuments(
  m: ProjectsModel,
  id: string,
  documents: ProjectState["documents"],
): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || JSON.stringify(project.state.documents) === JSON.stringify(documents)) return m;
  return updateState(m, id, (s) => ({ ...s, documents }));
}

export function setRecents(m: ProjectsModel, id: string, recents: string[]): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || JSON.stringify(project.state.quickOpen.recents) === JSON.stringify(recents)) {
    return m;
  }
  return updateState(m, id, (s) => ({ ...s, quickOpen: { ...s.quickOpen, recents } }));
}

/** In the order of the row. */
export const LEFT_TABS = ["files", "workspace", "tasks", "decisions", "jira"] as const;
export type LeftTab = (typeof LEFT_TABS)[number];
/** Anything unknown (an edited project.json) is Files. */
export const leftTabOf = (s: ProjectState): LeftTab =>
  LEFT_TABS.find((tab) => tab === s.workspace?.tab) ?? "files";

export function setLeftTab(m: ProjectsModel, id: string, tab: LeftTab): ProjectsModel {
  const project = m.projects.find((p) => p.id === id);
  if (!project || leftTabOf(project.state) === tab) return m;
  return updateState(m, id, (s) => ({ ...s, workspace: { ...workspaceOf(s), tab } }));
}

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

export type SettingsAdvancedTab = "global" | "project";

/** Unknown ids (an edited project.json) are left out. */
export const settingsAdvancedOf = (s: ProjectState): SettingsAdvancedTab[] =>
  (s.settingsView?.advanced ?? []).filter(
    (t): t is SettingsAdvancedTab => t === "global" || t === "project",
  );

/** None open: the key is left out. */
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

/** Relative to the root. An unchanged directory keeps the model. */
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
