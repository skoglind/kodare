// What Go to file finds besides files. The archive is read when the field opens, and again only
// when something was archived since.
import type { DecisionEntry, DecisionsSummary, TaskEntry, TasksSummary } from "../ipc/types";
import { itemText, type FoundItem } from "../state/findItems";

interface ItemDeps {
  tasks(projectId: string): TasksSummary | null;
  decisions(projectId: string): DecisionsSummary | null;
  archivedTasks(projectId: string): Promise<readonly TaskEntry[]>;
  archivedDecisions(projectId: string): Promise<DecisionsSummary>;
  taskState(entry: TaskEntry): string;
  decisionState(projectId: string, entry: DecisionEntry): string;
}

export function createItemSource(deps: ItemDeps) {
  const read = new Map<string, { counts: string; items: Promise<readonly FoundItem[]> }>();

  const task = (e: TaskEntry, archived: boolean): FoundItem => ({
    id: e.id,
    text: itemText(e.id, e.title),
    state: archived ? "Archived" : deps.taskState(e),
    open: e.status !== "done",
    archived,
  });
  const decision = (projectId: string, e: DecisionEntry, archived: boolean): FoundItem => ({
    id: e.id,
    text: itemText(e.id, e.title),
    state: archived ? "Archived" : deps.decisionState(projectId, e),
    open: e.status === "pending",
    archived,
  });
  const readable = <S extends { unavailable: unknown }>(s: S | null): S | null =>
    s && !s.unavailable ? s : null;

  return {
    now(projectId: string): FoundItem[] {
      return [
        ...(readable(deps.tasks(projectId))?.entries ?? []).map((e) => task(e, false)),
        ...(readable(deps.decisions(projectId))?.entries ?? []).map((e) =>
          decision(projectId, e, false),
        ),
      ];
    },
    archived(projectId: string): Promise<readonly FoundItem[]> {
      const tasks = readable(deps.tasks(projectId))?.counts.archived ?? 0;
      const decisions = readable(deps.decisions(projectId))?.counts.archived ?? 0;
      const counts = `${tasks} ${decisions}`;
      const known = read.get(projectId);
      if (known?.counts === counts) return known.items;
      const items = Promise.all([
        tasks > 0 ? deps.archivedTasks(projectId) : [],
        decisions > 0 ? deps.archivedDecisions(projectId).then((s) => s.entries) : [],
      ]).then(([t, d]) => [
        ...t.map((e) => task(e, true)),
        ...d.filter((e) => e.archived).map((e) => decision(projectId, e, true)),
      ]);
      read.set(projectId, { counts, items });
      items.catch(() => read.delete(projectId));
      return items;
    },
    forget: (projectId: string): void => void read.delete(projectId),
  };
}
