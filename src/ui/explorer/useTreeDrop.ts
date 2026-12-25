// What is dropped on a tree: its own rows, dragged, and files from outside.
import { useEffect, useRef, useState, type RefObject } from "react";
import { toIpcError } from "../../ipc/errors";
import type { DropMessage } from "../../ipc/types";
import { displayName, reveal } from "../../state/explorer";
import type { FileItem } from "../../state/explorerActions";
import { shownPath } from "../../state/wirePath";
import { usePointerDrag } from "../usePointerDrag";
import { dropFolderAt } from "./dropTarget";
import type { ExplorerServices } from "./ExplorerHost";
import type { Listings, SetExplorer } from "./useListings";

const CROSS_ROOT_REFUSAL =
  "Files cannot be moved or copied between the project and the AI workspace outside it.";

function otherTree(el: Element | null, mine: Element | null): Element | null {
  const tree = el?.closest("[data-explorer-tree]") ?? null;
  return tree && tree !== mine ? tree : null;
}

const NOTHING: ReadonlySet<string> = new Set();
/** ms, during a drag. */
const HOVER_EXPAND_MS = 600;

interface TreeDropOf {
  projectId: string;
  /** Only the active project's tree takes files from outside. */
  active: boolean;
  /** In messages. */
  rootName: string;
  services: ExplorerServices;
  listings: Listings;
  setExplorer: SetExplorer;
  moveInto(sources: readonly FileItem[], dir: string): Promise<boolean>;
  tellLeftOut(links: readonly string[]): void;
  treeRef: RefObject<HTMLDivElement | null>;
}

export function useTreeDrop({
  projectId,
  active,
  rootName,
  services,
  listings: { load },
  setExplorer,
  moveInto,
  tellLeftOut,
  treeRef,
}: TreeDropOf) {
  const { ipc } = services;
  /** The folder under the pointer; "" is the root. */
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [importing, setImporting] = useState<{
    token: string;
    copied: number;
    total: number;
  } | null>(null);
  const hover = useRef<{ dir: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [dragging, setDragging] = useState<ReadonlySet<string>>(NOTHING);

  const { begin, suppressClick } = usePointerDrag<{ sources: readonly FileItem[] }>({
    onStart: (d) => setDragging(new Set(d.sources.map((src) => src.path))),
    onMove: (_d, e) => {
      const target = dropFolderAt(
        document.elementFromPoint(e.clientX, e.clientY) ?? null,
        treeRef.current,
      );
      setDropTarget(target);
      if (hover.current?.dir !== target) {
        if (hover.current) clearTimeout(hover.current.timer);
        hover.current =
          target !== null && target !== ""
            ? {
                dir: target,
                timer: setTimeout(() => {
                  setExplorer((s) =>
                    s.expanded.includes(target) ? s : { ...s, expanded: [...s.expanded, target] },
                  );
                }, HOVER_EXPAND_MS),
              }
            : null;
      }
    },
    onDrop: (d, e) => {
      const under = document.elementFromPoint(e.clientX, e.clientY) ?? null;
      const target = dropFolderAt(under, treeRef.current);
      // Released over the other root's tree: refused with the reason.
      if (target === null && otherTree(under, treeRef.current)) services.notify(CROSS_ROOT_REFUSAL);
      if (target !== null) void moveInto(d.sources, target);
    },
    onEnd: () => {
      if (hover.current) clearTimeout(hover.current.timer);
      hover.current = null;
      setDragging(NOTHING);
      setDropTarget(null);
    },
  });
  const dropRef = useRef<(m: DropMessage) => void>(() => undefined);
  dropRef.current = (m: DropMessage) => {
    const targetAt = (p: { x: number; y: number }) =>
      dropFolderAt(document.elementFromPoint(p.x, p.y) ?? null, treeRef.current);
    if (m === "leave") {
      setDropTarget(null);
    } else if ("enter" in m) {
      setDropTarget(targetAt(m.enter.position));
    } else if ("over" in m) {
      setDropTarget(targetAt(m.over.position));
    } else if ("progress" in m) {
      const { token, copied, total } = m.progress;
      setImporting((i) => (i?.token === token ? { token, copied, total } : i));
    } else if ("drop" in m) {
      const { token } = m.drop;
      const target = targetAt(m.drop.position);
      setDropTarget(null);
      if (target === null) {
        // Over another root's tree: that tree imports it.
        const p = m.drop.position;
        if (otherTree(document.elementFromPoint(p.x, p.y) ?? null, treeRef.current)) return;
        void ipc.dropDiscard(token).catch(() => undefined);
        return;
      }
      setImporting({ token, copied: 0, total: 0 });
      ipc
        .fsImportDrop(projectId, token, target)
        .then((result) => {
          if (target !== "")
            setExplorer((s) => ({ ...s, expanded: reveal(s.expanded, `${target}/x`) }));
          load(target, true);
          // What was copied is named: a drag from a web page could carry files the user did not
          // mean.
          if (result.copied.length > 0) {
            const copied = result.copied;
            const names = copied.slice(0, 3).map(displayName).join(", ");
            const more = copied.length > 3 ? ` and ${copied.length - 3} more` : "";
            services.notify(
              `Copied ${names}${more} into ${target === "" ? rootName : shownPath(target)}`,
              "info",
            );
          }
          tellLeftOut(result.leftOut);
          const failed = result.failed;
          if (failed.length === 1) services.notify(`Could not copy ${failed[0]}`);
          else if (failed.length > 1) {
            const shown = failed.slice(0, 3).join("; ");
            const more = failed.length > 3 ? `; and ${failed.length - 3} more` : "";
            services.notify(`Could not copy ${failed.length} items: ${shown}${more}`);
          }
        })
        .catch((e: unknown) =>
          services.notify(`Could not copy the dropped files: ${toIpcError(e).message}`),
        )
        .finally(() => setImporting((i) => (i?.token === token ? null : i)));
    }
  };
  useEffect(() => {
    if (!active) {
      setDropTarget(null); // switched away mid-drag: no stale highlight
      return;
    }
    return services.drops.subscribe((m) => dropRef.current(m));
  }, [active, services.drops]);

  return { dropTarget, importing, dragging, begin, suppressClick };
}
