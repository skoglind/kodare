import { Twisty } from "../../common/Twisty";
import { Button } from "../../common/Button";
import { keyText } from "../../../state/shortcuts";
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
import { ContextMenu, isMenuKey, type MenuItem } from "../../ContextMenu";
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
import { treeStep } from "../../common/treeKeys";
import { ROW_HEIGHT, rowsOfPage, scrollRowIntoView, useRowWindow } from "../../common/useRowWindow";
import { scrollReporter } from "../scrollReporter";

/** px; must match `.tree__row` in documents.css. */
const OVERSCAN = 30;
/** Rows rendered before the view is measured. */
const UNMEASURED = 200;
const SHOWN = 300;
const TITLE = 2000;

interface TreeViewProps {
  name: string;
  tree: Tree;
  source: string;
  state: TreeState;
  onState(next: TreeState): void;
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
  // Not on `state.top`: a scroll stop must not rebuild the rows.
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
  // Without a measured height a bounded window from the saved first row: a large tree is never
  // rendered whole. The spacers keep the full height, so the scroll position can be restored.
  const unmeasuredFrom = filtering ? 0 : Math.min(state.top, Math.max(0, rows.length - UNMEASURED));
  const { first, last, measure } = useRowWindow(scroller, ROW_HEIGHT, rows.length, OVERSCAN, {
    unmeasured: [unmeasuredFrom, Math.min(rows.length, unmeasuredFrom + UNMEASURED)],
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (state.top > 0) el.scrollTop = state.top * ROW_HEIGHT;
    measure();
    // Once on mount: later scrolling is the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const reporter = useMemo(
    () =>
      scrollReporter(
        () => {
          const el = scroller.current;
          return el ? Math.floor(el.scrollTop / ROW_HEIGHT) : null;
        },
        (top) => {
          const { state: s, onState: set, filtering: f } = latest.current;
          // The saved first row is a row of the whole tree, not of the filtered list.
          if (!f && s.top !== top) set({ ...s, top });
        },
        state.top,
      ),
    // Built once; it reads the latest props through `latest`, and `state.top` is only the first
    // value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => reporter.dispose(), [reporter]);
  const wasFiltering = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (wasFiltering.current && !filtering && el) {
      el.scrollTop = latest.current.state.top * ROW_HEIGHT;
      measure();
    }
    wasFiltering.current = filtering;
  }, [filtering, measure]);

  // A parent the filter shows open stays open: toggling it would only change its hidden state.
  const toggle = (row: Row) => {
    if (!row.forced) onState(toggled(state, row.id));
  };
  const open = (row: Row, value: boolean) => onState(setOpen(state, row.id, value));
  /** A CSS declaration, or an at-rule without a block. */
  const goesToLine = (row: Row) =>
    tree.kind === "css" && !isContainer(row.node) && row.node.line !== undefined;

  const activate = (i: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!row) return;
    setActiveId(row.id);
    if (scroller.current) scrollRowIntoView(scroller.current, rows.indexOf(row));
  };

  const menuItems = (row: Row): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: "Copy value",
        hint: keyText("Mod+C"),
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
    if (!row) return;
    const all = rows.map((r) => ({
      depth: r.level,
      expandable: isContainer(r.node),
      expanded: r.expanded,
      staysOpen: r.forced,
      opens: goesToLine(r),
    }));
    const step = treeStep(all, activeIndex, e.key, rowsOfPage(scroller.current));
    if (step?.kind === "select") activate(step.at);
    else if (step?.kind === "open") onOpenLine(row.node.line!);
    else if (step) open(row, step.kind === "expand");
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      onCopy(copyValue(row.node, tree.kind, source), "value");
    } else if (isMenuKey(e)) {
      const el = document.getElementById(rowDomId(base, activeIndex));
      const r = el?.getBoundingClientRect();
      setMenu({ x: r ? r.left + 24 : 0, y: r ? r.bottom : 0, row });
    } else return;
    e.preventDefault();
  };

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
        <Button onClick={() => onState({ all: true, flip: [], top: state.top })}>Expand all</Button>
        <Button onClick={() => onState({ all: false, flip: [], top: state.top })}>
          Collapse all
        </Button>
        {filtering && (
          <span className="tree__count" role="status">
            {matchCount === 1 ? "1 match" : `${matchCount} matches`}
          </span>
        )}
      </div>
      <div
        ref={scroller}
        className="tree__rows"
        data-view-place="keys"
        role="tree"
        aria-label={`Tree of ${name}`}
        tabIndex={0}
        // Only a rendered row can be named.
        aria-activedescendant={activeShown ? rowDomId(base, activeIndex) : undefined}
        onKeyDown={onKeyDown}
        onScroll={() => {
          measure();
          reporter.onScroll();
        }}
      >
        {empty && <p className="documents__note">{name} is empty.</p>}
        {first > 0 && <div role="group" style={{ height: first * ROW_HEIGHT }} />}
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
              <Twisty open={container ? row.expanded : null} />
              <Key node={row.node} kind={tree.kind} />
              <Value node={row.node} />
            </div>
          );
        })}
        {last < rows.length && (
          <div role="group" style={{ height: (rows.length - last) * ROW_HEIGHT }} />
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.row)}
          label={`${String(menu.row.node.key)} actions`}
          back={() => scroller.current}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

export const TreeView = memo(TreeViewImpl);
