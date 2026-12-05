// The Explorer panel (REQ-SRCH-01, -03..05; AC-M3-38, -39; D-045): the search field above the tree. A query of 2+
// characters searches file contents 250 ms after the last keystroke; while it shows results the tree is hidden (it
// stays mounted, so its expansion and listings survive) and the results take its place as the tree filtered to the
// folders with hits, one row per hit. Esc or ✕ ends the search; files opened from hits are revealed in the tree.
// Ctrl+F in the tree and the global `searchInFiles` shortcut (UX-14) focus the field (`data-search-in-files`).
// The search covers one folder of the project, the whole project by default (TASK-000102): the scope bar below the
// field shows it while there is a query or a folder is chosen; "Search in folder…" on a folder in the tree sets it.
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { shownPath } from "../../state/wirePath";
import { toIpcError } from "../../ipc/errors";
import type { SearchDone, SearchHit } from "../../ipc/types";
import {
  DEBOUNCE_MS,
  mergeUnsaved,
  runnable,
  searchItems,
  searchUnsaved,
  snippetParts,
  type SearchItem,
} from "../../state/search";
import { ExplorerTree, type ExplorerTreeProps } from "./ExplorerTree";
import { AiwsNode } from "./AiwsNode";
import { useAiwsStatus } from "../useAiwsStatus";
import { insideBadgePath } from "../../state/aiwsView";
import { mergeBadges, NO_BADGES, type BadgeMap } from "../../state/folderBadges";
import { insideBadges } from "../../state/worktrees";
import { useWorktrees } from "./useWorktrees";
import { WorktreesNode } from "./WorktreesNode";
import { iconFor, useIconTheme } from "./icons";
import {
  inScope,
  scopeAfterMove,
  searchScope,
  setSearchScope,
  subscribeSearchScopes,
} from "../../state/searchScope";
import { SearchScopeBar } from "./SearchScope";

interface Search {
  query: string;
  /** The folder searched ("" = the whole project, TASK-000102). */
  scope: string;
  hits: SearchHit[];
  done: SearchDone | null;
  error: string | null;
  /**
   * Files open with unsaved changes when the search started, with the hits in their text (T-INV-65, DOC-29): these
   * replace the disk's hits of those files.
   */
  unsaved: ReadonlyMap<string, readonly SearchHit[]>;
}

const INDENT = 12;

export function ExplorerPanel(props: ExplorerTreeProps) {
  const { projectId, explorer, services } = props;
  // The AI workspace (T-M5-07): its own node when it is outside the project, a badge on its folder inside.
  const aiwsStatus = useAiwsStatus(services.aiws, projectId);
  const badgePath = insideBadgePath(aiwsStatus);
  const aiwsBadges = useMemo<BadgeMap>(
    () =>
      badgePath === null
        ? NO_BADGES
        : new Map([[badgePath, [{ label: "AI workspace", tone: "plain" } as const]]]),
    [badgePath],
  );
  // The repository's worktrees (T-UX-02, TASK-000088): their list below the tree, and a badge on each worktree folder
  // inside it.
  const worktrees = useWorktrees(services.worktrees, projectId);
  const worktreeBadges = useMemo(() => insideBadges(worktrees), [worktrees]);
  const badges = useMemo(
    () => mergeBadges(aiwsBadges, worktreeBadges),
    [aiwsBadges, worktreeBadges],
  );
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<Search | null>(null);
  const [revealRequest, setRevealRequest] = useState<{ path: string; seq: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // The newest search: older channels are ignored, and its id is cancelled when the search ends.
  const current = useRef<{ gen: number; id: string | null }>({ gen: 0, id: null });
  const active = runnable(query);
  // The folder searched, kept per project for the session (TASK-000102).
  const scope = useSyncExternalStore(subscribeSearchScopes, () => searchScope(projectId));
  const setScope = useCallback((s: string) => setSearchScope(projectId, s), [projectId]);
  const listFiles = useCallback(
    () => services.ipc.fsListFiles(projectId, explorer.showExcluded),
    [services, projectId, explorer.showExcluded],
  );
  // A folder renamed or moved in the tree takes the scope along (the tree tells documents the same way).
  const treeServices = useMemo(
    () => ({
      ...services,
      pathMoved: (...args: Parameters<ExplorerTreeProps["services"]["pathMoved"]>) => {
        services.pathMoved(...args);
        const [id, from, to, root] = args;
        if ((root ?? "project") === "project")
          setSearchScope(id, scopeAfterMove(searchScope(id), from, to));
      },
    }),
    [services],
  );
  const searchInFolder = useCallback(
    (path: string) => {
      setScope(path);
      // After the menu has closed: closing it gives the focus back to the tree in a timeout of its own (seen in
      // WebKitGTK, where the clicked item held the focus), and this one runs after that.
      setTimeout(() => {
        field.current?.focus();
        field.current?.select();
      }, 0);
    },
    [setScope],
  );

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
      // Open documents with unsaved changes are searched in their text, as it is now (DOC-29); those in the scope.
      const unsaved = searchUnsaved(
        query,
        (services.unsavedTexts?.(projectId) ?? []).filter((d) => inScope(d.path, scope)),
      );
      setSearch({ query, scope, hits: [], done: null, error: null, unsaved });
      services.ipc
        .searchStart(
          projectId,
          query,
          explorer.showExcluded,
          {
            onHits: (hits) => mine() && setSearch((s) => s && { ...s, hits: [...s.hits, ...hits] }),
            onDone: (done) => mine() && setSearch((s) => s && { ...s, done }),
          },
          scope,
        )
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
  }, [query, active, scope, explorer.showExcluded, projectId, services]);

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
          data-search-in-files={projectId}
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
      {(query !== "" || scope !== "") && (
        <SearchScopeBar
          projectId={projectId}
          scope={scope}
          onChange={setScope}
          listFiles={listFiles}
        />
      )}
      <ExplorerTree
        {...props}
        services={treeServices}
        revealRequest={revealRequest}
        activePath={activePath}
        badges={badges}
        onFind={() => field.current?.focus()}
        onSearchInFolder={searchInFolder}
        replacement={
          search && (
            // A new query or folder starts with a fresh selection (F-T-M3-11-08).
            <SearchResults
              key={`${search.scope}\0${search.query}`}
              projectId={projectId}
              search={search}
              onOpen={openHit}
              onClose={clear}
            />
          )
        }
      />
      {services.worktrees && (
        <WorktreesNode
          projectId={projectId}
          root={props.root}
          list={worktrees}
          services={services}
          worktrees={services.worktrees}
          onShowInTree={(path) => setRevealRequest((r) => ({ path, seq: (r?.seq ?? 0) + 1 }))}
        />
      )}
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
  unsaved,
  onPick,
}: {
  id: string;
  index: number;
  item: Extract<SearchItem, { kind: "hit" }>;
  selected: boolean;
  /** Found in the unsaved text of the file's open document (T-INV-65). */
  unsaved: boolean;
  onPick(index: number): void;
}) {
  useIconTheme();
  return (
    <div
      id={id}
      data-index={index}
      data-path={item.hit.path}
      role="treeitem"
      aria-level={item.depth + 1}
      aria-selected={selected}
      aria-label={`${item.name}, line ${item.hit.line}${unsaved ? ", unsaved changes" : ""}: ${item.hit.snippet}`}
      className={`search-results__row search-results__hit${selected ? " search-results__row--selected" : ""}`}
      style={{ paddingLeft: 6 + item.depth * INDENT }}
      title={`${shownPath(item.hit.path)}:${item.hit.line}${unsaved ? " (in the open document's unsaved changes)" : ""}`}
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
      {unsaved && (
        <span className="search-results__unsaved" aria-hidden="true">
          unsaved
        </span>
      )}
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
  const hits = useMemo(
    () => mergeUnsaved(search.hits, search.unsaved),
    [search.hits, search.unsaved],
  );
  const items = useMemo(() => searchItems(hits), [hits]);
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

  const count = `${hits.length.toLocaleString("en-US")} ${hits.length === 1 ? "hit" : "hits"}`;
  const status = search.error
    ? `Could not search: ${search.error}`
    : search.done === null
      ? "Searching…"
      : search.done.cancelled
        ? `The search was stopped: ${count} so far.`
        : hits.length === 0
          ? "No results"
          : search.done.limited
            ? `The search stopped at its limit: ${count} are shown. Refine the query to see the rest.`
            : count;
  // Files open with unsaved changes were searched in their tab's text (DOC-29): said once, the rows are marked.
  const open = search.unsaved.size;
  const unsavedNote =
    open === 0 || search.error || search.done === null
      ? ""
      : ` ${open === 1 ? "1 open document was" : `${open} open documents were`} searched with ${open === 1 ? "its" : "their"} unsaved changes.`;
  const notice = search.error || search.done?.limited || search.done?.cancelled;

  return (
    <div className="search-results">
      <p
        className={`search-results__status${notice ? " search-results__status--notice" : ""}`}
        role="status"
      >
        {unsavedNote === "" ? status : `${status.replace(/\.?$/, ".")}${unsavedNote}`}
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
                unsaved={search.unsaved.has(item.hit.path)}
                onPick={pick}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}
