// The Explorer panel (REQ-SRCH-01, -03..05; AC-M3-38, -39; D-045): the search field above the tree. A query of 2+
// characters searches file contents 250 ms after the last keystroke; while it shows results the tree is hidden (it
// stays mounted, so its expansion and listings survive) and the results take its place as the tree filtered to the
// folders with hits, one row per hit. Esc or ✕ ends the search; files opened from hits are revealed in the tree.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { shownPath } from "../../state/wirePath";
import { toIpcError } from "../../ipc/errors";
import type { SearchDone, SearchHit } from "../../ipc/types";
import {
  DEBOUNCE_MS,
  runnable,
  searchItems,
  snippetParts,
  type SearchItem,
} from "../../state/search";
import { ExplorerTree, type ExplorerTreeProps } from "./ExplorerTree";
import { AiwsNode } from "./AiwsNode";
import { useAiwsStatus } from "../useAiwsStatus";
import { insideBadgePath } from "../../state/aiwsView";
import { iconFor } from "./icons";

interface Search {
  query: string;
  hits: SearchHit[];
  done: SearchDone | null;
  error: string | null;
}

const INDENT = 12;

export function ExplorerPanel(props: ExplorerTreeProps) {
  const { projectId, explorer, services } = props;
  // The AI workspace (T-M5-07): its own node when it is outside the project, a badge on its folder inside.
  const aiwsStatus = useAiwsStatus(services.aiws, projectId);
  const badgePath = insideBadgePath(aiwsStatus);
  const badge = useMemo(
    () => (badgePath === null ? null : { path: badgePath, label: "AI workspace" }),
    [badgePath],
  );
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<Search | null>(null);
  const [revealRequest, setRevealRequest] = useState<{ path: string; seq: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // The newest search: older channels are ignored, and its id is cancelled when the search ends.
  const current = useRef<{ gen: number; id: string | null }>({ gen: 0, id: null });
  const active = runnable(query);

  const stop = () => {
    const id = current.current.id;
    current.current = { gen: current.current.gen + 1, id: null };
    if (id) services.ipc.searchCancel(id).catch(() => {});
  };

  useEffect(() => {
    if (!active) {
      stop();
      setSearch(null);
      return;
    }
    const timer = setTimeout(() => {
      stop();
      const gen = current.current.gen;
      const mine = () => current.current.gen === gen;
      setSearch({ query, hits: [], done: null, error: null });
      services.ipc
        .searchStart(projectId, query, explorer.showExcluded, {
          onHits: (hits) => mine() && setSearch((s) => s && { ...s, hits: [...s.hits, ...hits] }),
          onDone: (done) => mine() && setSearch((s) => s && { ...s, done }),
        })
        .then(
          (id) => {
            if (mine()) current.current.id = id;
            else services.ipc.searchCancel(id).catch(() => {});
          },
          (e: unknown) => mine() && setSearch((s) => s && { ...s, error: toIpcError(e).message }),
        );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, active, explorer.showExcluded, projectId, services]);

  // The active document's file: its row is selected when visible (D-038, F-M3-R-05).
  const [activePath, setActivePath] = useState<string | null>(null);
  useEffect(() => services.activeFiles?.subscribe(projectId, setActivePath), [services, projectId]);

  // Reveal requests from Ctrl+P (D-038).
  useEffect(
    () =>
      services.reveals?.subscribe(projectId, (path) =>
        setRevealRequest((r) => ({ path, seq: (r?.seq ?? 0) + 1 })),
      ),
    [services, projectId],
  );

  // A search still running when the panel goes is cancelled.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => stop, []);

  const clear = () => {
    setQuery("");
    field.current?.focus();
  };

  // Revealed only once the file is known to exist (F-T-M3-11-04).
  const openHit = (hit: SearchHit) => {
    void services.openHit(projectId, hit).then((opened) => {
      if (opened) setRevealRequest((r) => ({ path: hit.path, seq: (r?.seq ?? 0) + 1 }));
    });
  };

  const showing = search !== null;
  return (
    <div className="explorer-panel">
      <div className="search-field" role="search">
        <input
          ref={field}
          type="search"
          className="search-field__input"
          aria-label="Search in files"
          placeholder="Search in files"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query !== "") {
              e.preventDefault();
              e.stopPropagation();
              clear();
            } else if (e.key === "ArrowDown" && showing) {
              e.preventDefault();
              document.querySelector<HTMLElement>(`[data-search-results='${projectId}']`)?.focus();
            }
          }}
        />
        {query !== "" && (
          <button
            type="button"
            className="search-field__clear"
            aria-label="Clear search"
            title="Clear search (Esc)"
            onClick={clear}
          >
            ✕
          </button>
        )}
      </div>
      <ExplorerTree
        {...props}
        revealRequest={revealRequest}
        activePath={activePath}
        badge={badge}
        replacement={
          search && (
            // A new query starts with a fresh selection (F-T-M3-11-08).
            <SearchResults
              key={search.query}
              projectId={projectId}
              search={search}
              onOpen={openHit}
              onClose={clear}
            />
          )
        }
      />
      {services.aiws && (
        <AiwsNode
          projectId={projectId}
          status={aiwsStatus}
          active={props.active ?? true}
          explorer={explorer}
          updateExplorer={props.updateExplorer}
          services={services}
          aiws={services.aiws}
        />
      )}
    </div>
  );
}

/** One hit row; memoised, so moving the selection re-renders two rows, not all (F-T-M3-11-10). */
const HitRow = memo(function HitRow({
  id,
  index,
  item,
  selected,
  onPick,
}: {
  id: string;
  index: number;
  item: Extract<SearchItem, { kind: "hit" }>;
  selected: boolean;
  onPick(index: number): void;
}) {
  return (
    <div
      id={id}
      data-index={index}
      data-path={item.hit.path}
      role="treeitem"
      aria-level={item.depth + 1}
      aria-selected={selected}
      aria-label={`${item.name}, line ${item.hit.line}: ${item.hit.snippet}`}
      className={`search-results__row search-results__hit${selected ? " search-results__row--selected" : ""}`}
      style={{ paddingLeft: 6 + item.depth * INDENT }}
      title={`${shownPath(item.hit.path)}:${item.hit.line}`}
      onClick={() => onPick(index)}
    >
      <img
        className="explorer__icon"
        src={iconFor(item.name, "file")}
        alt=""
        width={16}
        height={16}
      />
      <span className="search-results__name">{item.name}</span>
      <span className="search-results__line">:{item.hit.line}</span>
      <span className="search-results__snippet">
        {snippetParts(item.hit).map((p, i) =>
          p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
        )}
      </span>
    </div>
  );
});

function SearchResults({
  projectId,
  search,
  onOpen,
  onClose,
}: {
  projectId: string;
  search: Search;
  onOpen(hit: SearchHit): void;
  onClose(): void;
}) {
  const items = useMemo(() => searchItems(search.hits), [search.hits]);
  const hitIndexes = useMemo(
    () => items.flatMap((item, i) => (item.kind === "hit" ? [i] : [])),
    [items],
  );
  // The selection by hit key (stable while batches arrive); ids and lookups by index (F-T-M3-11-07).
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const pointerFocus = useRef(false);
  const selectedIndex = items.findIndex((i) => i.key === selected);
  const idOf = (i: number) => `search-${projectId}-${i}`;
  const latest = useRef({ items, onOpen });
  latest.current = { items, onOpen };
  const pick = useCallback((index: number) => {
    const item = latest.current.items[index];
    if (item?.kind !== "hit") return;
    setSelected(item.key);
    latest.current.onOpen(item.hit);
  }, []);

  useEffect(() => {
    if (selectedIndex < 0) return;
    list.current
      ?.querySelector(`[data-index="${selectedIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selectedIndex]);

  const move = (to: number) => {
    const i = hitIndexes[Math.max(0, Math.min(hitIndexes.length - 1, to))];
    if (i !== undefined) setSelected(items[i]!.key);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = hitIndexes.indexOf(selectedIndex);
    const handled = (() => {
      switch (e.key) {
        case "ArrowDown":
          move(at < 0 ? 0 : at + 1);
          return true;
        case "ArrowUp":
          move(at < 0 ? 0 : at - 1);
          return true;
        case "Home":
          move(0);
          return true;
        case "End":
          move(hitIndexes.length - 1);
          return true;
        case "Enter":
          if (selectedIndex >= 0) pick(selectedIndex);
          return true;
        case "Escape":
          onClose();
          return true;
        default:
          return false;
      }
    })();
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const count = `${search.hits.length.toLocaleString("en-US")} ${search.hits.length === 1 ? "hit" : "hits"}`;
  const status = search.error
    ? `Could not search: ${search.error}`
    : search.done === null
      ? "Searching…"
      : search.done.cancelled
        ? `The search was stopped: ${count} so far.`
        : search.hits.length === 0
          ? "No results"
          : search.done.limited
            ? `The search stopped at its limit: ${count} are shown. Refine the query to see the rest.`
            : count;
  const notice = search.error || search.done?.limited || search.done?.cancelled;

  return (
    <div className="search-results">
      <p
        className={`search-results__status${notice ? " search-results__status--notice" : ""}`}
        role="status"
      >
        {status}
      </p>
      {items.length > 0 && (
        <div
          ref={list}
          className="search-results__list"
          role="tree"
          aria-label="Search results"
          tabIndex={0}
          data-search-results={projectId}
          aria-activedescendant={selectedIndex >= 0 ? idOf(selectedIndex) : undefined}
          onKeyDown={onKeyDown}
          onMouseDown={() => {
            // Focus from a click selects the clicked hit, not the first one (F-T-M3-11-01).
            pointerFocus.current = true;
            setTimeout(() => (pointerFocus.current = false), 0);
          }}
          onFocus={(e) => {
            if (e.target === e.currentTarget && selectedIndex < 0 && !pointerFocus.current) move(0);
          }}
        >
          {items.map((item, i) =>
            item.kind === "dir" ? (
              <div
                key={item.key}
                id={idOf(i)}
                data-index={i}
                role="treeitem"
                aria-level={item.depth + 1}
                aria-expanded="true"
                aria-selected={false}
                className="search-results__row search-results__dir"
                style={{ paddingLeft: 6 + item.depth * INDENT }}
                title={shownPath(item.path)}
              >
                <img
                  className="explorer__icon"
                  src={iconFor(item.name, "dir", true)}
                  alt=""
                  width={16}
                  height={16}
                />
                <span className="search-results__name">{item.name}</span>
              </div>
            ) : (
              <HitRow
                key={item.key}
                id={idOf(i)}
                index={i}
                item={item}
                selected={item.key === selected}
                onPick={pick}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}
