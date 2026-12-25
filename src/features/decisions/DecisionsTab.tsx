// The project's own decisions only. The rows are one tab stop with roving focus; the decision
// view's Esc comes back to the same row (ui/rowFocus.ts). All decision text is untrusted: text
// nodes only, with invisible and direction characters made visible.
import { useStore, type StoreApi } from "zustand";
import { Button } from "../../ui/common/Button";
import type { AgentInfo, DecisionEntry, DecisionsSummary } from "../../ipc/types";
import { shortName, useAgent } from "../../state/agents";
import type { DecisionsStore } from "../../state/decisions";
import { decisionViewOf, viewTabId, type DocumentsModel } from "../../state/documents";
import type { NoticeLevel } from "../../state/notices";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../../widgets/registry";
import { ageText, useNow } from "../../ui/common/age";
import { visible } from "../../text/visible";
import { useListRows } from "../../ui/useListRows";
import { previewRow } from "../../ui/selection";
import { FolderUnavailable, LiveFailedNote } from "../../ui/common/loadStates";
import { stampText } from "../../text/stamp";
import { useDecisionMenu } from "./useDecisionMenu";

export interface DecisionsServices {
  decisions: DecisionsStore;
  /** The row of the decision that is the active tab there is marked. */
  documents(projectId: string): StoreApi<DocumentsModel>;
  /** "Create folders" on the project's AI workspace; absent when it cannot be offered. */
  initialize?(projectId: string): Promise<unknown>;
  /** Settings › Project, where the AI workspace is set up. */
  openSettings?(projectId: string): void;
  /** Without it the tab has no button for all decisions. */
  openHistory?(projectId: string): void;
  /** On `decisionId` when given (the row's menu); without it no button. */
  openInbox?(projectId: string, decisionId?: string): void;
  /** Without it the row menu has no "Copy ID". */
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

/** The rest are in All decisions. */
const HISTORY_SHOWN = 30;

/** Untrusted; its id when it has none. */
const titleOf = (e: DecisionEntry): string => (e.title ? visible(e.title) : e.id);

function recentStatus(
  e: DecisionEntry,
  agent: AgentInfo,
): { text: string; tone: string; tip?: string } {
  switch (e.status) {
    case "answered": {
      const corrected = (e.activeVersion ?? 1) > 1;
      if (e.answeredBy === "claude_auto")
        return {
          text: `Answered by ${shortName(agent)}`,
          tone: "answered",
          tip: `Answered automatically by ${agent.name}`,
        };
      if (e.provenance === "external")
        return {
          text: corrected ? "Corrected" : "Answered",
          tone: "answered",
          tip: "Answered outside Kodare",
        };
      if (e.provenance === "chat")
        return { text: "Answered", tone: "answered", tip: "Answered in the chat" };
      return { text: corrected ? "Corrected" : "Answered", tone: "answered" };
    }
    case "withdrawn":
      return { text: "Withdrawn", tone: "closed" };
    case "superseded":
      return { text: "Superseded", tone: "closed" };
    case "invalid":
      return { text: "Invalid file", tone: "invalid" };
    case "pending":
      return { text: "Open", tone: "pending" };
  }
}

/** "T-1, T-2, T-3 +2" (untrusted ids). */
function tasksText(tasks: string[]): string {
  const shown = tasks.slice(0, 3).map(visible).join(", ");
  return tasks.length > 3 ? `${shown} +${tasks.length - 3}` : shown;
}

function PendingRow({ entry }: { entry: DecisionEntry }) {
  const blocking = entry.priority === "blocking";
  const left = entry.unansweredRequired ?? 0;
  return (
    <>
      <span className="decisions__line">
        <span className="decisions__title">{titleOf(entry)}</span>
        {blocking && (
          <span className="state-chip state-chip--warn">
            <span aria-hidden="true">! </span>Blocking
          </span>
        )}
      </span>
      <span className="decisions__meta">
        <span className="decisions__id">{entry.id}</span>
        {left > 0 && (
          <span>
            {left} {left === 1 ? "question" : "questions"}
          </span>
        )}
        {entry.blockedTasks.length > 0 && (
          <span title={`Blocks ${entry.blockedTasks.map(visible).join(", ")}`}>
            blocks {tasksText(entry.blockedTasks)}
          </span>
        )}
      </span>
    </>
  );
}

function RecentRow({
  projectId,
  entry,
  now,
}: {
  projectId: string;
  entry: DecisionEntry;
  now: number;
}) {
  const status = recentStatus(entry, useAgent(projectId));
  // The last event: relative here, absolute in the tooltip.
  const t = entry.lastEventAt ? Date.parse(entry.lastEventAt) : NaN;
  const when = Number.isNaN(t) ? null : ageText(Math.max(0, now - t));
  return (
    <span className="decisions__line">
      <span className="decisions__title">{titleOf(entry)}</span>
      <span
        className={`decisions__status decisions__status--${status.tone}`}
        title={
          [status.tip, !Number.isNaN(t) && stampText(t)].filter(Boolean).join(" · ") || undefined
        }
      >
        {status.text}
        {when !== null && <span className="decisions__when"> · {when}</span>}
      </span>
    </span>
  );
}

function DecisionsBody({
  projectId,
  data,
  openView,
  services,
}: WidgetBodyProps<DecisionsSummary> & { services: DecisionsServices }) {
  const now = useNow(true);
  const live = useStore(services.decisions, (s) => s.live);
  const activeTab = useStore(services.documents(projectId), (s) => s.activeId);

  const pending = data.unavailable ? [] : data.entries.filter((e) => e.status === "pending");
  const invalid = data.unavailable ? [] : data.entries.filter((e) => e.status === "invalid");
  const closed = data.unavailable
    ? []
    : data.entries.filter((e) => e.status !== "pending" && e.status !== "invalid");
  const recent = closed.slice(0, HISTORY_SHOWN);
  const order = [...pending, ...invalid, ...recent].map((e) => e.id);
  const lost = data.unavailable ? [] : data.entries.filter((e) => e.recordedAnswersLost > 0);
  const lostCount = lost.reduce((n, e) => n + e.recordedAnswersLost, 0);
  const rows = useListRows("decision", projectId, "decisions.row", order);

  const open = (id: string, keep = true) => {
    rows.setCurrent(id);
    openView?.(decisionViewOf(id), { keep });
  };
  const { rowEvents, menuElement } = useDecisionMenu(
    projectId,
    services,
    openView ? open : undefined,
  );

  if (data.unavailable)
    return (
      <FolderUnavailable
        folder="decisions"
        className="widget__note"
        why={data.unavailable}
        create={services.initialize && (() => services.initialize!(projectId))}
        openSettings={services.openSettings && (() => services.openSettings!(projectId))}
        retry={() => services.decisions.getState().refresh(projectId)}
      />
    );

  const row = (entry: DecisionEntry, pendingRow: boolean) => (
    <li key={entry.id} className="decisions__item" {...rowEvents(entry)}>
      <button
        type="button"
        ref={rows.rowRef(entry.id)}
        className={`decisions__row decisions__row--${pendingRow ? (entry.priority === "blocking" ? "blocking" : "pending") : "recent"}`}
        tabIndex={entry.id === rows.focusId ? 0 : -1}
        data-decision-row={entry.id}
        aria-current={activeTab === viewTabId(decisionViewOf(entry.id)) ? "true" : undefined}
        title={entry.id}
        onFocus={() => rows.onFocus(entry.id)}
        onBlur={rows.onBlur}
        {...previewRow((keep) => open(entry.id, keep))}
      >
        {pendingRow ? (
          <PendingRow entry={entry} />
        ) : (
          <RecentRow projectId={projectId} entry={entry} now={now} />
        )}
      </button>
    </li>
  );

  const { counts } = data;
  const allCount =
    counts.pending + counts.answered + counts.superseded + counts.withdrawn + counts.invalid;
  return (
    <div className="decisions decisions--tab">
      {live.kind === "failed" && <LiveFailedNote message={live.message} />}
      <div className="decisions__lists" onKeyDown={rows.navigate}>
        <section className="decisions__group" aria-label="Open">
          <h3 className="decisions__heading">
            Open <span className="decisions__count">{pending.length}</span>
          </h3>
          {pending.length > 0 && (
            <ul className="decisions__list">{pending.map((e) => row(e, true))}</ul>
          )}
        </section>
        {invalid.length > 0 && (
          <section className="decisions__group" aria-label="Invalid decision files">
            <h3 className="decisions__heading">
              Invalid files <span className="decisions__count">{invalid.length}</span>
            </h3>
            <ul className="decisions__list">{invalid.map((e) => row(e, false))}</ul>
          </section>
        )}
        <section className="decisions__group" aria-label="Answered and closed">
          <h3 className="decisions__heading">
            Answered and closed <span className="decisions__count">{closed.length}</span>
          </h3>
          {recent.length > 0 && (
            <ul className="decisions__list">{recent.map((e) => row(e, false))}</ul>
          )}
        </section>
      </div>
      {lost.length > 0 && (
        <section className="decisions__group" aria-label="Lost answers">
          <p className="decisions__lost" role="note">
            {lostCount === 1 ? "Saved answer" : "Saved answers"} missing or changed:{" "}
            {lost.map((e, i) => (
              <span key={e.id}>
                {i > 0 && ", "}
                <button type="button" className="decisions__lost-link" onClick={() => open(e.id)}>
                  {e.id}
                </button>
              </span>
            ))}
          </p>
        </section>
      )}
      {menuElement}
      {(services.openHistory || services.openInbox) && (
        <div className="decisions__footer">
          {services.openHistory && (
            <Button onClick={() => services.openHistory!(projectId)}>
              All decisions ({allCount})
            </Button>
          )}
          {services.openInbox && (
            <Button title="Opens in its own window" onClick={() => services.openInbox!(projectId)}>
              Decision Inbox
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function decisionsTab(services: DecisionsServices): WidgetDefinition {
  function DecisionsTabBody(props: WidgetBodyProps<DecisionsSummary>) {
    return <DecisionsBody {...props} services={services} />;
  }
  return defineWidget<DecisionsSummary>({
    id: "decisionsTab",
    title: "Decisions",
    source: (projectId) => services.decisions.getState().sourceOf(projectId),
    // The count is the tab label's badge.
    count: () => null,
    isEmpty: () => false,
    emptyText: "",
    Body: DecisionsTabBody,
  });
}
