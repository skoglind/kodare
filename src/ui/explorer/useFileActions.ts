// What the user does with the files of a tree: from its menu, its keys and a drag.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { reasonAbout, toIpcError } from "../../ipc/errors";
import type { DirEntry } from "../../ipc/types";
import { movedPath } from "../../state/documents";
import {
  displayName,
  isWithin,
  movePaths,
  nameProblem,
  parentOf,
  reveal,
} from "../../state/explorer";
import {
  absolutePath,
  folderOf,
  leftOutText,
  movesProblem,
  pasteProblem,
  type FileClipboard,
  type FileItem,
  type MenuAction,
  type MenuTarget,
} from "../../state/explorerActions";
import { runBatch } from "../../state/explorerBatch";
import { exactPath, shownPath } from "../../state/wirePath";
import { focusAfterDialog } from "../Dialog";
import type { ExplorerServices } from "./ExplorerHost";
import type { Rename } from "./ExplorerRows";
import type { Listings, SetExplorer } from "./useListings";

interface Creating {
  dir: string;
  kind: "file" | "dir";
  error: string | null;
}

interface FileActionsOf {
  projectId: string;
  /** Absolute. */
  root: string;
  /** In messages. */
  rootName: string;
  services: ExplorerServices;
  listings: Listings;
  setExplorer: SetExplorer;
  /** Entries that are there once their folder is listed again. */
  selectNew(paths: readonly string[]): void;
  treeRef: RefObject<HTMLDivElement | null>;
  onSearchInFolder?(path: string): void;
}

export function useFileActions({
  projectId,
  root,
  rootName,
  services,
  listings: { relist, forget },
  setExplorer,
  selectNew,
  treeRef,
  onSearchInFolder,
}: FileActionsOf) {
  const { ipc } = services;
  const [rename, setRename] = useState<Rename | null>(null);
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [trashing, setTrashing] = useState<readonly DirEntry[] | null>(null);

  const endRename = useCallback(
    (byKey: boolean) => {
      setRename(null);
      if (byKey) treeRef.current?.focus();
    },
    [treeRef],
  );
  /** The user may have gone on elsewhere while the file was renamed. */
  const inTree = () => {
    const at = document.activeElement;
    return at === null || at === document.body || !!treeRef.current?.contains(at);
  };
  // One rename request at a time; its result applies only while that rename is still open.
  const renameRef = useRef<Rename | null>(null);
  renameRef.current = rename;
  const pending = useRef(false);
  const commitRename = async (entry: DirEntry, name: string, byKey: boolean) => {
    if (pending.current) return;
    if (name === entry.name) {
      endRename(byKey);
      return;
    }
    const problem = nameProblem(name);
    if (problem) {
      setRename({ path: entry.path, error: problem });
      return;
    }
    pending.current = true;
    try {
      const to = await ipc.fsRename(projectId, entry.path, name);
      endRename(byKey && inTree());
      selectNew([to]);
      setExplorer((s) => ({ ...s, expanded: movePaths(s.expanded, entry.path, to) }));
      forget(entry.path);
      relist(parentOf(entry.path));
      services.pathMoved(projectId, entry.path, to);
      followMove(entry.path, to);
    } catch (e) {
      if (renameRef.current?.path === entry.path) {
        setRename({ path: entry.path, error: toIpcError(e).message });
      }
    } finally {
      pending.current = false;
    }
  };

  /** `path`: the one entry `what` names; the reason then does not name it again. */
  const fail = (what: string, e: unknown, path?: string) => {
    const message = toIpcError(e).message;
    const reason = path === undefined ? message : reasonAbout(message, exactPath(path));
    services.notify(`Could not ${what}: ${reason}`);
  };
  const show = (dir: string) => {
    if (dir !== "") {
      setExplorer((s) => ({ ...s, expanded: reveal(toggleOn(s.expanded, dir), `${dir}/x`) }));
    }
  };
  const toggleOn = (list: readonly string[], dir: string) =>
    list.includes(dir) ? [...list] : [...list, dir];

  const followMove = (from: string, to: string) =>
    setClipboard((c) =>
      c ? { ...c, items: c.items.map((i) => ({ ...i, path: movedPath(i.path, from, to) })) } : c,
    );

  /** Refused as a whole when one of them cannot go there. True when every entry moved. */
  const moveInto = async (sources: readonly FileItem[], dir: string) => {
    const problem = movesProblem(sources, dir);
    if (problem) {
      services.notify(problem);
      return false;
    }
    const { done: moved, failure } = await runBatch(
      sources,
      async (source) => {
        const to = await ipc.fsMove(projectId, source.path, dir);
        setExplorer((s) => ({ ...s, expanded: movePaths(s.expanded, source.path, to) }));
        forget(source.path);
        relist(parentOf(source.path));
        services.pathMoved(projectId, source.path, to);
        followMove(source.path, to);
        return to;
      },
      (source) => ({ name: shownPath(source.path), path: source.path }),
      (subject, detail) => `move ${subject}${detail}`,
    );
    if (moved.length > 0) {
      relist(dir);
      show(dir);
      selectNew(moved);
    }
    if (failure) fail(failure.what, failure.error, failure.path);
    return failure === null;
  };

  const tellLeftOut = (links: readonly string[]) => {
    if (links.length > 0) services.notify(leftOutText(links));
  };

  const paste = async (dir: string) => {
    if (!clipboard) return;
    const problem = pasteProblem(clipboard, dir);
    if (problem) {
      services.notify(problem);
      return;
    }
    if (clipboard.mode === "cut") {
      if (await moveInto(clipboard.items, dir)) setClipboard(null);
      return;
    }
    const links: string[] = [];
    const { done: copied, failure } = await runBatch(
      clipboard.items,
      async (item) => {
        const { path, leftOut } = await ipc.fsCopy(projectId, item.path, dir);
        links.push(...leftOut);
        return path;
      },
      (item) => ({ name: shownPath(item.path), path: item.path }),
      (subject, detail) => `paste ${subject}${detail}`,
    );
    if (copied.length > 0) {
      relist(dir);
      show(dir);
      selectNew(copied);
    }
    tellLeftOut(links);
    if (failure) fail(failure.what, failure.error, failure.path);
  };

  // One create request at a time: Enter, then the blur of the closing field, must not create twice.
  const creatingNow = useRef(false);
  const createDone = useRef(false);
  const commitCreate = async (name: string) => {
    if (!creating || creatingNow.current) return;
    const problem = nameProblem(name);
    if (problem) {
      setCreating({ ...creating, error: problem });
      return;
    }
    creatingNow.current = true;
    try {
      const made =
        creating.kind === "file"
          ? await ipc.fsCreateFile(projectId, creating.dir, name)
          : await ipc.fsCreateDir(projectId, creating.dir, name);
      createDone.current = true;
      setCreating(null);
      relist(creating.dir);
      selectNew([made]);
      if (creating.kind === "file") services.openFile(projectId, made);
    } catch (e) {
      setCreating({ ...creating, error: toIpcError(e).message });
    } finally {
      creatingNow.current = false;
    }
  };
  useEffect(() => {
    if (creating === null && createDone.current) {
      createDone.current = false;
      treeRef.current?.focus();
    }
  }, [creating, treeRef]);

  const keepAll = () => {
    setTrashing(null);
    // Asked by a key or from the menu: the keyboard goes on in the tree.
    focusAfterDialog(() => treeRef.current);
  };
  const trash = async (entries: readonly DirEntry[]) => {
    setTrashing(null);
    const { failure } = await runBatch(
      entries,
      async (entry) => {
        await ipc.fsTrash(projectId, entry.path);
        relist(parentOf(entry.path));
        setClipboard((c) => {
          if (!c) return c;
          const items = c.items.filter((i) => !isWithin(i.path, entry.path));
          return items.length === 0 ? null : items.length === c.items.length ? c : { ...c, items };
        });
        setExplorer((s) => ({
          ...s,
          expanded: s.expanded.filter((p) => !isWithin(p, entry.path)),
        }));
      },
      (entry) => ({ name: displayName(entry.name), path: entry.path }),
      (subject, detail) => `move ${subject} to the trash${detail}`,
    );
    if (failure) fail(failure.what, failure.error, failure.path);
    treeRef.current?.focus();
  };

  const run = (action: MenuAction, target: MenuTarget) => {
    const entry = target.kind === "entry" ? target.entry : null;
    const entries =
      target.kind === "entries" ? target.entries : target.kind === "entry" ? [target.entry] : [];
    const rel = entry?.path ?? "";
    const dir = folderOf(target);
    switch (action) {
      case "newFile":
      case "newFolder":
        show(dir);
        setCreating({ dir, kind: action === "newFile" ? "file" : "dir", error: null });
        return;
      case "rename":
        if (entry) setRename({ path: entry.path, error: null });
        return;
      case "duplicate":
        if (entry) {
          ipc.fsDuplicate(projectId, entry.path).then(
            ({ path, leftOut }) => {
              relist(parentOf(entry.path));
              selectNew([path]);
              tellLeftOut(leftOut);
            },
            (e: unknown) => fail(`duplicate ${displayName(entry.name)}`, e, entry.path),
          );
        }
        return;
      case "trash":
        if (entries.length > 0) setTrashing(entries);
        return;
      case "cut":
      case "copy":
        if (entries.length > 0)
          setClipboard({
            mode: action,
            items: entries.map((e) => ({ path: e.path, isDir: e.kind === "dir" })),
          });
        return;
      case "paste":
        void paste(dir);
        return;
      case "copyPath":
      case "copyRelativePath": {
        const rels = target.kind === "entries" ? entries.map((e) => e.path) : [rel];
        const text = rels
          .map((r) => (action === "copyPath" ? absolutePath(root, exactPath(r)) : exactPath(r)))
          .join("\n");
        ipc
          .clipboardWrite("clipboard", text)
          .catch((e: unknown) => fail(rels.length > 1 ? "copy the paths" : "copy the path", e));
        return;
      }
      case "reveal":
        ipc
          .revealInFileManager(projectId, rel)
          .catch((e: unknown) => fail(`show ${shownPath(rel) || rootName} in the file manager`, e));
        return;
      case "showHistory":
        // The project folder for the root.
        services.openHistory?.(projectId, rel);
        return;
      case "searchInFolder":
        onSearchInFolder?.(rel);
        return;
      case "openInTerminal":
        ipc
          .terminalCd(projectId, dir)
          .catch((e: unknown) => fail(`open ${shownPath(dir) || rootName} in the terminal`, e));
        return;
    }
  };

  const canPaste = (target: MenuTarget) =>
    clipboard !== null && pasteProblem(clipboard, folderOf(target)) === null;

  return {
    rename,
    setRename,
    endRename,
    commitRename,
    clipboard,
    canPaste,
    creating,
    setCreating,
    commitCreate,
    trashing,
    setTrashing,
    keepAll,
    trash,
    moveInto,
    tellLeftOut,
    run,
  };
}
