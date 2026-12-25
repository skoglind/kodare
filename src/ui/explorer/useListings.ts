// The folders the tree has listed, and their rows.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import {
  displayItems,
  dropListings,
  isWithin,
  pruneExpanded,
  toggleExpanded,
  type DirState,
  type Item,
  type Row,
} from "../../state/explorer";
import type { ExplorerState } from "../../state/projects";
import type { ExplorerServices } from "./ExplorerHost";

export type SetExplorer = (fn: (e: ExplorerState) => ExplorerState) => void;

export interface Listings {
  /** By folder; "" is the root. */
  cache: ReadonlyMap<string, DirState>;
  /** What is shown: the rows, and what is said of a folder without any. */
  items: Item[];
  rows: Row[];
  /** `keepOld`: the old listing is shown meanwhile. */
  load(dir: string, keepOld?: boolean): void;
  /** Again, when it has been listed. */
  relist(dir: string): void;
  /** The folder is no longer there under this name. */
  forget(dir: string): void;
  toggle(dir: string): void;
  refresh(): void;
}

export function useListings(
  projectId: string,
  services: ExplorerServices,
  expandedPaths: readonly string[],
  setExplorer: SetExplorer,
): Listings {
  const { ipc, changes } = services;
  const [cache, setCache] = useState<ReadonlyMap<string, DirState>>(() => new Map());
  const cacheNow = useRef(cache);
  cacheNow.current = cache;
  const expanded = useMemo(() => new Set(expandedPaths), [expandedPaths]);
  const items = useMemo(() => displayItems(cache, expanded), [cache, expanded]);
  const rows = useMemo(() => items.flatMap((i) => (i.kind === "row" ? [i.row] : [])), [items]);

  // Only the newest request per directory may write its listing.
  const latest = useRef(new Map<string, number>());
  const nextRequest = useRef(0);
  // A change that comes while a directory's listing runs marks it, and one more listing follows.
  const running = useRef(new Map<string, { id: number; dirty: boolean }>());
  const load = useCallback(
    (dir: string, keepOld = false) => {
      const busy = running.current.get(dir);
      if (keepOld && busy) {
        busy.dirty = true;
        return;
      }
      const id = ++nextRequest.current;
      latest.current.set(dir, id);
      const current = () => latest.current.get(dir) === id;
      const mine = { id, dirty: false };
      running.current.set(dir, mine);
      const finish = () => {
        if (running.current.get(dir) !== mine) return;
        running.current.delete(dir);
        if (mine.dirty) load(dir, true);
      };
      if (!keepOld) setCache((c) => new Map(c).set(dir, { status: "loading" }));
      ipc.fsListDir(projectId, dir).then(
        (listing) => {
          if (!current()) return finish();
          setCache((c) => new Map(c).set(dir, { status: "loaded", listing }));
          setExplorer((s) => {
            const pruned = pruneExpanded(s.expanded, dir, listing);
            return pruned === s.expanded ? s : { ...s, expanded: [...pruned] };
          });
          finish();
        },
        (e: unknown) => {
          if (!current()) return finish();
          const err = toIpcError(e);
          if (dir !== "" && (err.kind === "NotFound" || err.kind === "NotADirectory")) {
            // A remembered directory that is gone: forget it.
            setCache((c) => {
              const next = new Map(c);
              next.delete(dir);
              return next;
            });
            setExplorer((s) => ({ ...s, expanded: s.expanded.filter((p) => !isWithin(p, dir)) }));
            return finish();
          }
          setCache((c) => new Map(c).set(dir, { status: "error", message: err.message }));
          finish();
        },
      );
    },
    [ipc, projectId, setExplorer],
  );

  useEffect(() => {
    latest.current.clear();
    running.current.clear();
    setCache(new Map());
    load("");
  }, [load]);

  useEffect(() => {
    for (const row of rows) {
      if (row.expanded && !cache.has(row.entry.path)) load(row.entry.path);
    }
  }, [rows, cache, load]);

  const relist = useCallback(
    (dir: string) => {
      if (dir === "" || cacheNow.current.has(dir)) load(dir, true);
    },
    [load],
  );
  useEffect(() => changes?.subscribe(projectId, relist), [changes, projectId, relist]);

  /** Also the open documents, against the disk: what the watcher would have noticed. */
  const refresh = () => {
    load("", true);
    for (const row of rows) if (row.expanded) load(row.entry.path, true);
    services.recheckDocuments?.(projectId);
  };

  const toggle = (dir: string) => {
    const opening = !expanded.has(dir);
    setExplorer((s) => ({ ...s, expanded: toggleExpanded(s.expanded, dir) }));
    // The old listing is shown meanwhile.
    if (opening && cache.has(dir)) load(dir, true);
  };

  const forget = useCallback((dir: string) => setCache((c) => dropListings(c, dir)), []);

  return { cache, items, rows, load, relist, forget, toggle, refresh };
}
