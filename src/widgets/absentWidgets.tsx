// A widget with nothing to show in a project is away, and offered under "+ Add widget". Its source is still asked, so
// it comes when there is something.
import { useEffect, useSyncExternalStore } from "react";
import type { WidgetId } from "../ipc/types";
import { isText, keep, readKept } from "../state/keptView";
import { useKept } from "../ui/useKept";
import type { WidgetDefinition } from "./registry";

const idsOf = (text: string): readonly string[] => text.split(",").filter(Boolean);

/** The widgets the user added by hand in this project: they stay, also with nothing to show. */
export function useAddedWidgets(projectId: string): [readonly string[], (id: WidgetId) => void] {
  const [added, setAdded] = useKept(projectId, "workspace.added", isText, "");
  return [
    idsOf(added),
    (id) => setAdded((now) => (idsOf(now).includes(id) ? now : [...idsOf(now), id].join(","))),
  ];
}

/** Until a source has answered, what it said the last time counts, so nothing comes and goes at the start. */
export function useAbsentWidgets(
  projectId: string,
  widgets: readonly WidgetDefinition[],
): readonly string[] {
  const last = "workspace.absent";
  const watched = widgets.filter((w) => w.absent);
  const absent = useSyncExternalStore(
    (changed) => {
      const ends = watched.map((w) => w.source(projectId)?.store.subscribe(changed));
      return () => ends.forEach((end) => end?.());
    },
    () =>
      watched
        .filter((w) => {
          const data = w.source(projectId)?.store.getState().data ?? null;
          return data === null
            ? idsOf(readKept(projectId, last, isText) ?? "").includes(w.id)
            : w.absent!(data);
        })
        .map((w) => w.id)
        .join(","),
  );
  useEffect(() => keep(projectId, last, absent || null), [projectId, absent]);
  return idsOf(absent);
}

export function AbsentWidget({
  projectId,
  definition,
}: {
  projectId: string;
  definition: WidgetDefinition;
}) {
  const source = definition.source(projectId);
  useEffect(() => source?.show(), [source]);
  return null;
}
