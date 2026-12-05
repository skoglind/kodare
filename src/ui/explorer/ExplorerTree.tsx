// The Explorer tree (REQ-EXP-01..18; AC-M3-10..15, -33..37): lazily loaded directory listings, keyboard navigation
// (WAI-ARIA tree with aria-activedescendant), F5 refresh, excluded entries per the `explorer.showExcluded` setting, link marks, file-type icons, inline rename
// (F2), the context menu with file operations, an in-app cut / copy clipboard (D-034) and moves by dragging with the
// pointer (D-033). Rows are virtualised (fixed height), so a 10 000-entry directory stays responsive. Several rows can
// be selected (T-INV-60: Ctrl / Shift with a click or the arrows, Ctrl+A) and cut, copied, dragged or trashed together;
// type-ahead and PageUp / PageDown move the focus.
// The model is in src/state/explorer.ts; this component owns the listings it loaded and the selection.
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { reasonAbout, toIpcError } from "../../ipc/errors";
import { exactPath, shownPath } from "../../state/wirePath";
import type { DirEntry, DropMessage } from "../../ipc/types";
import {
  displayItems,
  displayName,
  isWithin,
  keyAction,
  movePaths,
  nameProblem,
  parentOf,
  pruneExpanded,
  reveal,
  ancestorsOf,
  stemSelection,
  toggleExpanded,
  type DirState,
  type Item,
  type Row,
} from "../../state/explorer";
import { movedPath } from "../../state/documents";
import {
  absolutePath,
  folderOf,
  itemsName,
  listed,
  menuActions,
  menuLabel,
  MENU_HINTS,
  movesProblem,
  pasteProblem,
  type FileClipboard,
  type FileItem,
  type MenuAction,
  type MenuTarget,
} from "../../state/explorerActions";
import {
  extendTo,
  isMulti,
  moveFocus,
  NO_SELECTION,
  pruneSelection,
  selectAll,
  selectMany,
  selectOnly,
  toggleSelected,
  topLevel,
  TYPE_AHEAD_MS,
  typeAheadMatch,
  type TreeSelection,
} from "../../state/explorerSelection";
import type { ExplorerState } from "../../state/projects";
import {
  badgeText,
  NO_BADGES,
  rowBadges,
  type BadgeMap,
  type FolderBadge,
} from "../../state/folderBadges";
import { ContextMenu } from "../ContextMenu";
import { commandKey, otherModifier } from "../platform";
import { focusAfterDialog } from "../Dialog";
import { DialogButton, DialogCard } from "../common/DialogCard";
import type { ExplorerServices } from "./ExplorerHost";
import { dropFolderAt } from "./dropTarget";
import { iconFor, useIconTheme } from "./icons";
import { Badges } from "./Badges";

export interface ExplorerTreeProps {
  projectId: string;
  /** The project's absolute root, for "Copy path". */
  root?: string;
  /** Only the active project's tree takes native drops (AC-M3-30). */
  active?: boolean;
  explorer: ExplorerState;
  updateExplorer(id: string, fn: (e: ExplorerState) => ExplorerState): void;
  services: ExplorerServices;
  /** Shown in the tree's place, below the toolbar, while a search shows its results; the tree stays mounted and
   * keeps its state (AC-M3-38, D-045). */
  replacement?: ReactNode;
  /** The active document's file: selected when its row is in the tree, nothing is expanded (D-038). */
  activePath?: string | null;
  /** Reveal this path: expand its ancestors, select it and scroll it into view (D-038). A new `seq` repeats it. */
  revealRequest?: { path: string; seq: number } | null;
  /**
   * Another root's tree (the AI workspace node, T-M5-07): its DOM id prefix (default `explorer-<projectId>`), its
   * label, how its root folder and the place a link leads out of are named, and the menu entries it leaves out.
   */
  scope?: TreeScope;
  /** Folder rows that carry badges, by wire path: the AI workspace inside the project (D-138), worktrees
   * (T-UX-02), well-known folders later (T-LATER-03). */
  badges?: BadgeMap;
  /** Ctrl+F in the tree: go to the "Search in files" field (UX-14). */
  onFind?(): void;
  /** "Search in folder…" on a folder: search only there (TASK-000102); without it the menu has no such entry. */
  onSearchInFolder?(path: string): void;
}

export interface TreeScope {
  idPrefix: string;
  /** The tree's accessible name ("Files"). */
  label: string;
  /** The root folder in messages ("the project folder"). */
  rootName: string;
  /** What a link leads out of ("the project"). */
  outsideOf: string;
  hide: readonly MenuAction[];
}

const PROJECT_SCOPE = (projectId: string): TreeScope => ({
  idPrefix: `explorer-${projectId}`,
  label: "Files",
  rootName: "the project folder",
  outsideOf: "the project",
  hide: [],
});

/** Moving or copying between the project and the AI workspace outside it is refused (D-116). */
export const CROSS_ROOT_REFUSAL =
  "Files cannot be moved or copied between the project and the AI workspace outside it.";

/** The other Explorer tree (another root) an element is in, if any. */
function otherTree(el: Element | null, mine: Element | null): Element | null {
  const tree = el?.closest("[data-explorer-tree]") ?? null;
  return tree && tree !== mine ? tree : null;
}

interface Rename {
  path: string;
  error: string | null;
}

/** Row height in px; must match `.explorer__row` / `.explorer__message` in shell.css. */
export const ROW_HEIGHT = 22;
const INDENT = 12;
/** Rows rendered above and below the visible window. */
const OVERSCAN = 20;
/** A drag starts after the pointer moved this far (px); a folder hovered this long during a drag expands (AC-M3-35). */
const DRAG_THRESHOLD = 4;
const NOTHING: ReadonlySet<string> = new Set();
/** Keys that move the focus: with Shift they select a range, with Ctrl they keep the selection (T-INV-60). */
const MOVES = ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"];
const HOVER_EXPAND_MS = 600;

/** A new file or folder being named in `dir` (AC-M3-15). */
interface Creating {
  dir: string;
  kind: "file" | "dir";
  error: string | null;
}

type DisplayItem = Item | { kind: "create"; key: string; depth: number };

export function ExplorerTree({
  projectId,
  root = "",
  active = true,
  explorer,
  updateExplorer,
  services,
  replacement = null,
  revealRequest = null,
  activePath = null,
  scope: scopeProp,
  badges = NO_BADGES,
  onFind,
  onSearchInFolder,
}: ExplorerTreeProps) {
  const { ipc } = services;
  const scope = scopeProp ?? PROJECT_SCOPE(projectId);
  const idPrefix = scope.idPrefix;
  const servicesRef = useRef(services);
  servicesRef.current = services;
  // External drops (AC-M3-30): the folder under the pointer, and a running import.
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [importing, setImporting] = useState<{
    token: string;
    copied: number;
    total: number;
  } | null>(null);
  const [cache, setCache] = useState<ReadonlyMap<string, DirState>>(() => new Map());
  // The selection (T-INV-60): `selected` is the row the keyboard is on; `selection.paths` are the selected rows.
  const [selection, setSelection] = useState<TreeSelection>(NO_SELECTION);
  const selected = selection.focus;
  const setSelected = useCallback((path: string | null) => setSelection(selectOnly(path)), []);
  const [rename, setRename] = useState<Rename | null>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [menu, setMenu] = useState<{ x: number; y: number; target: MenuTarget } | null>(null);
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [trashing, setTrashing] = useState<readonly DirEntry[] | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const showExcluded = explorer.showExcluded;
  const expanded = useMemo(() => new Set(explorer.expanded), [explorer.expanded]);
  const baseItems = useMemo(() => displayItems(cache, expanded), [cache, expanded]);
  // The name field of a new file or folder sits first in its folder.
  const items = useMemo<DisplayItem[]>(() => {
    if (!creating) return baseItems;
    const at =
      creating.dir === ""
        ? -1
        : baseItems.findIndex((i) => i.kind === "row" && i.row.entry.path === creating.dir);
    if (creating.dir !== "" && at < 0) return baseItems;
    const parent = at >= 0 ? baseItems[at] : undefined;
    const depth = parent && parent.kind === "row" ? parent.row.depth + 1 : 0;
    const list: DisplayItem[] = [...baseItems];
    list.splice(at + 1, 0, { kind: "create", key: "\0create", depth });
    return list;
  }, [baseItems, creating]);
  const rows = useMemo(
    () => baseItems.flatMap((i) => (i.kind === "row" ? [i.row] : [])),
    [baseItems],
  );

  // The latest props, read by callbacks that outlive a render (a slow listing, a pending rename): a caller passing
  // a new function each render does not reload the tree, and a late response sees the current toggle (F-T-M3-05-05).
  const update = useRef(updateExplorer);
  update.current = updateExplorer;
  const excludedShown = useRef(showExcluded);
  excludedShown.current = showExcluded;
  const setExplorer = useCallback(
    (fn: (e: ExplorerState) => ExplorerState) => update.current(projectId, fn),
    [projectId],
  );

  // Only the newest request per directory may write its listing, and only under the toggle it was made for.
  const latest = useRef(new Map<string, number>());
  const nextRequest = useRef(0);
  const load = useCallback(
    (dir: string, keepOld = false) => {
      const id = ++nextRequest.current;
      latest.current.set(dir, id);
      const flag = excludedShown.current;
      const current = () => latest.current.get(dir) === id && flag === excludedShown.current;
      if (!keepOld) setCache((c) => new Map(c).set(dir, { status: "loading" }));
      ipc.fsListDir(projectId, dir, flag).then(
        (listing) => {
          if (!current()) return;
          setCache((c) => new Map(c).set(dir, { status: "loaded", listing }));
          setExplorer((s) => {
            const pruned = pruneExpanded(s.expanded, dir, listing);
            return pruned === s.expanded ? s : { ...s, expanded: [...pruned] };
          });
        },
        (e: unknown) => {
          if (!current()) return;
          const err = toIpcError(e);
          if (dir !== "" && (err.kind === "NotFound" || err.kind === "NotADirectory")) {
            // A remembered directory that is gone: forget it.
            setCache((c) => {
              const next = new Map(c);
              next.delete(dir);
              return next;
            });
            setExplorer((s) => ({ ...s, expanded: s.expanded.filter((p) => !isWithin(p, dir)) }));
            return;
          }
          setCache((c) => new Map(c).set(dir, { status: "error", message: err.message }));
        },
      );
    },
    [ipc, projectId, setExplorer],
  );

  // (Re)load from the root on mount and whenever "Show excluded" changes.
  useEffect(() => {
    latest.current.clear();
    setCache(new Map());
    load("");
  }, [load, showExcluded]);

  // Expanded directories that are visible but not loaded yet (restored state, a newly expanded directory).
  useEffect(() => {
    for (const row of rows) {
      if (row.expanded && !cache.has(row.entry.path)) load(row.entry.path);
    }
  }, [rows, cache, load]);

  /** The root and every expanded, visible directory (AC-M3-12); and the open documents, against the disk (T-INV-65,
   * DOC-28: what the watcher would have noticed). */
  const refresh = () => {
    load("", true);
    for (const row of rows) if (row.expanded) load(row.entry.path, true);
    services.recheckDocuments?.(projectId);
  };

  const toggle = (path: string) => {
    const opening = !expanded.has(path);
    setExplorer((s) => ({ ...s, expanded: toggleExpanded(s.expanded, path) }));
    // Re-list on expand, showing the old listing meanwhile (F-T-M3-05-04).
    if (opening && cache.has(path)) load(path, true);
  };

  /** A click toggles a folder or previews a file (REQ-DOC-18). */
  const open = (row: Row) => {
    if (!row.usable) return;
    if (row.expandable) toggle(row.entry.path);
    else if (row.entry.kind === "file")
      services.openFile(projectId, row.entry.path, { preview: true });
  };

  // Entries an operation just made (renamed, moved, pasted, created) are selected before their folder is listed
  // again; they are kept until they are shown, for a while at most (as reveal requests are, F-T-M3-11-04).
  const awaited = useRef<{ paths: ReadonlySet<string>; until: number } | null>(null);
  const selectNew = (paths: readonly string[]) => {
    awaited.current = { paths: new Set(paths), until: Date.now() + 5000 };
    setSelection(selectMany(paths));
  };
  // A selection or rename whose row disappeared (hidden by the toggle, deleted, renamed elsewhere) is dropped, so the
  // keyboard never waits for an input that is not there (F-T-M3-05-01).
  useEffect(() => {
    if (cache.get("")?.status !== "loaded") return;
    const paths = new Set(rows.map((r) => r.entry.path));
    const wait = awaited.current;
    if (wait && (Date.now() > wait.until || [...wait.paths].every((p) => paths.has(p))))
      awaited.current = null;
    const keep = awaited.current ? new Set([...paths, ...awaited.current.paths]) : paths;
    const pruned = pruneSelection(selection, keep);
    if (pruned !== selection) setSelection(pruned);
    if (rename !== null && !paths.has(rename.path)) setRename(null);
  }, [cache, rows, selection, rename]);

  /** The shown rows' paths, in order (ranges, Ctrl+A, the order of an operation on several). */
  const order = useMemo(() => rows.map((r) => r.entry.path), [rows]);
  /** The selected entries an operation acts on: in the shown order, none inside another selected folder. */
  const selectedEntries = (): DirEntry[] => {
    const byPath = new Map(rows.map((r) => [r.entry.path, r.entry]));
    return topLevel(selection.paths, order).flatMap((p) => byPath.get(p) ?? []);
  };
  /** What the keys act on: the selected entries, or the focused row when it is not selected. */
  const keyTarget = (): Extract<MenuTarget, { kind: "entry" | "entries" }> | null => {
    const entries = selectedEntries();
    if (entries.length > 1) return { kind: "entries", entries };
    const entry = rows.find((r) => r.entry.path === (entries[0]?.path ?? selected))?.entry;
    return entry ? { kind: "entry", entry } : null;
  };

  // Type-ahead (UX-14): characters typed within a moment of each other form one text.
  const typed = useRef({ text: "", at: 0 });
  /** Rows per page for PageUp / PageDown: the rows the tree shows, less one for context. */
  const page = () => Math.max(1, Math.floor((treeRef.current?.clientHeight ?? 0) / ROW_HEIGHT) - 1);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (rename || creating) return;
    const target = keyTarget();
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const el =
        selected === null
          ? null
          : treeRef.current?.querySelector(`[data-path="${CSS.escape(selected)}"]`);
      const r = (el ?? treeRef.current)?.getBoundingClientRect();
      setMenu({ x: r?.left ?? 0, y: r?.bottom ?? 0, target: target ?? { kind: "root" } });
      return;
    }
    // Cmd on macOS (TASK-000122).
    if (commandKey(e) && !e.shiftKey && !e.altKey && !otherModifier(e)) {
      const k = e.key.toLowerCase();
      if ((k === "c" || k === "x") && target) {
        e.preventDefault();
        run(k === "c" ? "copy" : "cut", target);
        return;
      }
      if (k === "v" && clipboard && target) {
        e.preventDefault();
        // Several selected: paste beside the focused row, as for one.
        const focused = rows.find((r) => r.entry.path === selected)?.entry;
        run("paste", focused ? { kind: "entry", entry: focused } : target);
        return;
      }
      if (k === "a") {
        e.preventDefault();
        setSelection((s) => selectAll(s, order));
        return;
      }
      if (k === "f" && onFind) {
        e.preventDefault();
        onFind();
        return;
      }
      if (e.key === " " && selected !== null) {
        e.preventDefault();
        setSelection((s) => toggleSelected(s, selected));
        return;
      }
      // Ctrl+arrows move the focus and keep the selection (Ctrl+Space then adds rows that are apart).
      if (MOVES.includes(e.key)) {
        const action = keyAction(rows, selected, e.key, page());
        if (action?.kind === "select") {
          e.preventDefault();
          setSelection((s) => moveFocus(s, action.path));
        }
        return;
      }
    }
    if (e.key === "Delete" && target && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      setTrashing(target.kind === "entries" ? target.entries : [target.entry]);
      return;
    }
    // Shift with a movement key selects the range from the anchor (T-INV-60).
    if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && MOVES.includes(e.key)) {
      const action = keyAction(rows, selected, e.key, page());
      if (action?.kind === "select") {
        e.preventDefault();
        setSelection((s) => extendTo(s, order, action.path));
      }
      return;
    }
    // Type-ahead: a printable character (Shift for capitals) moves to the next row whose name starts with the text.
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const now = Date.now();
      const text = now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text + e.key : e.key;
      // A space only continues a text; alone it starts no name.
      if (text.trim() === "") return;
      typed.current = { text, at: now };
      e.preventDefault();
      const to = typeAheadMatch(
        rows.map((r) => ({ path: r.entry.path, name: r.entry.name })),
        selected,
        text,
      );
      if (to !== null) setSelected(to);
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    // Escape leaves a multi-selection for the focused row.
    if (e.key === "Escape" && isMulti(selection)) {
      e.preventDefault();
      setSelected(selected);
      return;
    }
    // F5 lists the tree again (the watcher keeps it current; there is no toolbar button, F14-10).
    if (e.key === "F5") {
      e.preventDefault();
      refresh();
      return;
    }
    if (e.key === "F2") {
      if (selected !== null && rows.some((r) => r.entry.path === selected)) {
        e.preventDefault();
        setRename({ path: selected, error: null });
      }
      return;
    }
    const action = keyAction(rows, selected, e.key, page());
    if (!action) return;
    e.preventDefault();
    switch (action.kind) {
      case "select":
        setSelected(action.path);
        break;
      case "expand":
      case "collapse":
        toggle(action.path);
        break;
      case "open":
        // Enter keeps the tab (a deliberate choice; arrows only move the selection).
        services.openFile(projectId, action.path, { preview: false });
        break;
    }
  };

  // One rename request at a time; its result applies only while that rename is still open (F-T-M3-05-02, -15).
  const renameRef = useRef<Rename | null>(null);
  renameRef.current = rename;
  const pending = useRef(false);
  const commitRename = async (entry: DirEntry, name: string) => {
    if (pending.current) return;
    if (name === entry.name) {
      setRename(null);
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
      setRename(null);
      selectNew([to]);
      setExplorer((s) => ({ ...s, expanded: movePaths(s.expanded, entry.path, to) }));
      setCache((c) => {
        // Listings at or below the old name are stale; the parent is reloaded.
        const next = new Map<string, DirState>();
        for (const [dir, state] of c) if (!isWithin(dir, entry.path)) next.set(dir, state);
        return next;
      });
      load(parentOf(entry.path), true);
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

  // ---- File operations (AC-M3-15, -35..-37) ----

  const cacheNow = useRef(cache);
  cacheNow.current = cache;
  /** Re-lists `dir` if the tree shows it. */
  const relist = (dir: string) => {
    if (dir === "" || cacheNow.current.has(dir)) load(dir, true);
  };
  /** `path`: the one entry `what` names; the reason then does not name it again (F-T-M4-07-02). */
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

  /** The clipboard's entries after `from` became `to` (a rename or move). */
  const followMove = (from: string, to: string) =>
    setClipboard((c) =>
      c ? { ...c, items: c.items.map((i) => ({ ...i, path: movedPath(i.path, from, to) })) } : c,
    );

  /**
   * Moves entries into folder `dir` (drag, or Paste after Cut), one after another; open tabs and expansion follow.
   * Refused as a whole when one of them cannot go there (T-INV-60). True when every entry moved.
   */
  const moveInto = async (sources: readonly FileItem[], dir: string) => {
    const problem = movesProblem(sources, dir);
    if (problem) {
      services.notify(problem);
      return false;
    }
    const moved: string[] = [];
    const failed: string[] = [];
    let lastError: unknown = null;
    let lastPath = "";
    for (const source of sources) {
      try {
        const to = await ipc.fsMove(projectId, source.path, dir);
        setExplorer((s) => ({ ...s, expanded: movePaths(s.expanded, source.path, to) }));
        setCache((c) => {
          const next = new Map<string, DirState>();
          for (const [d, state] of c) if (!isWithin(d, source.path)) next.set(d, state);
          return next;
        });
        relist(parentOf(source.path));
        services.pathMoved(projectId, source.path, to);
        followMove(source.path, to);
        moved.push(to);
      } catch (e) {
        failed.push(shownPath(source.path));
        lastError = e;
        lastPath = source.path;
      }
    }
    if (moved.length > 0) {
      relist(dir);
      show(dir);
      selectNew(moved);
    }
    if (failed.length === 1) fail(`move ${failed[0]}`, lastError, lastPath);
    else if (failed.length > 1) fail(`move ${failed.length} items (${listed(failed)})`, lastError);
    return failed.length === 0;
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
    const copied: string[] = [];
    const failed: string[] = [];
    let lastError: unknown = null;
    let lastPath = "";
    for (const item of clipboard.items) {
      try {
        copied.push(await ipc.fsCopy(projectId, item.path, dir));
      } catch (e) {
        failed.push(shownPath(item.path));
        lastError = e;
        lastPath = item.path;
      }
    }
    if (copied.length > 0) {
      relist(dir);
      show(dir);
      selectNew(copied);
    }
    if (failed.length === 1) fail(`paste ${failed[0]}`, lastError, lastPath);
    else if (failed.length > 1) fail(`paste ${failed.length} items (${listed(failed)})`, lastError);
  };

  // One create request at a time: Enter, then the blur of the closing field, must not create twice (the second
  // would fail with "already exists" and reopen the field).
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
  // The name field must be on screen (rendered) to take the focus (F-T-M3-06-06).
  useEffect(() => {
    const el = treeRef.current;
    if (!creating || !el || el.clientHeight === 0) return;
    const index = items.findIndex((i) => i.kind === "create");
    if (index < 0) return;
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop || top + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 2);
      setView({ top: el.scrollTop, height: el.clientHeight });
    }
  }, [creating, items]);

  // Back to the tree once the field is gone.
  useEffect(() => {
    if (creating === null && createDone.current) {
      createDone.current = false;
      treeRef.current?.focus();
    }
  }, [creating]);

  /** Moves the entries to the trash, one after another; one notice names those that could not be moved. */
  const trash = async (entries: readonly DirEntry[]) => {
    setTrashing(null);
    const failed: string[] = [];
    let lastError: unknown = null;
    let lastPath = "";
    for (const entry of entries) {
      try {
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
      } catch (e) {
        failed.push(displayName(entry.name));
        lastError = e;
        lastPath = entry.path;
      }
    }
    if (failed.length === 1) fail(`move ${failed[0]} to the trash`, lastError, lastPath);
    else if (failed.length > 1)
      fail(`move ${failed.length} items to the trash (${listed(failed)})`, lastError);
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
            (to) => {
              relist(parentOf(entry.path));
              selectNew([to]);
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
        // Several entries: one path per line.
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
          .catch((e: unknown) =>
            fail(`show ${shownPath(rel) || scope.rootName} in the file manager`, e),
          );
        return;
      case "showHistory":
        // The entry's own path (a file or a folder), the project folder for the root (T-INV-36).
        services.openHistory?.(projectId, rel);
        return;
      case "searchInFolder":
        onSearchInFolder?.(rel);
        return;
      case "openInTerminal":
        ipc
          .terminalCd(projectId, dir)
          .catch((e: unknown) =>
            fail(`open ${shownPath(dir) || scope.rootName} in the terminal`, e),
          );
        return;
    }
  };

  const canPaste = (target: MenuTarget) =>
    clipboard !== null && pasteProblem(clipboard, folderOf(target)) === null;

  /**
   * Opens the menu for the row at `path` (or the root for null) at a position. A row of a multi-selection opens the
   * menu for all selected entries; any other row is selected alone first (T-INV-60).
   */
  const openMenu = (path: string | null, x: number, y: number) => {
    const row = path === null ? undefined : rows.find((r) => r.entry.path === path);
    if (row && isMulti(selection) && selection.paths.includes(row.entry.path)) {
      const entries = selectedEntries();
      setSelection((s) => moveFocus(s, row.entry.path));
      if (entries.length > 1) {
        setMenu({ x, y, target: { kind: "entries", entries } });
        return;
      }
    } else if (row) setSelected(row.entry.path);
    setMenu({ x, y, target: row ? { kind: "entry", entry: row.entry } : { kind: "root" } });
  };

  // ---- Moving by dragging with the pointer (AC-M3-35, D-033) ----

  const drag = useRef<{
    /** The pressed row, or every selected entry when it is part of a multi-selection (T-INV-60). */
    sources: readonly FileItem[];
    x: number;
    y: number;
    moving: boolean;
    hover: { dir: string; timer: ReturnType<typeof setTimeout> } | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const pointerFocus = useRef(false);
  const [dragging, setDragging] = useState<ReadonlySet<string>>(NOTHING);

  const endDrag = () => {
    if (drag.current?.hover) clearTimeout(drag.current.hover.timer);
    drag.current = null;
    setDragging(NOTHING);
    setDropTarget(null);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    suppressClick.current = false;
    if (e.button !== 0 || rename || creating) return;
    const rowEl = (e.target as Element).closest<HTMLElement>("[data-path]");
    const path = rowEl?.dataset.path;
    if (!path) return;
    const row = rows.find((r) => r.entry.path === path);
    if (!row) return;
    const entries =
      isMulti(selection) && selection.paths.includes(path) ? selectedEntries() : [row.entry];
    drag.current = {
      sources: entries.map((en) => ({ path: en.path, isDir: en.kind === "dir" && !en.symlink })),
      x: e.clientX,
      y: e.clientY,
      moving: false,
      hover: null,
    };
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      // No button down any more: the release was lost (window switch, compositor grab) (F-T-M3-06-05).
      if (e.buttons === 0) {
        endDrag();
        return;
      }
      if (!d.moving) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
        d.moving = true;
        setDragging(new Set(d.sources.map((src) => src.path)));
      }
      const target = dropFolderAt(
        document.elementFromPoint?.(e.clientX, e.clientY) ?? null,
        treeRef.current,
      );
      setDropTarget(target);
      // Hovering a collapsed folder expands it after a moment.
      if (d.hover?.dir !== target) {
        if (d.hover) clearTimeout(d.hover.timer);
        d.hover =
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
    };
    const onUp = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const wasMoving = d.moving;
      const under = wasMoving ? (document.elementFromPoint?.(e.clientX, e.clientY) ?? null) : null;
      const target = wasMoving ? dropFolderAt(under, treeRef.current) : null;
      endDrag();
      // Released over the other root's tree: refused with the reason (D-116).
      if (wasMoving && target === null && otherTree(under, treeRef.current))
        servicesRef.current.notify(CROSS_ROOT_REFUSAL);
      if (!wasMoving) return;
      // The click that may follow this release is not a click on a row; if none follows (released outside the
      // tree), the flag must not swallow the next real click (F-T-M3-06-04).
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      if (target !== null) void moveIntoRef.current(d.sources, target);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && drag.current?.moving) {
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
        endDrag();
      }
    };
    const cancel = () => {
      if (drag.current) endDrag();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKey);
      if (drag.current?.hover) clearTimeout(drag.current.hover.timer);
      drag.current = null;
    };
  }, [setExplorer]);
  const moveIntoRef = useRef(moveInto);
  moveIntoRef.current = moveInto;

  // Stable callbacks for the memoised rows.
  const openRef = useRef(open);
  openRef.current = open;
  const commitRef = useRef(commitRename);
  commitRef.current = commitRename;
  // Ctrl+click toggles a row in the selection, Shift+click selects the range from the anchor; neither opens (T-INV-60).
  const clickRef = useRef<(row: Row, mods: ClickMods) => void>(() => undefined);
  clickRef.current = (row: Row, mods: ClickMods) => {
    if (mods.ctrl) setSelection((s) => toggleSelected(s, row.entry.path));
    else if (mods.shift) setSelection((s) => extendTo(s, order, row.entry.path));
    else {
      setSelected(row.entry.path);
      openRef.current(row);
    }
  };
  const onRowClick = useCallback((row: Row, mods: ClickMods) => clickRef.current(row, mods), []);
  // A double click on a file keeps its tab (the clicks before it opened the preview, REQ-DOC-18).
  const keepRef = useRef<(row: Row) => void>(() => undefined);
  keepRef.current = (row: Row) => {
    if (row.usable && row.entry.kind === "file" && !row.expandable)
      services.openFile(projectId, row.entry.path, { preview: false });
  };
  const onRowDoubleClick = useCallback((row: Row) => keepRef.current(row), []);
  const onRenameCommit = useCallback((entry: DirEntry, name: string) => {
    void commitRef.current(entry, name);
  }, []);
  const onRenameCancel = useCallback((byKey: boolean) => {
    setRename(null);
    if (byKey) treeRef.current?.focus();
  }, []);

  // A folder changed elsewhere (a document saved as a new file): re-list it if it is shown (F-T-M3-07-06).
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  useEffect(
    () =>
      services.changes?.subscribe(projectId, (dir) => {
        if (cacheRef.current.has(dir)) load(dir, true);
      }),
    [services.changes, projectId, load],
  );

  // Tell the save dialog which folder the Explorer points at.
  const selectedRow = rows.find((r) => r.entry.path === selected);
  const selectedIsDir = selectedRow?.expandable ?? false;
  useEffect(() => {
    services.selected(projectId, selected, selectedIsDir);
  }, [services, projectId, selected, selectedIsDir]);

  // Native drops: highlight the folder under the pointer; on drop, import there or discard the token.
  const dropRef = useRef<(m: DropMessage) => void>(() => undefined);
  dropRef.current = (m: DropMessage) => {
    const targetAt = (p: { x: number; y: number }) =>
      dropFolderAt(document.elementFromPoint?.(p.x, p.y) ?? null, treeRef.current);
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
        // Over another root's tree (the AI workspace node): that tree imports it (T-M5-07).
        const p = m.drop.position;
        if (otherTree(document.elementFromPoint?.(p.x, p.y) ?? null, treeRef.current)) return;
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
          // What was copied is named (F-M3-S-03: a drag from a web page could carry files the user did not mean);
          // one notice for all items that were not copied (F-T-M3-03-08).
          if (result.copied.length > 0) {
            const copied = result.copied;
            const names = copied.slice(0, 3).map(displayName).join(", ");
            const more = copied.length > 3 ? ` and ${copied.length - 3} more` : "";
            services.notify(
              `Copied ${names}${more} into ${target === "" ? scope.rootName : shownPath(target)}`,
              "info",
            );
          }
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
      setDropTarget(null); // switched away mid-drag: no stale highlight (F-T-M3-03-11)
      return;
    }
    return services.drops.subscribe((m) => dropRef.current(m));
  }, [active, services.drops]);

  // Virtualisation: the visible window of the scroll container.
  useLayoutEffect(() => {
    const el = treeRef.current;
    if (!el) return;
    // While hidden (a search shows its results) the last window is kept: no height would mean "render everything"
    // (F-T-M3-11-03).
    const measure = () =>
      setView((v) =>
        el.clientHeight === 0 && v.height > 0 ? v : { top: el.scrollTop, height: el.clientHeight },
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Shown again after a search: back to where it was scrolled.
  const hidden = replacement !== null;
  useLayoutEffect(() => {
    const el = treeRef.current;
    if (el && !hidden && el.scrollTop !== view.top) el.scrollTop = view.top;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);

  // A tab switch selects the file's row only when it is already in the tree (D-038, F-M3-R-05).
  useEffect(() => {
    if (activePath !== null && rows.some((r) => r.entry.path === activePath))
      setSelected(activePath);
    // Only when the active file changes, not on every listing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath]);

  // Reveal requests (D-038): expand the ancestors and list them again (the file may be newer than the listings, e.g.
  // a search hit); the row is selected once its folder is listed.
  // A path that never appears (a cut-off listing) is given up after a while, so a later change cannot jump to it
  // (F-T-M3-11-04).
  const pendingReveal = useRef<{ path: string; until: number } | null>(null);
  useEffect(() => {
    if (!revealRequest) return;
    pendingReveal.current = { path: revealRequest.path, until: Date.now() + 5000 };
    setExplorer((s) => {
      const next = reveal(s.expanded, revealRequest.path);
      return next.length === s.expanded.length ? s : { ...s, expanded: next };
    });
    for (const dir of ["", ...ancestorsOf(revealRequest.path)]) {
      if (cache.has(dir)) load(dir, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest?.seq]);
  useEffect(() => {
    const pending = pendingReveal.current;
    if (pending === null) return;
    if (Date.now() > pending.until) pendingReveal.current = null;
    else if (rows.some((r) => r.entry.path === pending.path)) {
      pendingReveal.current = null;
      setSelected(pending.path);
    }
  }, [rows, setSelected]);

  // Keep the selected row in view (it may not be rendered yet, so scroll by its index); again when the tree is shown.
  useEffect(() => {
    const el = treeRef.current;
    if (!el || selected === null || el.clientHeight === 0) return;
    const index = items.findIndex((i) => i.kind === "row" && i.row.entry.path === selected);
    if (index < 0) return;
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
      el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
    }
  }, [selected, items, view.height]);

  // Without a measured height (not laid out yet, tests) everything is rendered.
  const [windowFirst, windowLast] =
    view.height > 0
      ? [
          Math.max(0, Math.floor(view.top / ROW_HEIGHT) - OVERSCAN),
          Math.min(items.length, Math.ceil((view.top + view.height) / ROW_HEIGHT) + OVERSCAN),
        ]
      : [0, items.length];
  // A rename or create field stays rendered when it is scrolled out of the window, so its input keeps the typed text
  // and the focus (F-M3-Q-04).
  const editing = items.findIndex(
    (i) =>
      i.kind === "create" ||
      (rename !== null && i.kind === "row" && i.row.entry.path === rename.path),
  );
  const first = editing < 0 ? windowFirst : Math.min(windowFirst, editing);
  const last = editing < 0 ? windowLast : Math.max(windowLast, editing + 1);
  const rowIds = useMemo(() => {
    const ids = new Map<string, string>();
    rows.forEach((r, i) => ids.set(r.entry.path, `${idPrefix}-${i}`));
    return ids;
  }, [rows, idPrefix]);
  const rendered = items.slice(first, last);
  const activeId =
    selected !== null && rendered.some((i) => i.kind === "row" && i.row.entry.path === selected)
      ? rowIds.get(selected)
      : undefined;

  const rootState = cache.get("");

  return (
    <div className="explorer">
      {replacement}
      <div
        ref={treeRef}
        hidden={hidden}
        className={`explorer__tree${dropTarget === "" ? " explorer__tree--drop-target" : ""}`}
        role="tree"
        aria-label={scope.label}
        aria-multiselectable="true"
        data-explorer-tree={scope.idPrefix}
        tabIndex={0}
        aria-activedescendant={activeId}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          // Focusing the tree from the keyboard with nothing selected selects the first row (WAI-ARIA tree pattern);
          // focus from a click selects the clicked row instead.
          if (pointerFocus.current) return;
          if (e.target === e.currentTarget && selected === null && rows[0]) {
            // Selected rows without a focus (the focused one went away) keep their selection.
            const first = rows.find((r) => selection.paths.includes(r.entry.path)) ?? rows[0];
            setSelection((s) =>
              s.paths.length > 0 ? moveFocus(s, first.entry.path) : selectOnly(first.entry.path),
            );
          }
        }}
        onMouseDown={() => {
          pointerFocus.current = true;
          setTimeout(() => (pointerFocus.current = false), 0);
        }}
        onScroll={(e) =>
          setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })
        }
        onPointerDown={onPointerDown}
        onClickCapture={(e) => {
          // The click that ends a drag is not a click on the row.
          if (suppressClick.current) {
            suppressClick.current = false;
            e.stopPropagation();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          const path = (e.target as Element).closest<HTMLElement>("[data-path]")?.dataset.path;
          openMenu(path ?? null, e.clientX, e.clientY);
        }}
      >
        <div role="none" style={{ height: first * ROW_HEIGHT }} />
        {rendered.map((item) =>
          item.kind === "create" ? (
            <CreateRow
              key={item.key}
              depth={item.depth}
              kind={creating?.kind ?? "file"}
              error={creating?.error ?? null}
              onCommit={(name) => void commitCreate(name)}
              onCancel={(byKey) => {
                setCreating(null);
                if (byKey) treeRef.current?.focus();
              }}
            />
          ) : item.kind === "row" ? (
            <TreeRow
              key={item.key}
              id={rowIds.get(item.row.entry.path)!}
              item={item}
              selected={selection.paths.includes(item.row.entry.path)}
              focused={item.row.entry.path === selected}
              cut={
                clipboard?.mode === "cut" &&
                clipboard.items.some((i) => i.path === item.row.entry.path)
              }
              dragged={dragging.has(item.row.entry.path)}
              dropTarget={
                dropTarget !== null && dropTarget !== "" && item.row.entry.path === dropTarget
              }
              rename={rename?.path === item.row.entry.path ? rename : null}
              onClick={onRowClick}
              onDoubleClick={onRowDoubleClick}
              onRenameCommit={onRenameCommit}
              onRenameCancel={onRenameCancel}
              outsideOf={scope.outsideOf}
              badges={rowBadges(
                badges,
                item.row.entry.path,
                item.row.entry.name,
                item.row.entry.kind === "dir",
              )}
            />
          ) : (
            <div
              key={item.key}
              role="treeitem"
              aria-disabled="true"
              aria-level={item.depth + 1}
              className={`explorer__message${item.error ? " explorer__message--error" : ""}`}
              style={{ paddingLeft: 6 + item.depth * INDENT + 14 }}
            >
              {item.text}
            </div>
          ),
        )}
        <div role="none" style={{ height: (items.length - last) * ROW_HEIGHT }} />
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => {
            setMenu(null);
            // Back to the tree (WAI-ARIA menu pattern), unless the action opened a field or a dialog.
            setTimeout(() => {
              if (document.activeElement === document.body) treeRef.current?.focus();
            }, 0);
          }}
          items={menuActions(menu.target)
            .filter((action) => !scope.hide.includes(action))
            .filter((action) => action !== "showHistory" || services.openHistory !== undefined)
            .filter((action) => action !== "searchInFolder" || onSearchInFolder !== undefined)
            .map((action) => ({
              label: menuLabel(action, menu.target),
              hint: MENU_HINTS[action],
              disabled: action === "paste" && !canPaste(menu.target),
              onSelect: () => run(action, menu.target),
            }))}
        />
      )}
      {trashing && (
        <DialogCard
          modal
          tone="warning"
          titleId={`trash-question-${scope.idPrefix}`}
          title={`Move ${itemsName(trashing.map((t) => displayName(t.name)))} to the trash?`}
          onEscape={() => {
            setTrashing(null);
            focusAfterDialog(() => treeRef.current);
          }}
          actions={
            <>
              <DialogButton kind="danger" onClick={() => void trash(trashing)}>
                {trashing.length > 1 ? `Move ${trashing.length} items to trash` : "Move to trash"}
              </DialogButton>
              {/* The safe answer has the focus: Enter moves nothing. */}
              <DialogButton
                autoFocus
                onClick={() => {
                  setTrashing(null);
                  focusAfterDialog(() => treeRef.current);
                }}
              >
                Cancel
              </DialogButton>
            </>
          }
        >
          {/* Several: what goes, so a stray Ctrl+A or Shift+click is seen before it is too late. */}
          {trashing.length > 1 && (
            <p>
              {listed(
                trashing.map((t) => displayName(t.name)),
                5,
              )}
            </p>
          )}
        </DialogCard>
      )}
      <div className="explorer__status" role="status" hidden={hidden}>
        {importing
          ? importing.total > 0
            ? `Copying ${importing.copied} of ${importing.total}…`
            : "Copying…"
          : rootState?.status === "loaded" && items.length === 0
            ? showExcluded
              ? "The folder is empty."
              : "No files to show."
            : ""}
      </div>
    </div>
  );
}

/** What a row is, beyond its name: "link outside the project, cannot be opened", "excluded", … */
function describe(
  e: DirEntry,
  outsideOf: string,
  badges: readonly FolderBadge[] | null,
): string | undefined {
  const notes = [
    badges && badges.length > 0 && badgeText(badges),
    e.symlink &&
      (e.outsideRoot
        ? `link outside ${outsideOf}, cannot be opened`
        : e.broken
          ? "broken link"
          : "symbolic link"),
    e.excluded && "excluded",
  ].filter(Boolean);
  return notes.length > 0 ? notes.join(", ") : undefined;
}

/** The modifiers of a click on a row. */
interface ClickMods {
  ctrl: boolean;
  shift: boolean;
}

interface TreeRowProps {
  id: string;
  item: Extract<Item, { kind: "row" }>;
  selected: boolean;
  /** The row the keyboard is on (outlined while the tree has the focus). */
  focused: boolean;
  /** Cut and waiting for Paste. */
  cut: boolean;
  /** Being dragged. */
  dragged: boolean;
  dropTarget: boolean;
  rename: Rename | null;
  onClick(row: Row, mods: ClickMods): void;
  onDoubleClick(row: Row): void;
  onRenameCommit(entry: DirEntry, name: string): void;
  onRenameCancel(byKey: boolean): void;
  /** What a link leads out of ("the project"). */
  outsideOf: string;
  /** Badges on this row ("AI workspace", D-138; a worktree's branch, T-UX-02). */
  badges: readonly FolderBadge[] | null;
}

const TreeRow = memo(function TreeRow({
  id,
  item,
  selected,
  focused,
  cut,
  dragged,
  dropTarget,
  rename,
  onClick,
  onDoubleClick,
  onRenameCommit,
  onRenameCancel,
  outsideOf,
  badges,
}: TreeRowProps) {
  useIconTheme();
  const { row, posinset, setsize } = item;
  const { entry, depth, expandable, expanded, usable } = row;
  const note = describe(entry, outsideOf, badges);
  const shown = displayName(entry.name);
  const classes = [
    "explorer__row",
    selected && "explorer__row--selected",
    focused && "explorer__row--focus",
    dropTarget && "explorer__row--drop-target",
    (cut || dragged) && "explorer__row--cut",
    entry.excluded && "explorer__row--excluded",
    !usable && "explorer__row--unusable",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      id={id}
      role="treeitem"
      className={classes}
      data-path={entry.path}
      data-kind={entry.kind}
      aria-label={note ? `${shown}, ${note}` : shown}
      aria-level={depth + 1}
      aria-posinset={posinset}
      aria-setsize={setsize}
      aria-selected={selected}
      aria-expanded={expandable ? expanded : undefined}
      aria-disabled={usable ? undefined : true}
      title={note ? `${shown} (${note})` : undefined}
      style={{ paddingLeft: 6 + depth * INDENT }}
      onClick={
        rename
          ? undefined
          : (e) => onClick(row, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })
      }
      onDoubleClick={rename ? undefined : () => onDoubleClick(row)}
    >
      <span className="explorer__twisty" aria-hidden="true">
        {expandable ? (expanded ? "▾" : "▸") : ""}
      </span>
      <img
        className="explorer__icon"
        src={iconFor(entry.name, entry.kind === "dir" && usable ? "dir" : "file", expanded)}
        alt=""
        width={16}
        height={16}
      />
      {rename ? (
        <RenameInput
          entry={entry}
          error={rename.error}
          onCommit={onRenameCommit}
          onCancel={onRenameCancel}
        />
      ) : (
        <span className="explorer__name">{shown}</span>
      )}
      {entry.symlink && (
        <span className="explorer__link" aria-hidden="true">
          ↪
        </span>
      )}
      {badges && <Badges badges={badges} />}
    </div>
  );
});

interface RenameInputProps {
  entry: DirEntry;
  error: string | null;
  onCommit(entry: DirEntry, name: string): void;
  onCancel(byKey: boolean): void;
}

function RenameInput({ entry, error, onCommit, onCancel }: RenameInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  // Focus and select the stem once, when the field opens; a refresh meanwhile must not reselect (F-T-M3-05-14).
  const initial = useRef(entry);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    const [start, end] = stemSelection(initial.current.name, initial.current.kind === "dir");
    input.setSelectionRange(start, end);
  }, []);
  return (
    <span className="explorer__rename">
      <input
        ref={ref}
        className="explorer__rename-input"
        aria-label={`New name for ${displayName(entry.name)}`}
        aria-invalid={error !== null}
        defaultValue={entry.name}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat) onCommit(entry, e.currentTarget.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel(true);
          }
        }}
        // Leaving the field (another window, a click elsewhere, WebDriver's clear) saves a changed name and cancels an
        // unchanged one, as in VS Code; focus is not pulled back (F-T-M3-05-03).
        onBlur={(e) =>
          e.currentTarget.value === entry.name
            ? onCancel(false)
            : onCommit(entry, e.currentTarget.value)
        }
      />
      {error && (
        <span className="explorer__rename-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

interface CreateRowProps {
  depth: number;
  kind: "file" | "dir";
  error: string | null;
  onCommit(name: string): void;
  onCancel(byKey: boolean): void;
}

/** The name field of a new file or folder (AC-M3-15); an error keeps it open. */
function CreateRow({ depth, kind, error, onCommit, onCancel }: CreateRowProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      className="explorer__row explorer__row--create"
      role="none"
      style={{ paddingLeft: 6 + depth * INDENT }}
    >
      <span className="explorer__twisty" aria-hidden="true" />
      <img
        className="explorer__icon"
        src={iconFor("", kind === "dir" ? "dir" : "file")}
        alt=""
        width={16}
        height={16}
      />
      <span className="explorer__rename">
        <input
          ref={ref}
          className="explorer__rename-input"
          aria-label={kind === "dir" ? "Name of the new folder" : "Name of the new file"}
          aria-invalid={error !== null}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              if (!e.repeat) onCommit(e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel(true);
            }
          }}
          onBlur={(e) =>
            e.currentTarget.value === "" ? onCancel(false) : onCommit(e.currentTarget.value)
          }
        />
        {error && (
          <span className="explorer__rename-error" role="alert">
            {error}
          </span>
        )}
      </span>
    </div>
  );
}
