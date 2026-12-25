// A summary lists only what is not archived: a tab whose task or decision it lacks asks the archive
// before it says that the item is gone.
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { DecisionEntry, DecisionsSummary, TaskEntry, TasksSummary } from "../../ipc/types";
import type { DecisionsStore } from "../../state/decisions";

/** Null: not known, as it was not needed, is being read or could not be. */
export interface ArchivedItems {
  decisions: readonly DecisionEntry[] | null;
  tasks: readonly TaskEntry[] | null;
}

interface TaskArchive {
  getState(): { archived(projectId: string): Promise<TaskEntry[]> };
}

type Summary = DecisionsSummary | TasksSummary;

const lacks = (summary: Summary | null, ids: readonly string[]): boolean =>
  summary !== null &&
  !summary.unavailable &&
  summary.counts.archived > 0 &&
  ids.some((id) => !summary.entries.some((e) => e.id === id));

export function useArchivedItems(
  projectId: string,
  decisions: { store: DecisionsStore; summary: DecisionsSummary | null; ids: readonly string[] },
  tasks: { store: TaskArchive; summary: TasksSummary | null; ids: readonly string[] },
): ArchivedItems {
  const archive = useStore(decisions.store, (s) => s.archived[projectId]);
  const askDecisions = lacks(decisions.summary, decisions.ids) && archive === undefined;
  useEffect(() => {
    // The store reads it again when the archive changes.
    if (askDecisions) decisions.store.getState().loadArchived(projectId);
  }, [askDecisions, decisions.store, projectId]);

  const [read, setRead] = useState<{ count: number; entries: TaskEntry[] } | null>(null);
  const count = lacks(tasks.summary, tasks.ids) ? tasks.summary!.counts.archived : 0;
  useEffect(() => {
    if (count === 0) return;
    let live = true;
    tasks.store
      .getState()
      .archived(projectId)
      .then(
        (entries) => live && setRead({ count, entries }),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [count, tasks.store, projectId]);

  return {
    decisions: archive?.kind === "ready" && !archive.refreshing ? archive.entries : null,
    tasks: read?.count === count ? read.entries : null,
  };
}

/** `archived`: null when it is not known. */
export function itemState<E extends { id: string }>(
  id: string,
  summary: { unavailable: unknown; counts: { archived: number }; entries: readonly E[] } | null,
  archived: readonly E[] | null,
): { entry: E | null; place: "listed" | "archived" | "gone" | "unknown" } {
  const listed = summary?.entries.find((e) => e.id === id);
  if (listed) return { entry: listed, place: "listed" };
  if (!summary || summary.unavailable) return { entry: null, place: "unknown" };
  if (!summary.counts.archived) return { entry: null, place: "gone" };
  const old = archived?.find((e) => e.id === id);
  if (old) return { entry: old, place: "archived" };
  return { entry: null, place: archived ? "gone" : "unknown" };
}
