// The tree view of a structured file (REQ-DOC-19, -21; AC-M4-17, -19): collapsible rows with typed values and sizes,
// expand / collapse all, a filter keeping matches and their parents, Copy value / Copy path, and for CSS a click on a
// declaration opens Edit at its line. Rows are virtualised with a fixed height (like the CSV table), so a large array
// stays fast; the expanded nodes and the first row are the tab's (`TreeState`), kept across tab switches and restarts.
// Keyboard: the tree pattern (arrows, Home / End, Page Up / Down, Enter, Ctrl+C, the context-menu key).
import {
  memo,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ContextMenu, type MenuItem } from "../../ContextMenu";
import { isCustomProperty } from "./css";
import {
  copyValue,
  isContainer,
  setOpen,
  sizeHint,
  toggled,
  visibleRows,
  type Row,
  type Tree,
  type TreeNode,
  type TreeState,
} from "./model";
import { scrollReporter } from "../scrollReporter";

/** Row height in px; must match `.tree__row` in shell.css. */
export const TREE_ROW_HEIGHT = 22;
const OVERSCAN = 30;
/** Rows rendered before the view is measured. */
export const UNMEASURED = 200;
const SHOWN = 300;
const TITLE = 2000;

export interface TreeViewProps {
  name: string;
  tree: Tree;
  /** The text the tree was parsed from (Copy value of a CSS rule). */
  source: string;
  state: TreeState;
  onState(next: TreeState): void;
  /** Opens the file in Edit at a line (CSS: a click on a declaration). */
  onOpenLine(line: number): void;
  onCopy(text: string, what: string): void;
}

const oneLine = (s: string) =>
  (s.length > SHOWN ? s.slice(0, SHOWN) + "…" : s).replace(/\r\n|\r|\n/g, " ⏎ ");

function Value({ node }: { node: TreeNode }) {
  if (node.type === "decl") {
    return (
      <>
        {node.colors?.map((c, i) => (
          <span key={i} className="tree__swatch" style={{ background: c }} aria-hidden="true" />
        ))}
        <span
          className="tree__value"
          title={node.value && node.value.length > 40 ? node.value.slice(0, TITLE) : undefined}
        >
          {oneLine(node.value ?? "")}
        </span>
        {node.important && <span className="tree__badge">!important</span>}
      </>
    );
  }
  const hint = sizeHint(node);
  if (hint !== null) return <span className="tree__size">{hint}</span>;
  if (node.value === undefined) return null;
  const shown = node.type === "string" ? `"${oneLine(node.value)}"` : oneLine(node.value);
  return (
    <>
      <span
        className={`tree__value tree__value--${node.type}`}
        title={
          node.value.length > 40 || /[\r\n]/.test(node.value)
            ? node.value.slice(0, TITLE)
            : undefined
        }
      >
        {shown}
      </span>
      <span className="tree__type">{node.type}</span>
    </>
  );
}

function Key({ node, kind }: { node: TreeNode; kind: Tree["kind"] }) {
  if (kind === "css") {
    const cls =
      node.type === "atrule"
        ? "tree__key tree__key--at"
        : node.type === "rule"
          ? "tree__key tree__key--selector"
          : isCustomProperty(String(node.key))
            ? "tree__key tree__key--custom"
            : "tree__key";
    return (
      <>
        <span className={cls}>{oneLine(String(node.key))}</span>
        {node.type === "decl" && <span className="tree__sep">: </span>}
      </>
    );
  }
  return (
    <>
      <span className={typeof node.key === "number" ? "tree__key tree__key--index" : "tree__key"}>
        {oneLine(String(node.key))}
      </span>
      <span className="tree__sep">: </span>
    </>
  );
}

const rowDomId = (base: string, i: number) => `${base}-r${i}`;

function TreeViewImpl({ name, tree, source, state, onState, onOpenLine, onCopy }: TreeViewProps) {
  const [filter, setFilter] = useState("");
  const deferred = useDeferredValue(filter);
  // Not on `state.top`: a scroll stop must not rebuild the rows (F-T-M4-11-09).
  const { all, flip } = state;
  const rows = useMemo(
    () => visibleRows(tree, { all, flip }, deferred),
    [tree, all, flip, deferred],
  );
  const filtering = deferred.trim() !== "";
  const matchCount = useMemo(
    () => (deferred.trim() ? rows.filter((r) => r.match).length : 0),
    [rows, deferred],
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIndex = Math.max(
    0,
    rows.findIndex((r) => r.id === activeId),
  );
  const [menu, setMenu] = useState<{ x: number; y: number; row: Row } | null>(null);
  const base = useId().replace(/:/g, "");
  const latest = useRef({ state, onState, filtering });
  latest.current = { state, onState, filtering };

  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  // Back to the saved first row.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (state.top > 0) el.scrollTop = state.top * TREE_ROW_HEIGHT;
    setView({ top: el.scrollTop, height: el.clientHeight });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const reporter = useMemo(
    () =>
      scrollReporter(
        () => {
          const el = scroller.current;
          return el ? Math.floor(el.scrollTop / TREE_ROW_HEIGHT) : null;
        },
        (top) => {
          const { state: s, onState: set, filtering: f } = latest.current;
          // The saved first row is a row of the whole tree, not of the filtered list (F-T-M4-11-08).
          if (!f && s.top !== top) set({ ...s, top });
        },
        state.top,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => reporter.dispose(), [reporter]);
  // The filter cleared: back to where the whole tree was.
  const wasFiltering = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (wasFiltering.current && !filtering && el) {
      el.scrollTop = latest.current.state.top * TREE_ROW_HEIGHT;
      setView({ top: el.scrollTop, height: el.clientHeight });
    }
    wasFiltering.current = filtering;
  }, [filtering]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setView({ top: el.scrollTop, height: el.clientHeight }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A parent the filter shows open stays open: toggling it would only change its hidden state (F-T-M4-11-02).
  const toggle = (row: Row) => {
    if (!row.forced) onState(toggled(state, row.id));
  };
  const open = (row: Row, value: boolean) => onState(setOpen(state, row.id, value));
  /** CSS: a declaration (or an at-rule without a block) opens Edit at its line. */
  const goesToLine = (row: Row) =>
    tree.kind === "css" && !isContainer(row.node) && row.node.line !== undefined;

  const activate = (i: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!row) return;
    setActiveId(row.id);
    const el = scroller.current;
    if (!el) return;
    const at = rows.indexOf(row) * TREE_ROW_HEIGHT;
    if (at < el.scrollTop) el.scrollTop = at;
    else if (at + TREE_ROW_HEIGHT > el.scrollTop + el.clientHeight)
      el.scrollTop = at + TREE_ROW_HEIGHT - el.clientHeight;
  };

  const menuItems = (row: Row): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: "Copy value",
        hint: "Ctrl+C",
        onSelect: () => onCopy(copyValue(row.node, tree.kind, source), "value"),
      },
      { label: "Copy path", onSelect: () => onCopy(row.path, "path") },
    ];
    if (row.node.line !== undefined) {
      const line = row.node.line;
      items.push({ label: `Edit at line ${line}`, onSelect: () => onOpenLine(line) });
    }
    if (isContainer(row.node) && !row.forced) {
      items.push({ label: row.expanded ? "Collapse" : "Expand", onSelect: () => toggle(row) });
    }
    return items;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const row = rows[activeIndex];
    const page = Math.max(
      1,
      Math.floor((scroller.current?.clientHeight ?? 0) / TREE_ROW_HEIGHT) - 1,
    );
    const key = e.key;
    if (key === "ArrowDown") activate(activeIndex + 1);
    else if (key === "ArrowUp") activate(activeIndex - 1);
    else if (key === "Home") activate(0);
    else if (key === "End") activate(rows.length - 1);
    else if (key === "PageDown") activate(activeIndex + page);
    else if (key === "PageUp") activate(activeIndex - page);
    else if (!row) return;
    else if (key === "ArrowRight") {
      if (isContainer(row.node) && !row.expanded) open(row, true);
      else if (row.expanded) activate(activeIndex + 1);
    } else if (key === "ArrowLeft") {
      if (row.expanded && !row.forced) open(row, false);
      else {
        for (let i = activeIndex - 1; i >= 0; i--)
          if (rows[i]!.level < row.level) {
            activate(i);
            break;
          }
      }
    } else if (key === "Enter") {
      if (goesToLine(row)) onOpenLine(row.node.line!);
      else if (isContainer(row.node)) toggle(row);
    } else if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === "c") {
      onCopy(copyValue(row.node, tree.kind, source), "value");
    } else if (key === "ContextMenu" || (e.shiftKey && key === "F10")) {
      const el = document.getElementById(rowDomId(base, activeIndex));
      const r = el?.getBoundingClientRect();
      setMenu({ x: r ? r.left + 24 : 0, y: r ? r.bottom : 0, row });
    } else return;
    e.preventDefault();
  };

  // Without a measured height (not laid out yet, tests) a bounded window from the saved first row: a large tree is
  // never rendered whole (F-T-M4-11-01); the spacers keep the full height, so the scroll position can be restored.
  const unmeasuredFrom = filtering ? 0 : Math.min(state.top, Math.max(0, rows.length - UNMEASURED));
  const [first, last] =
    view.height > 0
      ? [
          Math.max(0, Math.floor(view.top / TREE_ROW_HEIGHT) - OVERSCAN),
          Math.min(rows.length, Math.ceil((view.top + view.height) / TREE_ROW_HEIGHT) + OVERSCAN),
        ]
      : [unmeasuredFrom, Math.min(rows.length, unmeasuredFrom + UNMEASURED)];
  const activeShown = activeIndex >= first && activeIndex < last;
  const empty = tree.root.children!.length === 0;

  return (
    <div className="documents__tree">
      <div className="tree__bar">
        <input
          type="search"
          className="tree__filter"
          placeholder="Filter"
          aria-label={`Filter ${name}`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && filter) {
              e.preventDefault();
              e.stopPropagation();
              setFilter("");
            } else if (e.key === "ArrowDown" || e.key === "Enter") {
              e.preventDefault();
              scroller.current?.focus();
              activate(0);
            }
          }}
        />
        <button type="button" onClick={() => onState({ all: true, flip: [], top: state.top })}>
          Expand all
        </button>
        <button type="button" onClick={() => onState({ all: false, flip: [], top: state.top })}>
          Collapse all
        </button>
        {filtering && (
          <span className="tree__count" role="status">
            {matchCount === 1 ? "1 match" : `${matchCount} matches`}
          </span>
        )}
      </div>
      <div
        ref={scroller}
        className="tree__rows"
        role="tree"
        aria-label={`Tree of ${name}`}
        tabIndex={0}
        // Only a rendered row can be named (F-T-M4-11-10).
        aria-activedescendant={activeShown ? rowDomId(base, activeIndex) : undefined}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight });
          reporter.onScroll();
        }}
      >
        {empty && <p className="documents__note">{name} is empty.</p>}
        {first > 0 && <div role="none" style={{ height: first * TREE_ROW_HEIGHT }} />}
        {rows.slice(first, last).map((row, k) => {
          const i = first + k;
          const container = isContainer(row.node);
          return (
            <div
              key={row.id + "\0" + i}
              id={rowDomId(base, i)}
              role="treeitem"
              aria-level={row.level}
              aria-posinset={row.pos}
              aria-setsize={row.size}
              aria-expanded={container ? row.expanded : undefined}
              aria-selected={i === activeIndex}
              data-node={row.path}
              data-type={row.node.type}
              className={
                "tree__row" +
                (i === activeIndex ? " tree__row--active" : "") +
                (row.match ? " tree__row--match" : "") +
                (row.node.type === "decl" && isCustomProperty(String(row.node.key))
                  ? " tree__row--custom"
                  : "")
              }
              style={{ paddingLeft: 6 + (row.level - 1) * 16 }}
              title={goesToLine(row) ? `Edit at line ${row.node.line}` : undefined}
              onMouseDown={(e) => {
                // Keep the focus on the tree (aria-activedescendant).
                e.preventDefault();
                scroller.current?.focus();
              }}
              onClick={() => {
                setActiveId(row.id);
                if (goesToLine(row)) onOpenLine(row.node.line!);
                else if (container) toggle(row);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setActiveId(row.id);
                setMenu({ x: e.clientX, y: e.clientY, row });
              }}
            >
              <span className="tree__twisty" aria-hidden="true">
                {container ? (row.expanded ? "▾" : "▸") : ""}
              </span>
              <Key node={row.node} kind={tree.kind} />
              <Value node={row.node} />
            </div>
          );
        })}
        {last < rows.length && (
          <div role="none" style={{ height: (rows.length - last) * TREE_ROW_HEIGHT }} />
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.row)}
          label={`${String(menu.row.node.key)} actions`}
          onClose={() => {
            setMenu(null);
            scroller.current?.focus();
          }}
        />
      )}
    </div>
  );
}

export const TreeView = memo(TreeViewImpl);
