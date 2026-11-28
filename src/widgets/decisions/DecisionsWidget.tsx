// The Decisions widget (T-M7-02; REQ-DEC-13, REQ-WS-02; AC-M7-01, -02, -09, -12; D-160, D-164, D-165): the project's
// own decisions only (its resolved AI workspace's `decisions/`, no cross-project list).
//
// - Waiting for you: the pending decisions, blocking first (the summary's order) and highlighted; per decision the
//   title, "Blocking", category, unanswered required questions, blocked tasks, when it was created (absolute in the
//   tooltip) and Claude's open proposal — with the auto-mode countdown when one runs (T-M7-04: opening the
//   decision from here pauses it, D-165).
// - Invalid files: counted on a red line, with up to INVALID_SHOWN of them below it (open one to see what is wrong).
// - Recent: the last few answered / closed decisions, one line each, their state in plain words.
// - Lost answers (T-M6-08, T-M7-05): a warning line when answers saved in Kodare are missing or changed in the folder,
//   with the decisions concerned (each opens its decision, where the banner says which versions).
// - Nothing pending: one quiet line ("No open decisions in <project>."), no alert and no badge (AC-M7-02, D-179).
// - Unavailable: why in plain words and what to do ("Initialize structure", "Open Settings").
// - The rows are one tab stop with roving focus: Up/Down, Home/End, Enter (or a click) opens the decision's tab; the
//   decision view's Esc comes back to the same row (focusReturn.ts).
// All decision text is untrusted: shown as text nodes only, with invisible / direction characters made visible.
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import type { DecisionCategory, DecisionEntry, DecisionsSummary } from "../../ipc/types";
import type { DecisionsStore } from "../../state/decisions";
import { decisionViewOf } from "../../state/documents";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { ageText } from "../WidgetFrame";
import { visible } from "../git/visible";
import { registerRowFocus } from "./focusReturn";
import { pendingText } from "./DecisionBadge";

/** The auto-mode countdown of an open proposal (D-165; run by T-M7-04/05): seconds left, null when none runs. */
export interface AutoCountdown {
  subscribe(listener: () => void): () => void;
  secondsLeft(projectId: string, decisionId: string): number | null;
  /** The user stepped in on the decision (opened it from the widget): its countdown stops for good (D-165). */
  pause?(projectId: string, decisionId: string): void;
}

export interface DecisionsWidgetServices {
  decisions: DecisionsStore;
  /** The project's name, for the empty text ("No open decisions in my-project."). */
  projectName(projectId: string): string;
  /** "Initialize structure" (T-M5-05) on the project's AI workspace; absent when it cannot be offered. */
  initialize?(projectId: string): Promise<unknown>;
  /** Opens Settings › Project (where the AI workspace is set up). */
  openSettings?(projectId: string): void;
  /** History (T-M7-03); without it the widget shows no History entry. */
  openHistory?(projectId: string): void;
  /** The Decision Inbox window (T-M7-06); without it no button. */
  openInbox?(projectId: string): void;
  countdown?: AutoCountdown;
  /** Reports a failed action (Initialize structure). */
  notify?(text: string): void;
}

/** How many closed decisions the Recent list shows. */
export const RECENT = 4;
/** How many invalid decisions are listed under their count. */
export const INVALID_SHOWN = 3;

const CATEGORIES: Record<DecisionCategory, string> = {
  product: "Product",
  architecture: "Architecture",
  security: "Security",
  data_model: "Data model",
  persistence: "Persistence",
  interface: "Interface",
  dependency: "Dependency",
  compatibility: "Compatibility",
  requirements: "Requirements",
  maintenance: "Maintenance",
  other: "Other",
};

/** A decision's title as shown (untrusted; its id when it has none). */
const titleOf = (e: DecisionEntry): string => (e.title ? visible(e.title) : e.id);

/** What a closed decision's line says, and its tone. */
export function recentStatus(e: DecisionEntry): { text: string; tone: string; tip: string } {
  switch (e.status) {
    case "answered": {
      const corrected = (e.activeVersion ?? 1) > 1;
      if (e.answeredBy === "claude_auto")
        return {
          text: "Answered by Claude",
          tone: "answered",
          tip: "Answered automatically by Claude Code (auto mode)",
        };
      if (e.provenance === "external")
        return {
          text: corrected ? "Corrected" : "Answered",
          tone: "answered",
          tip: "Answered outside Kodare (no Kodare record on this machine)",
        };
      return corrected
        ? {
            text: "Corrected",
            tone: "answered",
            tip: `Answer corrected (version ${e.activeVersion})`,
          }
        : { text: "Answered", tone: "answered", tip: "Answered" };
    }
    case "withdrawn":
      return {
        text: "Withdrawn",
        tone: "closed",
        tip: "Claude Code withdrew this decision",
      };
    case "superseded":
      return {
        text: "Superseded",
        tone: "closed",
        tip: "Claude Code replaced this decision with a newer one",
      };
    case "invalid":
      return {
        text: "Invalid file",
        tone: "invalid",
        tip: "The decision's files do not follow the protocol; open it to see what is wrong",
      };
    case "pending":
      return { text: "Waiting for you", tone: "pending", tip: "Waiting for your answer" };
  }
}

/** "2 h ago" with the absolute date as the tooltip; nothing for a missing or unreadable date. */
function created(at: string | null, now: number): { text: string; tip: string } | null {
  if (!at) return null;
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  return { text: ageText(Math.max(0, now - t)), tip: `Created ${new Date(t).toLocaleString()}` };
}

/** "T-1, T-2, T-3 +2" (untrusted ids). */
function tasksText(tasks: string[]): string {
  const shown = tasks.slice(0, 3).map(visible).join(", ");
  return tasks.length > 3 ? `${shown} +${tasks.length - 3}` : shown;
}

/** The clock for "3 h ago", ticking every minute while the body is shown. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const NO_COUNTDOWN: AutoCountdown = { subscribe: () => () => undefined, secondsLeft: () => null };

function Proposal({
  projectId,
  entry,
  countdown,
}: {
  projectId: string;
  entry: DecisionEntry;
  countdown: AutoCountdown;
}) {
  const left = useSyncExternalStore(countdown.subscribe, () =>
    countdown.secondsLeft(projectId, entry.id),
  );
  if (left !== null)
    return (
      <span className="decisions__proposal decisions__proposal--auto" role="timer">
        Claude will answer in {Math.max(0, Math.ceil(left))} s — open it to stop
      </span>
    );
  return <span className="decisions__proposal">Claude has proposed an answer</span>;
}

function PendingRow({
  projectId,
  entry,
  now,
  countdown,
}: {
  projectId: string;
  entry: DecisionEntry;
  now: number;
  countdown: AutoCountdown;
}) {
  const blocking = entry.priority === "blocking";
  const date = created(entry.createdAt, now);
  const left = entry.unansweredRequired ?? 0;
  return (
    <>
      <span className="decisions__line">
        <span className="decisions__title">{titleOf(entry)}</span>
        {blocking && (
          <span
            className="decisions__chip decisions__chip--blocking"
            title="Claude Code's work waits for this answer"
          >
            Blocking
          </span>
        )}
      </span>
      <span className="decisions__meta">
        {entry.category && <span>{CATEGORIES[entry.category] ?? visible(entry.category)}</span>}
        {left > 0 && (
          <span>
            {left} {left === 1 ? "question" : "questions"} to answer
          </span>
        )}
        {entry.blockedTasks.length > 0 && (
          <span title={`Blocks ${entry.blockedTasks.map(visible).join(", ")}`}>
            blocks {tasksText(entry.blockedTasks)}
          </span>
        )}
        {date && <span title={date.tip}>{date.text}</span>}
      </span>
      {entry.proposal === "open" && (
        <Proposal projectId={projectId} entry={entry} countdown={countdown} />
      )}
    </>
  );
}

function RecentRow({ entry }: { entry: DecisionEntry }) {
  const status = recentStatus(entry);
  return (
    <span className="decisions__line">
      <span className="decisions__title">{titleOf(entry)}</span>
      <span className={`decisions__status decisions__status--${status.tone}`} title={status.tip}>
        {status.text}
      </span>
    </span>
  );
}

function Unavailable({
  projectId,
  summary,
  services,
}: {
  projectId: string;
  summary: DecisionsSummary;
  services: DecisionsWidgetServices;
}) {
  const [busy, setBusy] = useState(false);
  const why = summary.unavailable!;
  if (why.reason === "noFolder")
    return (
      <div className="decisions__unavailable">
        <p className="widget__note">
          The AI workspace has no <code>decisions/</code> folder yet. Initialize its structure so
          Claude Code can ask you here.
        </p>
        {services.initialize && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void services.initialize!(projectId)
                .catch((e: unknown) =>
                  services.notify?.(
                    `Could not initialize the AI workspace: ${e instanceof Error ? e.message : String(e)}`,
                  ),
                )
                .finally(() => {
                  setBusy(false);
                  services.decisions.getState().refresh(projectId);
                });
            }}
          >
            {busy ? "Initializing…" : "Initialize structure"}
          </button>
        )}
      </div>
    );
  if (why.reason === "aiWorkspace")
    return (
      <div className="decisions__unavailable">
        <p className="widget__note">
          Decisions need this project&apos;s AI workspace, which is not ready
          {why.detail ? ` (${visible(why.detail)})` : ""}. Set it up in Settings › Project.
        </p>
        {services.openSettings && (
          <button type="button" onClick={() => services.openSettings!(projectId)}>
            Open Settings
          </button>
        )}
      </div>
    );
  return (
    <p className="widget__note widget__note--error" role="alert">
      Kodare cannot read the <code>decisions/</code> folder
      {why.detail ? `: ${visible(why.detail)}` : ""}. Check that the folder can be read, then
      refresh (⟳).
    </p>
  );
}

function DecisionsBody({
  projectId,
  data,
  openView,
  services,
}: WidgetBodyProps<DecisionsSummary> & { services: DecisionsWidgetServices }) {
  const now = useMinuteClock();
  const live = useStore(services.decisions, (s) => s.live);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const [current, setCurrent] = useState<string | null>(null);

  const pending = data.unavailable ? [] : data.entries.filter((e) => e.status === "pending");
  const invalid = data.unavailable ? [] : data.entries.filter((e) => e.status === "invalid");
  const shownInvalid = invalid.slice(0, INVALID_SHOWN);
  const recent = data.unavailable
    ? []
    : data.entries.filter((e) => e.status !== "pending" && e.status !== "invalid").slice(0, RECENT);
  const order = [...pending, ...shownInvalid, ...recent].map((e) => e.id);
  const lost = data.unavailable ? [] : data.entries.filter((e) => e.recordedAnswersLost > 0);
  const lostCount = lost.reduce((n, e) => n + e.recordedAnswersLost, 0);
  const focusId = current !== null && order.includes(current) ? current : (order[0] ?? null);

  // The decision view's Esc comes back to the row it was opened from (or the row the id has now).
  useEffect(
    () =>
      registerRowFocus(projectId, (decisionId) => {
        const row = rows.current.get(decisionId);
        if (!row || !row.isConnected) return false;
        setCurrent(decisionId);
        row.focus();
        return true;
      }),
    [projectId],
  );

  if (data.unavailable)
    return <Unavailable projectId={projectId} summary={data} services={services} />;

  const open = (id: string) => {
    setCurrent(id);
    // Opening it is the user stepping in: a running auto-mode countdown stops for good (D-165).
    services.countdown?.pause?.(projectId, id);
    openView?.(decisionViewOf(id));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (order.length === 0 || focusId === null) return;
    const at = order.indexOf(focusId);
    let next: number;
    if (e.key === "ArrowDown") next = Math.min(order.length - 1, at + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = order.length - 1;
    else return;
    e.preventDefault();
    const id = order[next]!;
    setCurrent(id);
    rows.current.get(id)?.focus();
  };

  const row = (entry: DecisionEntry, pendingRow: boolean) => (
    <li key={entry.id}>
      <button
        type="button"
        ref={(el) => {
          if (el) rows.current.set(entry.id, el);
          else rows.current.delete(entry.id);
        }}
        className={`decisions__row decisions__row--${pendingRow ? (entry.priority === "blocking" ? "blocking" : "pending") : "recent"}`}
        tabIndex={entry.id === focusId ? 0 : -1}
        data-decision-row={entry.id}
        title={`${entry.id} — open the decision`}
        onFocus={() => setCurrent(entry.id)}
        onClick={() => open(entry.id)}
      >
        {pendingRow ? (
          <PendingRow
            projectId={projectId}
            entry={entry}
            now={now}
            countdown={services.countdown ?? NO_COUNTDOWN}
          />
        ) : (
          <RecentRow entry={entry} />
        )}
      </button>
    </li>
  );

  const { counts } = data;
  const historyCount = counts.answered + counts.superseded + counts.withdrawn + counts.invalid;
  const name = visible(services.projectName(projectId));
  return (
    <div className="decisions">
      {live.kind === "failed" && (
        <p className="widget__note widget__note--stale" role="status">
          Not updating by itself ({visible(live.message)}). Refresh (⟳) to see new decisions.
        </p>
      )}
      <div className="decisions__lists" onKeyDown={onKeyDown}>
        {pending.length > 0 ? (
          <section className="decisions__group" aria-label="Waiting for you">
            <p
              className={`decisions__summary${counts.blocking > 0 ? " decisions__summary--blocking" : ""}`}
            >
              {pendingText(counts)}
            </p>
            <ul className="decisions__list">{pending.map((e) => row(e, true))}</ul>
          </section>
        ) : (
          <p className="widget__note decisions__none">
            No open decisions in {name}.
            {data.entries.length === 0 && " When Claude Code needs your answer, it asks here."}
          </p>
        )}
        {invalid.length > 0 && (
          <section className="decisions__group" aria-label="Invalid decision files">
            <p className="decisions__invalid">
              {invalid.length} invalid decision {invalid.length === 1 ? "file" : "files"} — open one
              to see what is wrong
            </p>
            <ul className="decisions__list">{shownInvalid.map((e) => row(e, false))}</ul>
            {invalid.length > shownInvalid.length && (
              <p className="widget__note">
                and {invalid.length - shownInvalid.length} more
                {services.openHistory ? " in History" : ""}
              </p>
            )}
          </section>
        )}
        {recent.length > 0 && (
          <section className="decisions__group" aria-label="Recent">
            <h3 className="decisions__heading">Recent</h3>
            <ul className="decisions__list">{recent.map((e) => row(e, false))}</ul>
          </section>
        )}
      </div>
      {lost.length > 0 && (
        <section className="decisions__group" aria-label="Lost answers">
          <p className="decisions__lost" role="note">
            {lostCount === 1
              ? "1 answer saved in Kodare is"
              : `${lostCount} answers saved in Kodare are`}{" "}
            missing or changed in <code>decisions/</code> — open the decision to see which:{" "}
            {lost.map((e, i) => (
              <span key={e.id}>
                {i > 0 && ", "}
                <button
                  type="button"
                  className="decisions__lost-link"
                  title={`${e.id} — open the decision`}
                  onClick={() => open(e.id)}
                >
                  {e.id}
                </button>
              </span>
            ))}
          </p>
        </section>
      )}
      {(services.openHistory || services.openInbox) && (
        <div className="decisions__footer">
          {services.openHistory && (
            <button type="button" onClick={() => services.openHistory!(projectId)}>
              History ({historyCount})
            </button>
          )}
          {services.openInbox && (
            <button type="button" onClick={() => services.openInbox!(projectId)}>
              Open Inbox window
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The Decisions widget over the decisions store's per-project sources. */
export function decisionsWidget(services: DecisionsWidgetServices): WidgetDefinition {
  function DecisionsWidgetBody(props: WidgetBodyProps<DecisionsSummary>) {
    return <DecisionsBody {...props} services={services} />;
  }
  return defineWidget<DecisionsSummary>({
    id: "decisions",
    title: "Decisions",
    source: (projectId) => services.decisions.getState().sourceOf(projectId),
    // The pending count; none at 0 or while the folder is unavailable (AC-M7-02).
    count: (d) => (d.unavailable || d.counts.pending === 0 ? null : d.counts.pending),
    // Never hidden behind the empty text: the History entry and the quiet "no open decisions" line stay.
    isEmpty: () => false,
    emptyText: "",
    Body: DecisionsWidgetBody,
  });
}
