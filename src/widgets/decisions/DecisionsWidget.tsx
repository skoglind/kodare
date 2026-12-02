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
//
// T-INV-48: each pending row names its ID in the meta line; a Recent row says when ("answered 2 h ago", WB-27); a
// counting row has Pause beside it (D-165: the countdown stops for good); the context menu (right click, the Menu key
// or Shift+F10) opens the decision, opens it in the Inbox window or copies its ID; the footer shows auto mode's level,
// which opens the setting (WB-24); blocking is amber everywhere (WB-28).
//
// TASK-000052 (TASKS-UX-02): the same body is the Decisions tab beside Workspace (`decisionsTab`), with the room of a
// whole panel: "Waiting for you" always headed with its count, every invalid file, and "Answered and closed" — the
// latest HISTORY_SHOWN answered, withdrawn and superseded decisions, newest first — instead of the few Recent ones;
// its footer says "Open Decision Inbox window".
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { DecisionCategory, DecisionEntry, DecisionsSummary } from "../../ipc/types";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import type { DecisionsStore } from "../../state/decisions";
import { decisionViewOf } from "../../state/documents";
import type { NoticeLevel } from "../../state/notices";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { openSettingsAt } from "../SettingsButton";
import { ageText } from "../WidgetFrame";
import { visible } from "../git/visible";
import { THEN_REFRESH } from "../states";
import { AutoChip, DECISION_SETTINGS } from "./AutoChip";
import { registerRowFocus } from "./focusReturn";
import { pendingText } from "./DecisionBadge";
import { selectableRow } from "../../ui/selection";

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
  /** The Decision Inbox window (T-M7-06), on `decisionId` when given (the row's menu); without it no button. */
  openInbox?(projectId: string, decisionId?: string): void;
  countdown?: AutoCountdown;
  /** Auto mode's settings, for the footer's level chip (T-INV-48, WB-24); without it no chip. */
  auto?: DecisionAutoStore;
  /** Copies text to the clipboard (the row menu's "Copy ID"); without it no such item. */
  copy?(text: string): Promise<void>;
  /** Reports a failed action (Initialize structure, Copy ID) or a confirmation. */
  notify?(text: string, level?: NoticeLevel): void;
}

/** How many closed decisions the Recent list shows. */
export const RECENT = 4;
/** How many invalid decisions are listed under their count. */
export const INVALID_SHOWN = 3;
/** How many answered / closed decisions the Decisions tab lists (TASK-000052); the rest are in History. */
export const HISTORY_SHOWN = 30;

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
        Claude will answer in {Math.max(0, Math.ceil(left))} s — Pause or open it to stop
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
        <span className="decisions__id">{entry.id}</span>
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

function RecentRow({ entry, now }: { entry: DecisionEntry; now: number }) {
  const status = recentStatus(entry);
  // When it was answered or closed (the last event; WB-27): relative here, absolute in the tooltip.
  const t = entry.lastEventAt ? Date.parse(entry.lastEventAt) : NaN;
  const when = Number.isNaN(t) ? null : ageText(Math.max(0, now - t));
  return (
    <span className="decisions__line">
      <span className="decisions__title">{titleOf(entry)}</span>
      <span
        className={`decisions__status decisions__status--${status.tone}`}
        title={`${status.tip}${Number.isNaN(t) ? "" : ` — ${new Date(t).toLocaleString()}`}`}
      >
        {status.text}
        {when !== null && <span className="decisions__when"> · {when}</span>}
      </span>
    </span>
  );
}

/** Pause beside a row whose auto-mode countdown runs (WB-27, D-165): the countdown stops for good. */
function PauseButton({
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
  if (left === null || !countdown.pause) return null;
  return (
    <button
      type="button"
      className="decisions__pause"
      aria-label={`Pause: Claude Code will not answer ${entry.id}`}
      title="Claude Code will not answer this decision by itself"
      onClick={() => countdown.pause?.(projectId, entry.id)}
    >
      Pause
    </button>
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
      {why.detail ? `: ${visible(why.detail)}` : ""}. Check that the folder can be read,{" "}
      {THEN_REFRESH}.
    </p>
  );
}

function DecisionsBody({
  projectId,
  data,
  openView,
  services,
  tab = false,
}: WidgetBodyProps<DecisionsSummary> & {
  services: DecisionsWidgetServices;
  /** The Decisions tab (TASK-000052) rather than the widget in Workspace. */
  tab?: boolean;
}) {
  const now = useMinuteClock();
  const live = useStore(services.decisions, (s) => s.live);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const [current, setCurrent] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: DecisionEntry } | null>(null);

  const pending = data.unavailable ? [] : data.entries.filter((e) => e.status === "pending");
  const invalid = data.unavailable ? [] : data.entries.filter((e) => e.status === "invalid");
  const shownInvalid = tab ? invalid : invalid.slice(0, INVALID_SHOWN);
  const closed = data.unavailable
    ? []
    : data.entries.filter((e) => e.status !== "pending" && e.status !== "invalid");
  const recent = closed.slice(0, tab ? HISTORY_SHOWN : RECENT);
  const order = [...pending, ...shownInvalid, ...recent].map((e) => e.id);
  const lost = data.unavailable ? [] : data.entries.filter((e) => e.recordedAnswersLost > 0);
  const lostCount = lost.reduce((n, e) => n + e.recordedAnswersLost, 0);
  const focusId = current !== null && order.includes(current) ? current : (order[0] ?? null);

  // The decision view's Esc comes back to the row it was opened from (or the row the id has now).
  useEffect(
    () =>
      registerRowFocus(projectId, (decisionId) => {
        const row = rows.current.get(decisionId);
        // Not in a hidden left-panel tab (TASK-000052: the widget and the Decisions tab both list the row).
        if (!row || !row.isConnected || row.closest("[hidden]")) return false;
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

  // The row's menu (WB-27): Open, Open in the Inbox window, Copy ID.
  const menuItems = (entry: DecisionEntry): MenuItem[] => {
    const items: MenuItem[] = [];
    if (openView) items.push({ label: "Open", onSelect: () => open(entry.id) });
    if (services.openInbox)
      items.push({
        label: "Open in Inbox window",
        onSelect: () => {
          services.countdown?.pause?.(projectId, entry.id);
          services.openInbox!(projectId, entry.id);
        },
      });
    if (services.copy)
      items.push({
        label: "Copy ID",
        onSelect: () =>
          void services.copy!(entry.id).then(
            () => services.notify?.(`Copied ${entry.id}.`, "info"),
            (e: unknown) =>
              services.notify?.(`Could not copy ${entry.id}: ${toIpcError(e).message}`, "warning"),
          ),
      });
    return items;
  };
  const showMenu = (entry: DecisionEntry, x: number, y: number) => {
    if (menuItems(entry).length > 0) setMenu({ x, y, entry });
  };
  // The focus goes back to the row when the menu took it along (T-UX-01: a click elsewhere keeps its own focus).
  const closeMenu = () => {
    const id = menu?.entry.id ?? null;
    setMenu(null);
    if (id !== null)
      setTimeout(() => {
        const at = document.activeElement;
        const row = rows.current.get(id);
        if (row?.isConnected && (at === null || at === document.body)) row.focus();
      }, 0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (order.length === 0 || focusId === null) return;
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-decision-row]")?.dataset
        .decisionRow;
      const entry = data.entries.find((x) => x.id === id);
      const row = id !== undefined ? rows.current.get(id) : undefined;
      if (!entry || !row) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      showMenu(entry, r.left, r.bottom);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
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
    <li
      key={entry.id}
      className="decisions__item"
      onContextMenu={(e) => {
        e.preventDefault();
        // A menu key's click event has no position: under the row instead.
        const keyboard = e.clientX === 0 && e.clientY === 0;
        const r = e.currentTarget.getBoundingClientRect();
        showMenu(entry, keyboard ? r.left : e.clientX, keyboard ? r.bottom : e.clientY);
      }}
    >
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
        {...selectableRow(() => open(entry.id))}
      >
        {pendingRow ? (
          <PendingRow
            projectId={projectId}
            entry={entry}
            now={now}
            countdown={services.countdown ?? NO_COUNTDOWN}
          />
        ) : (
          <RecentRow entry={entry} now={now} />
        )}
      </button>
      {pendingRow && entry.proposal === "open" && services.countdown && (
        <PauseButton projectId={projectId} entry={entry} countdown={services.countdown} />
      )}
    </li>
  );

  const { counts } = data;
  const historyCount = counts.answered + counts.superseded + counts.withdrawn + counts.invalid;
  const name = visible(services.projectName(projectId));
  return (
    <div className={tab ? "decisions decisions--tab" : "decisions"}>
      {live.kind === "failed" && (
        <p className="widget__note widget__note--stale" role="status">
          Not updating by itself ({visible(live.message)}). Press Refresh (⟳) to see new decisions.
        </p>
      )}
      <div className="decisions__lists" onKeyDown={onKeyDown}>
        {tab && (
          <h3 className="decisions__heading">
            Waiting for you <span className="decisions__count">{pending.length}</span>
          </h3>
        )}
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
        {recent.length > 0 && !tab && (
          <section className="decisions__group" aria-label="Recent">
            <h3 className="decisions__heading">Recent</h3>
            <ul className="decisions__list">{recent.map((e) => row(e, false))}</ul>
          </section>
        )}
        {tab && (
          <section className="decisions__group" aria-label="Answered and closed">
            <h3 className="decisions__heading">
              Answered and closed <span className="decisions__count">{closed.length}</span>
            </h3>
            {recent.length > 0 ? (
              <ul className="decisions__list">{recent.map((e) => row(e, false))}</ul>
            ) : (
              <p className="widget__note">None yet.</p>
            )}
            {closed.length > recent.length && (
              <p className="widget__note">
                The latest {recent.length} of {closed.length}
                {services.openHistory ? "; the rest in History" : ""}.
              </p>
            )}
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
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={`${menu.entry.id}: ${titleOf(menu.entry)}`}
          label={`Actions for decision ${menu.entry.id}`}
          items={menuItems(menu.entry)}
          onClose={closeMenu}
        />
      )}
      {(services.openHistory || services.openInbox || services.auto) && (
        <div className="decisions__footer">
          {services.openHistory && (
            <button type="button" onClick={() => services.openHistory!(projectId)}>
              History ({historyCount})
            </button>
          )}
          {services.openInbox && (
            <button type="button" onClick={() => services.openInbox!(projectId)}>
              {tab ? "Open Decision Inbox window" : "Open Inbox window"}
            </button>
          )}
          {services.auto && (
            <AutoChip
              projectId={projectId}
              auto={services.auto}
              onOpen={
                openView
                  ? (keyboard) => openSettingsAt(openView, projectId, DECISION_SETTINGS, keyboard)
                  : undefined
              }
            />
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

/** The Decisions tab beside Workspace (TASK-000052): the same body with the room of the whole panel, over the same
 * per-project sources as the widget (shown in a WidgetFrame of its own, like the Tasks tab). */
export function decisionsTab(services: DecisionsWidgetServices): WidgetDefinition {
  function DecisionsTabBody(props: WidgetBodyProps<DecisionsSummary>) {
    return <DecisionsBody {...props} services={services} tab />;
  }
  return defineWidget<DecisionsSummary>({
    id: "decisions",
    title: "Decisions",
    source: (projectId) => services.decisions.getState().sourceOf(projectId),
    // The count is the tab label's badge.
    count: () => null,
    isEmpty: () => false,
    emptyText: "",
    Body: DecisionsTabBody,
  });
}
