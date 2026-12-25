// While a search shows its results the tree is hidden but stays mounted, so its expansion and
// listings survive.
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
import { Button } from "../common/Button";
import { FindToggle } from "../common/FindToggle";
import { useKept } from "../useKept";
import { isFlag, isText } from "../../state/keptView";
import { shownPath } from "../../state/wirePath";
import { toIpcError } from "../../ipc/errors";
import type { SearchDone, SearchHit, SearchQuery } from "../../ipc/types";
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
  query: SearchQuery;
  /** "" = the whole project. */
  scope: string;
  hits: SearchHit[];
  done: SearchDone | null;
  error: string | null;
  /** The files that were searched in their unsaved text. */
  unsaved: ReadonlySet<string>;
}

const INDENT = 12;

export function ExplorerPanel(props: ExplorerTreeProps) {
  const { projectId, explorer, services } = props;
  const aiwsStatus = useAiwsStatus(services.aiws, projectId);
  const badgePath = insideBadgePath(aiwsStatus);
  const aiwsBadges = useMemo<BadgeMap>(
    () =>
      badgePath === null
        ? NO_BADGES
        : new Map([[badgePath, [{ label: "AI workspace", tone: "plain" } as const]]]),
    [badgePath],
  );
  const worktrees = useWorktrees(services.worktrees, projectId);
  const worktreeBadges = useMemo(() => insideBadges(worktrees), [worktrees]);
  const badges = useMemo(
    () => mergeBadges(aiwsBadges, worktreeBadges),
    [aiwsBadges, worktreeBadges],
  );
  const [query, setQuery] = useKept(projectId, "search", isText, "");
  const [matchCase, setMatchCase] = useKept(projectId, "search.case", isFlag, false);
  const [wholeWord, setWholeWord] = useKept(projectId, "search.word", isFlag, false);
  const [regex, setRegex] = useKept(projectId, "search.regex", isFlag, false);
  const [search, setSearch] = useState<Search | null>(null);
  const [revealRequest, setRevealRequest] = useState<{ path: string; seq: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // The newest search: older channels are ignored, and its id is cancelled when the search ends.
  const current = useRef<{ gen: number; id: string | null }>({ gen: 0, id: null });
  // A search that came back after a restart waits until its project is shown.
  const active = runnable(query) && (search !== null || (props.active ?? true));
  const scope = useSyncExternalStore(subscribeSearchScopes, () => searchScope(projectId));
  const setScope = useCallback((s: string) => setSearchScope(projectId, s), [projectId]);
  const listFiles = useCallback(() => services.ipc.fsListFiles(projectId), [services, projectId]);
  // A folder renamed or moved in the tree takes the scope along.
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
      // After the menu has closed: closing it gives the focus back to the tree in a timeout of its
      // own (seen in WebKitGTK), and this one runs after that.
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
      // Open documents with unsaved changes are searched in their text as it is now.
      const texts = (services.unsavedTexts?.(projectId) ?? []).filter((d) =>
        inScope(d.path, scope),
      );
      const asked = { text: query, matchCase, wholeWord, regex };
      const unsaved = new Set(texts.map((d) => d.path));
      setSearch({ query: asked, scope, hits: [], done: null, error: null, unsaved });
      services.ipc
        .searchStart(
          projectId,
          asked,
          {
            onHits: (hits) => mine() && setSearch((s) => s && { ...s, hits: [...s.hits, ...hits] }),
            onDone: (done) => mine() && setSearch((s) => s && { ...s, done }),
          },
          scope,
          texts,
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
    // The search restarts on its inputs only; `stop` and `services` change identity without
    // changing what is searched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, matchCase, wholeWord, regex, active, scope, projectId, services]);

  const [activePath, setActivePath] = useState<string | null>(null);
  useEffect(() => services.activeFiles?.subscribe(projectId, setActivePath), [services, projectId]);

  useEffect(
    () =>
      services.reveals?.subscribe(projectId, (path) =>
        setRevealRequest((r) => ({ path, seq: (r?.seq ?? 0) + 1 })),
      ),
    [services, projectId],
  );

  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => () => stopRef.current(), []);

  const clear = () => {
    setQuery("");
    field.current?.focus();
  };

  // Revealed only once the file is known to exist.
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
          <Button
            kind="icon"
            className="search-field__clear"
            aria-label="Clear search"
            title="Clear search (Esc)"
            onClick={clear}
          >
            ×
          </Button>
        )}
      </div>
      {(query !== "" || scope !== "") && (
        <SearchScopeBar
          projectId={projectId}
          scope={scope}
          onChange={setScope}
          listFiles={listFiles}
        >
          <FindToggle title="Match case" on={matchCase} onChange={setMatchCase}>
            Aa
          </FindToggle>
          <FindToggle title="Whole word" on={wholeWord} onChange={setWholeWord}>
            <u>ab</u>
          </FindToggle>
          <FindToggle title="Regular expression" on={regex} onChange={setRegex}>
            .*
          </FindToggle>
        </SearchScopeBar>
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
            <SearchResults
              key={JSON.stringify([search.scope, search.query])}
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

/** Memoised, so moving the selection re-renders two rows, not all. */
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
  /** Found in the unsaved text of the file's open document. */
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
        <span className="search-results__unsaved tag" aria-hidden="true">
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
  const { hits } = search;
  const items = useMemo(() => searchItems(hits), [hits]);
  const hitIndexes = useMemo(
    () => items.flatMap((item, i) => (item.kind === "hit" ? [i] : [])),
    [items],
  );
  // By hit key: stable while batches arrive.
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
      ?.scrollIntoView({ block: "nearest" });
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

  const count = `${hits.length.toLocaleString("en-US")} ${hits.length === 1 ? "match" : "matches"}`;
  const status = search.error
    ? `Could not search: ${search.error}`
    : search.done === null
      ? "Searching…"
      : search.done.tooSlow
        ? `Stopped, this regular expression is too slow: ${count}`
        : search.done.cancelled
          ? `Stopped: ${count}`
          : hits.length === 0
            ? "No matches"
            : search.done.limited
              ? `First ${count}`
              : count;
  const large = search.error ? 0 : (search.done?.tooLarge ?? 0);
  const left =
    large === 0 ? "" : ` · ${large === 1 ? "1 file" : `${large} files`} over 5 MB not searched`;
  const notice =
    search.error || search.done?.limited || search.done?.tooSlow || search.done?.cancelled;

  return (
    <div className="search-results">
      <p
        className={`search-results__status${notice ? " search-results__status--notice" : ""}`}
        role="status"
      >
        {status}
        {left}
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
            // Focus from a click selects the clicked hit, not the first one.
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
