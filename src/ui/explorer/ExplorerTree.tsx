// The model is in src/state/explorer.ts. Here: the selection, the keys and what is drawn; the listings, what is done
// with the files and what is dropped have hooks of their own. Rows have a fixed height and only those in view are
// rendered.
import { isTyping, typedMatch } from "../common/rowKeys";
import { treeStep } from "../common/treeKeys";
import { ROW_HEIGHT, rowsOfPage, scrollRowIntoView, useRowWindow } from "../common/useRowWindow";
import {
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
import type { DirEntry } from "../../ipc/types";
import { displayName, reveal, ancestorsOf, type Item, type Row } from "../../state/explorer";
import {
  itemsName,
  KODARE_FOLDER,
  listed,
  menuActions,
  menuLabel,
  MENU_HINTS,
  refusedInKodare,
  type MenuAction,
  type MenuTarget,
} from "../../state/explorerActions";
import {
  extendTo,
  isMulti,
  moveFocus,
  pruneSelection,
  selectAll,
  selectMany,
  selectOnly,
  toggleSelected,
  topLevel,
  type TreeSelection,
} from "../../state/explorerSelection";
import type { ExplorerState } from "../../state/projects";
import { NO_BADGES, rowBadges, type BadgeMap } from "../../state/folderBadges";
import { ContextMenu, isMenuKey } from "../ContextMenu";
import { commandKey, otherModifier } from "../../state/platform";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import type { ExplorerServices } from "./ExplorerHost";
import { CreateRow, INDENT, TreeRow, type ClickMods } from "./ExplorerRows";
import { useFileActions } from "./useFileActions";
import { useListings } from "./useListings";
import { useTreeDrop } from "./useTreeDrop";
import { monotonic } from "../../text/when";
import { isPath, keep, readKept } from "../../state/keptView";
import { useKeptScroll } from "../useKept";

export interface ExplorerTreeProps {
  projectId: string;
  /** Absolute, for "Copy path". */
  root?: string;
  /** Only the active project's tree takes native drops. */
  active?: boolean;
  explorer: ExplorerState;
  updateExplorer(id: string, fn: (e: ExplorerState) => ExplorerState): void;
  services: ExplorerServices;
  /**
   * Shown in the tree's place while a search shows its results; the tree stays mounted and keeps
   * its state.
   */
  replacement?: ReactNode;
  /** The active document's file: selected when its row is in the tree, nothing is expanded. */
  activePath?: string | null;
  /** Expands its ancestors, selects it and scrolls it into view. A new `seq` repeats it. */
  revealRequest?: { path: string; seq: number } | null;
  /** For another root's tree (the AI workspace node). */
  scope?: TreeScope;
  /** By wire path. */
  badges?: BadgeMap;
  onFind?(): void;
  /** Without it the menu has no "Search in folder…". */
  onSearchInFolder?(path: string): void;
}

export interface TreeScope {
  idPrefix: string;
  label: string;
  /** In messages ("the project folder"). */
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

const OVERSCAN = 20;
/** File names are longer to type than the words of a menu. */
const TYPED_MS = 700;
/** With Shift they select a range, with Ctrl they keep the selection. */
const MOVES = ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"];
/** ms; its folders are listed one after another. */
const KEPT_ROW_MS = 10_000;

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
  const scope = scopeProp ?? PROJECT_SCOPE(projectId);
  const idPrefix = scope.idPrefix;
  // `selected` is the row the keyboard is on; `selection.paths` are the selected rows.
  const keptKey = scopeProp ? "aiws" : "files";
  const [saved] = useState(() => ({
    row: readKept(projectId, `${keptKey}.row`, isPath),
    until: monotonic() + KEPT_ROW_MS,
  }));
  const [selection, setSelection] = useState<TreeSelection>(() => selectOnly(saved.row));
  const selected = selection.focus;
  const setSelected = useCallback((path: string | null) => setSelection(selectOnly(path)), []);
  const [menu, setMenu] = useState<{ x: number; y: number; target: MenuTarget } | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  // Read by callbacks that outlive a render (a slow listing, a pending rename): a caller passing a
  // new function each render does not reload the tree.
  const update = useRef(updateExplorer);
  update.current = updateExplorer;
  const setExplorer = useCallback(
    (fn: (e: ExplorerState) => ExplorerState) => update.current(projectId, fn),
    [projectId],
  );
  const listings = useListings(projectId, services, explorer.expanded, setExplorer);
  const { cache, items: baseItems, rows, load, toggle, refresh } = listings;
  useKeptScroll(projectId, `${keptKey}.scroll`, treeRef);
  useEffect(() => keep(projectId, `${keptKey}.row`, selected), [projectId, keptKey, selected]);

  const open = (row: Row) => {
    if (!row.usable) return;
    if (row.expandable) toggle(row.entry.path);
    else if (row.entry.kind === "file")
      services.openFile(projectId, row.entry.path, { preview: true });
  };

  // Entries an operation just made are selected before their folder is listed again; kept until
  // they are shown, for a while at most.
  const awaited = useRef<{ paths: ReadonlySet<string>; until: number } | null>(
    saved.row === null ? null : { paths: new Set([saved.row]), until: saved.until },
  );
  const selectNew = (paths: readonly string[]) => {
    awaited.current = { paths: new Set(paths), until: monotonic() + 5000 };
    setSelection(selectMany(paths));
  };
  const files = useFileActions({
    projectId,
    root,
    rootName: scope.rootName,
    services,
    listings,
    setExplorer,
    selectNew,
    treeRef,
    onSearchInFolder,
  });
  const { rename, setRename, endRename, commitRename } = files;
  const { clipboard, creating, setCreating, trashing, setTrashing, run } = files;
  const { dropTarget, importing, dragging, begin, suppressClick } = useTreeDrop({
    projectId,
    active,
    rootName: scope.rootName,
    services,
    listings,
    setExplorer,
    moveInto: files.moveInto,
    tellLeftOut: files.tellLeftOut,
    treeRef,
  });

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
  // While hidden the last window is kept: no height would mean "render everything".
  const {
    first: windowFirst,
    last: windowLast,
    view,
    measure,
  } = useRowWindow(treeRef, ROW_HEIGHT, items.length, OVERSCAN, { keepWhenHidden: true });

  // A selection or rename whose row disappeared is dropped, so the keyboard never waits for an
  // input that is not there.
  useEffect(() => {
    if (cache.get("")?.status !== "loaded") return;
    const paths = new Set(rows.map((r) => r.entry.path));
    const wait = awaited.current;
    if (wait && (monotonic() > wait.until || [...wait.paths].every((p) => paths.has(p))))
      awaited.current = null;
    const keep = awaited.current ? new Set([...paths, ...awaited.current.paths]) : paths;
    const pruned = pruneSelection(selection, keep);
    if (pruned !== selection) setSelection(pruned);
    if (rename !== null && !paths.has(rename.path)) setRename(null);
  }, [cache, rows, selection, rename, setRename]);

  const order = useMemo(() => rows.map((r) => r.entry.path), [rows]);
  /** In the shown order, none inside another selected folder. */
  const selectedEntries = (): DirEntry[] => {
    const byPath = new Map(rows.map((r) => [r.entry.path, r.entry]));
    return topLevel(selection.paths, order).flatMap((p) => byPath.get(p) ?? []);
  };
  /** The selected entries, or the focused row when it is not selected. */
  const keyTarget = (): Extract<MenuTarget, { kind: "entry" | "entries" }> | null => {
    const entries = selectedEntries();
    if (entries.length > 1) return { kind: "entries", entries };
    const entry = rows.find((r) => r.entry.path === (entries[0]?.path ?? selected))?.entry;
    return entry ? { kind: "entry", entry } : null;
  };

  // Characters typed within a moment of each other form one text.
  const typed = useRef({ text: "", at: 0 });
  const stepOf = (key: string) => {
    const at = rows.findIndex((r) => r.entry.path === selected);
    const all = rows.map((r) => ({ ...r, opens: r.usable && r.entry.kind === "file" }));
    const step = treeStep(all, at, key, rowsOfPage(treeRef.current));
    return step && { kind: step.kind, path: rows[step.at]!.entry.path };
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (rename || creating) return;
    const target = keyTarget();
    if (isMenuKey(e)) {
      e.preventDefault();
      const el =
        selected === null
          ? null
          : treeRef.current?.querySelector(`[data-path="${CSS.escape(selected)}"]`);
      const r = (el ?? treeRef.current)?.getBoundingClientRect();
      setMenu({ x: r?.left ?? 0, y: r?.bottom ?? 0, target: target ?? { kind: "root" } });
      return;
    }
    // Cmd on macOS.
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
      // Ctrl+arrows move the focus and keep the selection (Ctrl+Space then adds rows that are
      // apart).
      if (MOVES.includes(e.key)) {
        const action = stepOf(e.key);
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
    if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && MOVES.includes(e.key)) {
      const action = stepOf(e.key);
      if (action?.kind === "select") {
        e.preventDefault();
        setSelection((s) => extendTo(s, order, action.path));
      }
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // A space only continues a text; alone it starts no name.
      if (e.key === " " && !isTyping(typed.current, TYPED_MS)) return;
      e.preventDefault();
      const labels = rows.map((r) => displayName(r.entry.name));
      const at = rows.findIndex((r) => r.entry.path === selected);
      const to = rows[typedMatch(typed.current, e.key, labels, at, TYPED_MS)];
      if (to) setSelected(to.entry.path);
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key === "Escape" && isMulti(selection)) {
      e.preventDefault();
      setSelected(selected);
      return;
    }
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
    const action = stepOf(e.key);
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

  // The name field must be rendered to take the focus.
  useEffect(() => {
    const el = treeRef.current;
    if (!creating || !el || el.clientHeight === 0) return;
    const index = items.findIndex((i) => i.kind === "create");
    if (index < 0) return;
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop || top + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 2);
      measure();
    }
  }, [creating, items, measure]);

  /**
   * `path` null: the root. A row of a multi-selection opens the menu for all selected entries; any
   * other row is selected alone first.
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

  const pointerFocus = useRef(false);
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
    begin(
      {
        sources: entries.map((en) => ({ path: en.path, isDir: en.kind === "dir" && !en.symlink })),
      },
      e,
    );
  };
  const openRef = useRef(open);
  openRef.current = open;
  const commitRef = useRef(commitRename);
  commitRef.current = commitRename;
  // Ctrl+click toggles a row, Shift+click selects the range from the anchor; neither opens.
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
  // The clicks before a double click opened the preview.
  const keepRef = useRef<(row: Row) => void>(() => undefined);
  keepRef.current = (row: Row) => {
    if (row.usable && row.entry.kind === "file" && !row.expandable)
      services.openFile(projectId, row.entry.path, { preview: false });
  };
  const onRowDoubleClick = useCallback((row: Row) => keepRef.current(row), []);
  const onRenameCommit = useCallback((entry: DirEntry, name: string, byKey: boolean) => {
    void commitRef.current(entry, name, byKey);
  }, []);
  const onRenameCancel = endRename;

  // The save dialog starts in the folder the Explorer points at.
  const selectedRow = rows.find((r) => r.entry.path === selected);
  const selectedIsDir = selectedRow?.expandable ?? false;
  useEffect(() => {
    services.selected(projectId, selected, selectedIsDir);
  }, [services, projectId, selected, selectedIsDir]);

  // Shown again after a search: back to where it was scrolled.
  const hidden = replacement !== null;
  useLayoutEffect(() => {
    const el = treeRef.current;
    if (el && !hidden && el.scrollTop !== view.top) el.scrollTop = view.top;
    // Only when the list is shown again (`hidden`), not on every scroll position saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);

  // The document that is active again after a restart does not take the kept row's place.
  const restoring = useRef(saved.row !== null);
  useEffect(() => {
    if (activePath === null) return;
    const restored = restoring.current && monotonic() < saved.until;
    restoring.current = false;
    if (!restored && rows.some((r) => r.entry.path === activePath)) setSelected(activePath);
    // Only when the active file changes, not on every listing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath]);

  // The ancestors are listed again (the file may be newer than the listings). A path that never
  // appears is given up after a while, so a later change cannot jump to it.
  const pendingReveal = useRef<{ path: string; until: number } | null>(null);
  useEffect(() => {
    if (!revealRequest) return;
    pendingReveal.current = { path: revealRequest.path, until: monotonic() + 5000 };
    setExplorer((s) => {
      const next = reveal(s.expanded, revealRequest.path);
      return next.length === s.expanded.length ? s : { ...s, expanded: next };
    });
    for (const dir of ["", ...ancestorsOf(revealRequest.path)]) {
      if (cache.has(dir)) load(dir, true);
    }
    // Only on a new request (`seq`); `cache`, `load` and `rows` are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest?.seq]);
  useEffect(() => {
    const pending = pendingReveal.current;
    if (pending === null) return;
    if (monotonic() > pending.until) pendingReveal.current = null;
    else if (rows.some((r) => r.entry.path === pending.path)) {
      pendingReveal.current = null;
      setSelected(pending.path);
    }
  }, [rows, setSelected]);

  // It may not be rendered yet, so scroll by its index. The kept row comes with its own scroll
  // position.
  const keptRow = useRef(saved.row);
  useEffect(() => {
    if (selected === keptRow.current) return;
    keptRow.current = null;
    const el = treeRef.current;
    if (!el || selected === null || el.clientHeight === 0) return;
    const index = items.findIndex((i) => i.kind === "row" && i.row.entry.path === selected);
    if (index < 0) return;
    scrollRowIntoView(el, index);
  }, [selected, items, view.height]);

  // A rename or create field stays rendered when it is scrolled out of the window, so its input
  // keeps the typed text and the focus.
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
          // Keyboard focus with nothing selected selects the first row (WAI-ARIA tree pattern);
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
        onScroll={measure}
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
        <div role="group" style={{ height: first * ROW_HEIGHT }} />
        {rendered.map((item) =>
          item.kind === "create" ? (
            <CreateRow
              key={item.key}
              depth={item.depth}
              kind={creating?.kind ?? "file"}
              error={creating?.error ?? null}
              onCommit={(name) => void files.commitCreate(name)}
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
              dimmed={!scopeProp && item.row.entry.path === KODARE_FOLDER}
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
        <div role="group" style={{ height: (items.length - last) * ROW_HEIGHT }} />
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          back={() => treeRef.current}
          onClose={() => setMenu(null)}
          items={menuActions(menu.target)
            .filter((action) => !scope.hide.includes(action))
            .filter((action) => scopeProp || !refusedInKodare(menu.target).includes(action))
            .filter((action) => action !== "showHistory" || services.openHistory !== undefined)
            .filter((action) => action !== "searchInFolder" || onSearchInFolder !== undefined)
            .map((action) => ({
              label: menuLabel(action, menu.target),
              hint: MENU_HINTS[action],
              disabled: action === "paste" && !files.canPaste(menu.target),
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
          onEscape={files.keepAll}
          actions={
            <>
              <Button kind="danger" onClick={() => void files.trash(trashing)}>
                {trashing.length > 1 ? `Move ${trashing.length} items to trash` : "Move to trash"}
              </Button>
              {/* The safe answer has the focus: Enter moves nothing. */}
              <Button autoFocus onClick={files.keepAll}>
                Cancel
              </Button>
            </>
          }
        >
          {/* A stray Ctrl+A or Shift+click is seen before it is too late. */}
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
            ? "No files"
            : ""}
      </div>
    </div>
  );
}
