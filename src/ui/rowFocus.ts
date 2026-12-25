// Esc in a decision or a task returns the focus to its row: lists register while they are mounted,
// and the left panel shows the list when no row can take it.

export type RowKind = "decision" | "task";
type Focuser = (id: string) => boolean;
export type ListTab = "files" | "workspace" | "tasks" | "decisions";
/** Why the project has not the tab. `setUp`: Settings › Project makes what it needs. */
export interface NoTab {
  why: string;
  setUp?: boolean;
}
type ShowTab = (tab: ListTab) => true | NoTab;

const focusers = new Map<string, Set<Focuser>>();
const lists = new Map<string, ShowTab>();
/** What was opened from a list that has gone since: how to show that list again. */
const origins = new Map<string, () => boolean>();

export function registerRowFocus(kind: RowKind, projectId: string, focus: Focuser): () => void {
  const key = `${kind} ${projectId}`;
  let set = focusers.get(key);
  if (!set) {
    set = new Set();
    focusers.set(key, set);
  }
  const held = set;
  held.add(focus);
  return () => {
    held.delete(focus);
    if (held.size === 0 && focusers.get(key) === held) focusers.delete(key);
  };
}

export function registerLists(projectId: string, show: ShowTab): () => void {
  lists.set(projectId, show);
  return () => {
    if (lists.get(projectId) === show) lists.delete(projectId);
  };
}

/** For a command; without the tab, why it is not there. */
export const showTab = (projectId: string, tab: ListTab): true | NoTab =>
  lists.get(projectId)?.(tab) ?? { why: "The project is not open" };

/** `back` null: opened from somewhere else since. It is false when that list cannot come back. */
export function openedFrom(
  kind: RowKind,
  projectId: string,
  id: string,
  back: (() => boolean) | null,
): void {
  const key = `${kind} ${projectId} ${id}`;
  if (back) origins.set(key, back);
  else origins.delete(key);
}

/** The list that came last first: it is the one just shown. */
function focusRow(kind: RowKind, projectId: string, id: string): boolean {
  return [...(focusers.get(`${kind} ${projectId}`) ?? [])].reverse().some((focus) => focus(id));
}

const TAB: Record<RowKind, ListTab> = { decision: "decisions", task: "tasks" };

/** Without a row the list's tab. False when nothing can show it. */
export function returnToRow(kind: RowKind, projectId: string, id: string): boolean {
  if (origins.get(`${kind} ${projectId} ${id}`)?.()) {
    setTimeout(() => focusRow(kind, projectId, id), 0);
    return true;
  }
  if (focusRow(kind, projectId, id)) return true;
  if (showTab(projectId, TAB[kind]) !== true) return false;
  // Once the list has rendered.
  setTimeout(() => {
    if (!focusRow(kind, projectId, id))
      document.getElementById(`left-tab-${projectId}-${TAB[kind]}`)?.focus();
  }, 0);
  return true;
}
