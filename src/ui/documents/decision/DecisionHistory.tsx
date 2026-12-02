// The project's decision history (T-M7-03, D-164): every decision — open, answered, closed and invalid — with a
// filter (open / answered / all), sorting by date (the last event: an answer, a closure; else the creation) and a
// free-text search. The search matches the summary's words (id, title, status, category, blocked tasks) at once and
// each decision's full text (context, questions, options, every answer version's answers, comments and notes, the
// proposal and the closure) as it is loaded — only while a search is typed, at most four at a time, each kept until
// its decision changes. A row opens the decision's tab, where its versions and provenance are shown.
//
// Archived decisions (T-INV-50) are not in the summary: "Archived (N)" lists them from `decisions/archive/` beside the
// others, marked "Archived".
//
// Keyboard: the rows are one tab stop; the arrow keys, Home and End move between them, Enter opens.
//
// The Decision Inbox window (T-M7-06) uses it as its list: "Waiting first" order, the selected decision marked, and
// the decision view's Esc coming back to its row (`rowFocus`).
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import type { DecisionsStore } from "../../../state/decisions";
import { archivedOf, markerOf } from "../../../state/decisions";
import type { DecisionEntry } from "../../../ipc/types";
import { DialogButton } from "../../common/DialogCard";
import { registerRowFocus } from "../../../widgets/decisions/focusReturn";
import { SegmentedChoice, type ChoiceClasses } from "../../../widgets/SegmentedChoice";
import { unavailableText } from "./DecisionView";
import { selectableRow } from "../../selection";
import {
  CATEGORY_TEXT,
  dateText,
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

export interface DecisionHistoryProps {
  projectId: string;
  decisions: DecisionsStore;
  openDecision?(id: string): void;
  initialize?(): void;
  /** The decision shown beside the list (the Inbox window): its row is marked and is the list's tab stop. */
  selectedId?: string | null;
  /** The order it starts with (the Documents tab: newest first). */
  initialSort?: HistorySort;
  /** The decision view's Esc focuses the decision's row here (the Inbox window, where no widget is). */
  rowFocus?: boolean;
}

/** What a decision's full text was loaded for: loaded again when this changes. */
const stamp = (e: DecisionEntry) =>
  `${e.sha256}|${e.status}|${e.activeVersion}|${e.versions}|${e.proposal}`;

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

const READS = 4;

export function DecisionHistory({
  projectId,
  decisions,
  openDecision,
  initialize,
  selectedId = null,
  initialSort = "newest",
  rowFocus = false,
}: DecisionHistoryProps) {
  const project = useStore(decisions, (s) => s.byProject[projectId]);
  const archive = useStore(decisions, (s) => s.archived[projectId]);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [sort, setSort] = useState<HistorySort>(initialSort);
  const [query, setQuery] = useState("");
  const [withArchived, setWithArchived] = useState(false);
  const archivedCount = project?.kind === "ready" ? project.summary.counts.archived : 0;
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
              matches(entryText(e), q) ||
              matches(`${entryText(e)}\n${texts.get(e.id)?.text ?? ""}`, q)),
        ),
        sort,
      ),
    [entries, filter, sort, q, texts],
  );
  const pendingTexts =
    q === "" ? 0 : entries.filter((e) => texts.get(e.id)?.stamp !== stamp(e)).length;
  const counts = {
    open: entries.filter((e) => inFilter(e, "open")).length,
    answered: entries.filter((e) => inFilter(e, "answered")).length,
    all: entries.length,
  };

  const searchId = useId();
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const [current, setCurrent] = useState(0);
  const at = Math.min(current, Math.max(0, shown.length - 1));
  // The selected decision's row is the tab stop when it is shown (a new selection, a new order).
  const selectedAt = selectedId === null ? -1 : shown.findIndex((e) => e.id === selectedId);
  useEffect(() => {
    if (selectedAt >= 0) setCurrent(selectedAt);
  }, [selectedAt]);
  // Esc in the decision view comes back to its row (no widget in the Inbox window).
  useEffect(() => {
    if (!rowFocus) return;
    return registerRowFocus(projectId, (decisionId) => {
      const i = shown.findIndex((e) => e.id === decisionId);
      const row = rows.current[i];
      if (i < 0 || !row || !row.isConnected) return false;
      setCurrent(i);
      row.focus();
      return true;
    });
  }, [rowFocus, projectId, shown]);
  const move = (to: number) => {
    if (shown.length === 0) return;
    const i = Math.max(0, Math.min(shown.length - 1, to));
    setCurrent(i);
    rows.current[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(at + 1),
      ArrowUp: () => move(at - 1),
      Home: () => move(0),
      End: () => move(shown.length - 1),
    };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  };

  let body: ReactNode;
  if (!project || project.kind === "loading")
    body = <p className="documents__note">Loading decisions…</p>;
  else if (project.kind === "error")
    body = (
      <div className="documents__note" role="alert">
        <p>Could not read the decisions: {project.message}</p>
        <DialogButton onClick={() => decisions.getState().refresh(projectId)}>
          Try again
        </DialogButton>
      </div>
    );
  else if (project.summary.unavailable)
    body = (
      <div className="documents__note" role="status">
        <p>{unavailableText(project.summary.unavailable)}</p>
        {project.summary.unavailable.reason === "noFolder" &&
          (initialize ? (
            <DialogButton onClick={initialize}>Initialize structure</DialogButton>
          ) : (
            <p>Initialize structure in Settings › Project › AI workspace creates it.</p>
          ))}
      </div>
    );
  else if (entries.length === 0)
    body = (
      <p className="decision-history__empty" role="status">
        No decisions in this project yet. Claude Code creates one when it needs your answer.
      </p>
    );
  else if (shown.length === 0)
    body = (
      <div className="decision-history__empty" role="status">
        <p>
          {q !== ""
            ? pendingTexts > 0
              ? `No match for “${q}” yet — still searching ${pendingTexts} decision${pendingTexts === 1 ? "" : "s"}…`
              : `No decisions match “${q}”${filter === "all" ? "" : ` among the ${filter} ones`}.`
            : filter === "open"
              ? "Nothing is waiting for you: no open decisions."
              : "No answered decisions yet."}
        </p>
        {q !== "" && <DialogButton onClick={() => setQuery("")}>Clear search</DialogButton>}
        {q === "" && filter !== "all" && (
          <DialogButton onClick={() => setFilter("all")}>Show all decisions</DialogButton>
        )}
      </div>
    );
  else
    body = (
      <ul className="decision-history__list" aria-label="Decisions" onKeyDown={onKeyDown}>
        {shown.map((e, i) => (
          <li key={e.id}>
            <Row
              entry={e}
              ref={(el) => {
                rows.current[i] = el;
              }}
              tabIndex={i === at ? 0 : -1}
              onFocus={() => setCurrent(i)}
              open={openDecision}
              selected={e.id === selectedId}
            />
          </li>
        ))}
      </ul>
    );

  return (
    <div className="decision decision-history" role="region" aria-label="Decision history">
      <header className="decision__head">
        <h2 className="decision__title">Decisions</h2>
        {project?.kind === "ready" && !project.summary.unavailable && (
          <p className="decision__meta">
            <span>{counts.open} waiting for you</span>
            {project.summary.counts.blocking > 0 && (
              <span className="decision-history__blocking">
                {project.summary.counts.blocking} blocking work
              </span>
            )}
            <span>{counts.answered} answered</span>
            <span>
              {project.summary.counts.superseded + project.summary.counts.withdrawn} closed
            </span>
            {project.summary.counts.invalid > 0 && (
              <span>{project.summary.counts.invalid} invalid</span>
            )}
          </p>
        )}
      </header>
      {project?.kind === "ready" && !project.summary.unavailable && entries.length > 0 && (
        <div className="decision-history__bar">
          {/* One tab stop with the arrow keys, as the widgets' choices (WB-46, T-INV-46). */}
          <SegmentedChoice
            label="Show"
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
            placeholder="Search titles, questions, answers, comments…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query !== "") {
                e.preventDefault();
                setQuery("");
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                move(0);
              }
            }}
          />
          {archivedCount > 0 && (
            <label className="decision-history__archived">
              <input
                type="checkbox"
                checked={withArchived}
                onChange={(e) => {
                  setWithArchived(e.target.checked);
                  if (e.target.checked) decisions.getState().loadArchived(projectId);
                }}
              />
              Archived <span className="decision-history__count">{archivedCount}</span>
            </label>
          )}
          <label className="decision-history__sort">
            Sort
            <select value={sort} onChange={(e) => setSort(e.target.value as HistorySort)}>
              <option value="waiting">Waiting first</option>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>
      )}
      {withArchived && archive?.kind === "loading" && (
        <p className="decision__hint" role="status">
          Reading the archive…
        </p>
      )}
      {withArchived && archive?.kind === "error" && (
        <p className="decision__hint" role="alert">
          Could not read the archive: {archive.message}
        </p>
      )}
      {q !== "" && pendingTexts > 0 && shown.length > 0 && (
        <p className="decision__hint" role="status">
          Searching the full text of {pendingTexts} more decision{pendingTexts === 1 ? "" : "s"}…
        </p>
      )}
      {body}
    </div>
  );
}

function Row({
  entry: e,
  open,
  selected,
  ...button
}: {
  entry: DecisionEntry;
  open?: (id: string) => void;
  selected: boolean;
  ref: (el: HTMLButtonElement | null) => void;
  tabIndex: number;
  onFocus(): void;
}) {
  const marker = markerOf(e);
  const date = historyDate(e);
  const meta: string[] = [];
  if (e.status === "pending" && e.priority === "blocking") meta.push("Blocking work");
  if (e.category) meta.push(CATEGORY_TEXT[e.category]);
  if (e.versions > 1) meta.push(`${e.versions} answer versions`);
  if (e.status === "answered")
    meta.push(
      e.provenance === "kodare"
        ? e.answeredBy === "claude_auto"
          ? "Answered automatically by Claude Code"
          : "Answered in Kodare"
        : "External answer",
    );
  if (e.status === "pending" && e.proposal === "open") meta.push("Claude proposes an answer");
  if (e.used) meta.push("Used by Claude Code");
  if (e.archived) meta.push("Archived");
  if (e.editedAfterSeen) meta.push("Changed after first seen");
  return (
    <button
      type="button"
      className={`decision-row decision-row--${marker ?? "none"}${e.status === "pending" && e.priority === "blocking" ? " decision-row--blocking" : ""}${selected ? " decision-row--selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      {...selectableRow(() => open?.(e.id))}
      disabled={!open}
      {...button}
    >
      <span
        className={`decision-row__dot documents__decision documents__decision--${marker ?? "none"}`}
        aria-hidden="true"
      />
      <span className="decision-row__main">
        <span className="decision-row__title">
          <span className="decision__id">{e.id}</span>{" "}
          {e.title !== null ? visible(e.title) : "(title not readable)"}
        </span>
        <span className="decision-row__meta">
          <span className={`decision-row__status decision-row__status--${marker ?? "none"}`}>
            {fullStatusText(e.status, e.was)}
          </span>
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </span>
      </span>
      {date && (
        <time className="decision-row__date" dateTime={date}>
          {dateText(date)}
        </time>
      )}
    </button>
  );
}

/** Each decision's full text while a search is typed: loaded `READS` at a time, kept per decision until it changes. */
function useFullTexts(
  decisions: DecisionsStore,
  projectId: string,
  entries: DecisionEntry[],
  active: boolean,
): Map<string, { stamp: string; text: string }> {
  const [texts, setTexts] = useState(() => new Map<string, { stamp: string; text: string }>());
  const running = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    let live = true;
    const queue = entries.filter(
      (e) => texts.get(e.id)?.stamp !== stamp(e) && !running.current.has(`${e.id}|${stamp(e)}`),
    );
    const next = async (): Promise<void> => {
      const e = queue.shift();
      if (!e || !live) return;
      const key = `${e.id}|${stamp(e)}`;
      running.current.add(key);
      let text = "";
      try {
        text = detailText(await decisions.getState().fetchDetail(projectId, e.id));
      } catch {
        // Not readable now: found by its summary words only.
      }
      running.current.delete(key);
      setTexts((m) => new Map(m).set(e.id, { stamp: stamp(e), text }));
      if (!live) return;
      return next();
    };
    for (let i = 0; i < READS; i++) void next();
    return () => {
      live = false;
    };
    // `texts` is read for what is missing; a new result must not restart the reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decisions, projectId, entries, active]);
  return texts;
}
