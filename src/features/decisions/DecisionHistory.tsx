// The search matches the summary's words at once and each decision's full text as it is loaded.
// Archived decisions are not in the summary: they are listed on request, as reading them takes
// time, and a search without a match says that they were left out.
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { Button } from "../../ui/common/Button";
import { useAgent } from "../../state/agents";
import type { DecisionsStore } from "../../state/decisions";
import { archivedOf, markerOf } from "../../state/decisions";
import type { DecisionEntry } from "../../ipc/types";
import { isFlag, isText, oneOf } from "../../state/keptView";
import { Dropdown } from "../../ui/common/Dropdown";
import { ErrorLine, FolderUnavailable, LoadFailed, Loading } from "../../ui/common/loadStates";
import { stampText } from "../../text/stamp";
import { useListRows } from "../../ui/useListRows";
import { SegmentedChoice, type ChoiceClasses } from "../../ui/common/SegmentedChoice";
import { useKept } from "../../ui/useKept";
import { previewRow } from "../../ui/selection";
import {
  CATEGORY_TEXT,
  detailText,
  entryText,
  fullStatusText,
  historyDate,
  inFilter,
  matches,
  sortEntries,
  visible,
  type HistoryFilter,
  type HistorySort,
} from "./render";
import { useDecisionMenu, type DecisionMenuServices } from "./useDecisionMenu";

interface DecisionHistoryProps {
  projectId: string;
  decisions: DecisionsStore;
  /** `keep` false: as a preview, which the next one replaces. */
  openDecision?(id: string, keep?: boolean): void;
  /** Beside the list (the Decision Inbox window): its row is marked and is the list's tab stop. */
  selectedId?: string | null;
  /** The Documents tab: newest first. */
  initialSort?: HistorySort;
  menu?: DecisionMenuServices;
  /** False where the window's head says how many block. */
  countBlocking?: boolean;
}

/** What a decision's full text was loaded for: loaded again when this changes. */
const stamp = (e: DecisionEntry) => `${e.sha256}|${e.status}|${e.activeVersion}|${e.versions}`;

const FILTERS: { id: HistoryFilter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "answered", label: "Answered" },
  { id: "all", label: "All" },
];

const HISTORY_FILTER_CLASSES: ChoiceClasses = {
  group: "decision-history__filters",
  choice: "decision-history__filter",
  chosen: "decision-history__filter--on",
  count: "decision-history__count",
};

const SORTS: readonly { value: HistorySort; label: string }[] = [
  { value: "waiting", label: "Open first" },
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
];

const isFilter = oneOf<HistoryFilter>("open", "answered", "all");
const isSort = oneOf<HistorySort>("waiting", "newest", "oldest");

const READS = 4;
const SHOWN_EACH = 50;

export function DecisionHistory({
  projectId,
  decisions,
  openDecision,
  selectedId = null,
  initialSort = "newest",
  menu = {},
  countBlocking = true,
}: DecisionHistoryProps) {
  const { rowEvents, menuElement } = useDecisionMenu(projectId, menu, openDecision);
  const project = useStore(decisions, (s) => s.byProject[projectId]);
  const archive = useStore(decisions, (s) => s.archived[projectId]);
  const agent = useAgent(projectId).name;
  const [filter, setFilter] = useKept<HistoryFilter>(projectId, "history.filter", isFilter, "all");
  const [sort, setSort] = useKept<HistorySort>(projectId, "history.sort", isSort, initialSort);
  const [query, setQuery] = useKept(projectId, "history.query", isText, "");
  const [withArchived, setWithArchived] = useKept(projectId, "history.archived", isFlag, false);
  const archivedCount = project?.kind === "ready" ? project.summary.counts.archived : 0;
  // The kept choice may be older than the store.
  const readArchive = withArchived && archive === undefined && archivedCount > 0;
  useEffect(() => {
    if (readArchive) decisions.getState().loadArchived(projectId);
  }, [readArchive, decisions, projectId]);
  const includeArchive = () => {
    setWithArchived(true);
    decisions.getState().loadArchived(projectId);
  };
  const entries = useMemo(
    () =>
      project?.kind === "ready"
        ? withArchived
          ? [...project.summary.entries, ...archivedOf(archive)]
          : project.summary.entries
        : [],
    [project, archive, withArchived],
  );
  const texts = useFullTexts(decisions, projectId, entries, query.trim() !== "");
  const q = query.trim();
  const shown = useMemo(
    () =>
      sortEntries(
        entries.filter(
          (e) =>
            inFilter(e, filter) &&
            (q === "" ||
              matches(entryText(e, agent), q) ||
              matches(`${entryText(e, agent)}\n${texts.get(e.id)?.text ?? ""}`, q)),
        ),
        sort,
      ),
    [entries, filter, sort, q, texts, agent],
  );
  const pendingTexts =
    q === "" ? 0 : entries.filter((e) => texts.get(e.id)?.stamp !== stamp(e)).length;
  const unread = q === "" ? 0 : entries.filter((e) => texts.get(e.id)?.text === null).length;
  const archiveLoading = withArchived && (readArchive || archive?.kind === "loading");
  const leftOut = withArchived ? 0 : archivedCount;
  const counts = {
    open: entries.filter((e) => inFilter(e, "open")).length,
    answered: entries.filter((e) => inFilter(e, "answered")).length,
    all: entries.length,
  };

  const searchId = useId();
  const sortId = useId();
  const order = shown.map((e) => e.id);
  const rows = useListRows("decision", projectId, "history.row", order, () =>
    document.getElementById(searchId)?.focus(),
  );
  const { setCurrent } = rows;
  useEffect(() => {
    if (selectedId !== null) setCurrent(selectedId);
  }, [selectedId, setCurrent]);

  let body: ReactNode;
  if (!project || project.kind === "loading") body = <Loading className="documents__note" />;
  else if (project.kind === "error")
    body = (
      <LoadFailed
        className="documents__note"
        what="the decisions"
        message={project.message}
        retry={() => decisions.getState().refresh(projectId)}
      />
    );
  else if (project.summary.unavailable)
    body = (
      <FolderUnavailable
        folder="decisions"
        className="documents__note"
        why={project.summary.unavailable}
        retry={() => decisions.getState().refresh(projectId)}
      />
    );
  else if (entries.length === 0 && archivedCount === 0)
    body = (
      <p className="decision-history__empty" role="status">
        No decisions yet
      </p>
    );
  else if (shown.length === 0)
    body = (
      <div className="decision-history__empty" role="status">
        <p>
          {q !== ""
            ? pendingTexts > 0 || archiveLoading
              ? "Searching…"
              : "No matches"
            : filter === "open"
              ? "No open decisions"
              : filter === "answered"
                ? "No answered decisions"
                : leftOut > 0
                  ? "Every decision is archived"
                  : "No decisions to show"}
        </p>
        {leftOut > 0 && q !== "" && pendingTexts === 0 && (
          <p>
            {leftOut === 1
              ? "1 archived decision was not searched."
              : `${leftOut} archived decisions were not searched.`}
          </p>
        )}
        {leftOut > 0 && (q !== "" ? pendingTexts === 0 : filter === "all") && (
          <Button
            onClick={() => {
              includeArchive();
              // The button goes away.
              document.getElementById(searchId)?.focus();
            }}
          >
            {q !== "" ? "Search the archive too" : "Show the archive"}
          </Button>
        )}
        {q !== "" && <Button onClick={() => setQuery("")}>Clear search</Button>}
        {q === "" && filter !== "all" && <Button onClick={() => setFilter("all")}>Show all</Button>}
      </div>
    );
  else
    body = (
      <ul className="decision-history__list" aria-label="Decisions" onKeyDown={rows.navigate}>
        {shown.map((e) => (
          <li key={e.id} {...rowEvents(e)}>
            <Row
              agent={agent}
              entry={e}
              ref={rows.rowRef(e.id)}
              tabIndex={e.id === rows.focusId ? 0 : -1}
              onFocus={() => rows.onFocus(e.id)}
              onBlur={rows.onBlur}
              open={openDecision}
              selected={e.id === selectedId}
            />
          </li>
        ))}
      </ul>
    );

  return (
    <div
      className="decision decision-history"
      data-view-place="page"
      role="region"
      aria-label="All decisions"
    >
      <header className="decision__head">
        <h2 className="decision__title">All decisions</h2>
        {project?.kind === "ready" && !project.summary.unavailable && (
          <p className="decision__meta">
            {countBlocking && project.summary.counts.blocking > 0 && (
              <span className="decision-history__blocking">
                {project.summary.counts.blocking} blocking
              </span>
            )}
            {project.summary.counts.invalid > 0 && (
              <span>{project.summary.counts.invalid} invalid</span>
            )}
          </p>
        )}
      </header>
      {project?.kind === "ready" &&
        !project.summary.unavailable &&
        entries.length + archivedCount > 0 && (
          <div className="decision-history__bar">
            <SegmentedChoice
              options={FILTERS.map((f) => ({ value: f.id, label: f.label, count: counts[f.id] }))}
              shown={filter}
              choose={setFilter}
              classes={HISTORY_FILTER_CLASSES}
            />
            <input
              id={searchId}
              type="search"
              className="decision-history__search"
              aria-label="Search decisions"
              placeholder="Search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query !== "") {
                  e.preventDefault();
                  setQuery("");
                }
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  if (order[0] !== undefined) rows.focusRow(order[0]);
                }
              }}
            />
            {archivedCount > 0 && (
              <label className="decision-history__archived">
                <input
                  type="checkbox"
                  checked={withArchived}
                  onChange={(e) => (e.target.checked ? includeArchive() : setWithArchived(false))}
                />
                Archived <span className="decision-history__count">{archivedCount}</span>
              </label>
            )}
            <div className="decision-history__sort">
              <span id={sortId}>Sort</span>
              <Dropdown labelledBy={sortId} value={sort} options={SORTS} onChange={setSort} />
            </div>
          </div>
        )}
      {archiveLoading && (
        <p className="decision__hint" role="status">
          Loading the archive…
        </p>
      )}
      {withArchived && archive?.kind === "error" && (
        <ErrorLine className="decision__hint">
          Could not read the archive: {archive.message}
        </ErrorLine>
      )}
      {q !== "" && pendingTexts > 0 && shown.length > 0 && (
        <p className="decision__hint" role="status">
          Searching…
        </p>
      )}
      {unread > 0 && pendingTexts === 0 && (
        <p className="decision__hint" role="status">
          {unread === 1
            ? "1 decision could not be read: only its title was searched."
            : `${unread} decisions could not be read: only their titles were searched.`}
        </p>
      )}
      {body}
      {menuElement}
    </div>
  );
}

function Row({
  agent,
  entry: e,
  open,
  selected,
  ...button
}: {
  agent: string;
  entry: DecisionEntry;
  open?: (id: string, keep?: boolean) => void;
  selected: boolean;
  ref: (el: HTMLButtonElement | null) => void;
  tabIndex: number;
  onFocus(): void;
  onBlur(e: FocusEvent<HTMLElement>): void;
}) {
  const blocking = e.status === "pending" && e.priority === "blocking";
  const tone = blocking ? "blocking" : (markerOf(e) ?? "none");
  const date = historyDate(e);
  const meta: string[] = [];
  if (e.category) meta.push(CATEGORY_TEXT[e.category]);
  if (e.status === "answered") {
    if (e.provenance === "chat") meta.push("Answered in the chat");
    else if (e.provenance !== "kodare") meta.push("External answer");
    else if (e.answeredBy === "claude_auto") meta.push(`Answered automatically by ${agent}`);
  }
  if (e.used) meta.push("Used");
  if (e.archived) meta.push("Archived");
  if (e.editedAfterSeen) meta.push("Changed after first seen");
  return (
    <button
      type="button"
      className={`decision-row decision-row--${tone}`}
      aria-current={selected ? "true" : undefined}
      {...previewRow((keep) => open?.(e.id, keep))}
      disabled={!open}
      {...button}
    >
      <span className={`decision-row__dot decision-row__dot--${tone}`} aria-hidden="true" />
      <span className="decision-row__main">
        <span className="decision-row__title">
          <span className="decision__id">{e.id}</span>{" "}
          {e.title !== null ? visible(e.title) : "(title not readable)"}
        </span>
        <span className="decision-row__meta">
          <span className={`decision-row__status decision-row__status--${tone}`}>
            {blocking ? "! Blocking" : fullStatusText(e.status, e.was, agent)}
          </span>
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </span>
      </span>
      {date && (
        <time className="decision-row__date" dateTime={date}>
          {stampText(date)}
        </time>
      )}
    </button>
  );
}

interface FullText {
  stamp: string;
  /** Null: it could not be read, and is asked for again at the next look. */
  text: string | null;
}

/** `READS` at a time, kept per decision until it changes. The list is drawn again every `SHOWN_EACH`, not for each. */
function useFullTexts(
  decisions: DecisionsStore,
  projectId: string,
  entries: DecisionEntry[],
  active: boolean,
): ReadonlyMap<string, FullText> {
  const [texts, setTexts] = useState<ReadonlyMap<string, FullText>>(() => new Map());
  const read = useRef(new Map<string, FullText>());
  const running = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    let live = true;
    const queue = entries.filter((e) => {
      const known = read.current.get(e.id);
      if (running.current.has(`${e.id}|${stamp(e)}`)) return false;
      return known?.stamp !== stamp(e) || known.text === null;
    });
    let unshown = 0;
    const next = async (): Promise<void> => {
      const e = queue.shift();
      if (!e || !live) return;
      const key = `${e.id}|${stamp(e)}`;
      running.current.add(key);
      const text = await decisions
        .getState()
        .fetchDetail(projectId, e.id)
        .then(detailText, () => null);
      running.current.delete(key);
      read.current.set(e.id, { stamp: stamp(e), text });
      if (++unshown >= SHOWN_EACH || running.current.size === 0) {
        unshown = 0;
        setTexts(new Map(read.current));
      }
      return next();
    };
    for (let i = 0; i < READS; i++) void next();
    return () => {
      live = false;
    };
  }, [decisions, projectId, entries, active]);
  return texts;
}
