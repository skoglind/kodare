import { useCallback, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import type { RecentProject } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import { recentFolders } from "../state/recentFolders";

export function useRecentFolders(
  store: ProjectStoreApi,
  services: { recentProjects(): Promise<RecentProject[]> },
) {
  const projects = useStore(store, (s) => s.projects);
  const recentRoots = useStore(store, (s) => s.recent);
  const [recentExists, setRecentExists] = useState<ReadonlyMap<string, boolean>>(new Map());
  const recentAsked = useRef(0);
  const checkRecent = useCallback(() => {
    const n = ++recentAsked.current;
    services
      .recentProjects()
      .then(
        (list) =>
          n === recentAsked.current &&
          setRecentExists(new Map(list.map((r) => [r.root, r.exists]))),
      )
      .catch(() => undefined);
  }, [services]);
  const recent = useMemo(
    () =>
      recentFolders(
        recentRoots,
        projects.map((p) => p.root),
        recentExists,
      ),
    [recentRoots, projects, recentExists],
  );
  /** Gone meanwhile: checked again, so the list says so. */
  const openRecent = (root: string) =>
    void store
      .getState()
      .open(root)
      .then((id) => id === null && checkRecent());
  return { recent, checkRecent, openRecent };
}
