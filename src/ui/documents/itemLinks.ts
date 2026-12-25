import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import { archivedOf } from "../../state/decisions";
import type { ItemLinks } from "../common/ItemLink";
import type { DocumentsServices } from "./DocumentsHost";
import { showView } from "./viewFocus";

type Stores = Required<Pick<DocumentsServices, "tasks" | "decisions">>;

const ready = <S>(p: { kind: string; summary?: S } | undefined): S | null =>
  p?.kind === "ready" ? (p.summary ?? null) : null;

/** An id that no list shows is linked only while it may be an archived one. */
export function itemLinks(
  projectId: string,
  store: DocumentsStoreApi,
  { tasks, decisions }: Stores,
): ItemLinks {
  const listOf = (name: string) =>
    name.startsWith("TASK-")
      ? ready(tasks.getState().byProject[projectId])
      : ready(decisions.getState().byProject[projectId]);
  const entryOf = (name: string): { title: string | null } | undefined =>
    (listOf(name)?.entries as { id: string; title: string | null }[] | undefined)?.find(
      (e) => e.id === name,
    ) ?? archivedOf(decisions.getState().archived[projectId]).find((e) => e.id === name);
  const isItem = (name: string) => /^(TASK|DEC)-/.test(name);
  return {
    can: (name) =>
      !isItem(name) || entryOf(name) !== undefined || (listOf(name)?.counts.archived ?? 0) > 0,
    title: (name) => (isItem(name) ? (entryOf(name)?.title ?? null) : null),
    open: (name) =>
      showView(
        store,
        name.startsWith("TASK-")
          ? D.taskViewOf(name)
          : name.startsWith("DEC-")
            ? D.decisionViewOf(name)
            : D.commitView(name),
      ),
    subscribe(changed) {
      const stops = [tasks.subscribe(changed), decisions.subscribe(changed)];
      return () => stops.forEach((stop) => stop());
    },
  };
}
