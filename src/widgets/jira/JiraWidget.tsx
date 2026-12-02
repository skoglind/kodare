// The Jira widget (REQ-JIRA-02, -05, -06, AC-M11-06): the issues assigned to the user that match the filter — key,
// summary and status (coloured by status category), the count, the cap when reached. Refreshed on its interval
// (`jira.refreshMinutes`) while shown, and by its refresh button. Each failure is its own state; data already shown
// stays (stale) after one. A click opens the issue as a document. One choice shows all issues or those of one status,
// each with its count, as the Activity widget does for its sources (D-094).
// T-INV-42 (WA-28, WA-30): two-line rows (the summary on up to two lines, then the key) with the full summary in the
// tooltip; the status pill is a button that opens the status menu, as a right click on the row does; the moved row is
// marked for a moment. The status choice is one tab stop with arrow keys and is kept per project for this run.
// T-INV-38 (WA-29): not set up, a site to confirm and a refused token or filter offer "Open Jira settings", and what is
// missing is named in the form's words.
// T-INV-41 (WA-24, WA-27): the key line also names the type, the priority and how long ago the issue changed; a right
// click (or the menu key) on a row offers "Open in browser", "Copy key", "Copy link" and "Copy branch name" above the
// status changes.
// T-INV-46 (WA-36): the issues are one tab stop — Up / Down / Home / End between the rows, Right to the status button
// (`useRovingRows`).
// TASK-000060 (F-M11-R-08): a site or e-mail the settings reader refused is named as refused, with the reader's reason,
// not as missing.
import { SegmentedChoice } from "../SegmentedChoice";
import { useRovingRows } from "../useRovingRows";

import { ageText, useNow } from "../WidgetFrame";
import { issueMenuItems, type IssueActionServices } from "./issueActions";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { JiraIssue, JiraSearch } from "../../ipc/types";
import type { Source } from "../../state/sources";
import { visible } from "../git/visible";
import { selectableRow } from "../../ui/selection";
import { validIssueKey } from "../../state/documents";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { useTransitions, type TransitionServices } from "./useTransitions";
import { SettingsButton } from "../SettingsButton";
import { failureLink, JIRA_SETTINGS, notSetUpText, settingsFix } from "./setup";

/** A status category as a class name: Jira's three keys, else "unknown" (a server value never adds classes). */
export const categoryClass = (c: string): string =>
  c === "new" || c === "indeterminate" || c === "done" ? c : "unknown";

const CATEGORY_ORDER = ["new", "indeterminate", "done", "unknown"];

/** The statuses among `issues`: To Do-like first, then in progress, then done; else in the order they appear. */
export function statusesOf(issues: readonly JiraIssue[]): string[] {
  const first = new Map<string, number>();
  issues.forEach((i, n) => {
    if (!first.has(i.status)) first.set(i.status, n);
  });
  const rank = (st: string) => {
    const i = issues[first.get(st)!]!;
    return CATEGORY_ORDER.indexOf(categoryClass(i.category));
  };
  return [...first.keys()].sort((a, b) => rank(a) - rank(b) || first.get(a)! - first.get(b)!);
}

/** What a row's key line says after the key: the type, the priority and "updated 3 h ago" (each only when known). */
export function rowFacts(issue: JiraIssue, now: number): string[] {
  const t = issue.updated ? Date.parse(issue.updated) : NaN;
  const age = Number.isNaN(t) ? null : ageText(Math.max(0, now - t));
  return [
    visible(issue.issueType ?? ""),
    visible(issue.priority ?? ""),
    age ? `updated ${age}` : "",
  ].filter((f) => f !== "");
}

/** The status choice (D-094) as one tab stop: the arrow keys, Home and End move the choice (WA-30, T-INV-42). */
function StatusChoice({
  statuses,
  shown,
  count,
  choose,
}: {
  statuses: string[];
  shown: string | null;
  count(status: string | null): number;
  choose(status: string | null): void;
}) {
  const options = [null, ...statuses].map((st) => ({
    value: st,
    label: st === null ? "All" : visible(st),
    count: count(st),
  }));
  return <SegmentedChoice label="Show" options={options} shown={shown} choose={choose} />;
}

function JiraBody({
  projectId,
  data,
  openView,
  transitions,
  actions,
  choice,
}: WidgetBodyProps<JiraSearch> & {
  transitions?: TransitionServices;
  actions?: IssueActionServices;
  choice: StoreApi<{ shown: Record<string, string | null> }>;
}) {
  const change = useTransitions(transitions);
  const now = useNow(data.kind === "issues");
  const chosen = useStore(choice, (s) => s.shown[projectId] ?? null);
  // The states the settings fix name what is missing in the form's words and offer "Open Jira settings" (T-INV-38,
  // WA-29).
  const settings = (
    <SettingsButton projectId={projectId} openView={openView} link={JIRA_SETTINGS} />
  );
  if (data.kind === "notConfigured")
    return (
      <>
        <p className="widget__note">
          Jira is not set up for this project: {visible(notSetUpText(data))}.{" "}
          {data.refused.length > 0
            ? "Correct it"
            : data.missing.length === 1
              ? "Set it"
              : "Set them"}{" "}
          in Settings › Jira.
        </p>
        {settings}
      </>
    );
  if (data.kind === "unconfirmed")
    return (
      <>
        <p className="widget__note">
          The Jira site {visible(data.host)} comes from this project&apos;s file. Confirm it in
          Settings › Jira before Kodare connects to it.
        </p>
        {settings}
      </>
    );
  if (data.kind === "failed")
    return (
      <>
        <p className="widget__note widget__note--error">{visible(data.message)}</p>
        {settingsFix(data.error) && settings}
      </>
    );
  const issues = data.issues.filter((i) => validIssueKey(i.key));
  const statuses = statusesOf(issues);
  // A status chosen before a refresh that no issue has any more: all are shown.
  const shown = chosen !== null && statuses.includes(chosen) ? chosen : null;
  return (
    <>
      {statuses.length > 0 && (
        <StatusChoice
          statuses={statuses}
          shown={shown}
          count={(st) =>
            st === null ? issues.length : issues.filter((i) => i.status === st).length
          }
          choose={(st) => choice.setState((s) => ({ shown: { ...s.shown, [projectId]: st } }))}
        />
      )}
      {data.truncated && (
        <p className="widget__note" role="status">
          Showing the first 500 issues.
        </p>
      )}
      <IssueRows
        issues={issues.filter((i) => shown === null || i.status === shown)}
        moved={change.moved}
        open={change.open}
        now={now}
        openView={openView}
        transitions={transitions}
        actions={actions}
      />
      {change.menu}
    </>
  );
}

/** The issues as one tab stop (T-INV-46, WA-36): Up / Down / Home / End between the rows, Right to the row's status
 * button; Enter opens the issue, the menu key (or Shift+F10) opens the row's menu. */
function IssueRows({
  issues,
  moved,
  open,
  now,
  openView,
  transitions,
  actions,
}: {
  issues: JiraIssue[];
  moved: ReturnType<typeof useTransitions>["moved"];
  open: ReturnType<typeof useTransitions>["open"];
  now: number;
  openView: WidgetBodyProps<JiraSearch>["openView"];
  transitions?: TransitionServices;
  actions?: IssueActionServices;
}) {
  const roving = useRovingRows(issues.length);
  return (
    <ul className="jira__list" aria-label="Jira issues">
      {issues.map((i, n) => (
        <li
          key={i.key}
          className={`jira__row${moved === i.key ? " jira__row--moved" : ""}`}
          onContextMenu={(e) => {
            const extra = actions ? issueMenuItems(i, actions) : [];
            if (!transitions && extra.length === 0) return;
            e.preventDefault();
            const row = e.currentTarget.querySelector<HTMLElement>(".jira__open");
            // The keyboard's menu key gives no pointer position: the menu opens under the row.
            const r = e.currentTarget.getBoundingClientRect();
            const keyboard = e.clientX === 0 && e.clientY === 0;
            open(i, keyboard ? r.left : e.clientX, keyboard ? r.bottom : e.clientY, row, extra);
          }}
        >
          <button
            type="button"
            className="jira__open"
            title={`${i.key}: ${visible(i.summary)}`}
            // Reachable with the arrow keys even when it opens nothing (no document host): not `disabled`.
            aria-disabled={openView ? undefined : true}
            {...roving.row(n)}
            {...selectableRow(() => openView?.(`jira:${i.key}`))}
          >
            <span className="jira__summary">{visible(i.summary)}</span>{" "}
            <span className="jira__line">
              <span className="jira__key">{i.key}</span>
              {rowFacts(i, now).map((f, k) => (
                <span key={k} className="jira__fact">
                  {" · "}
                  {f}
                </span>
              ))}
            </span>
          </button>
          {transitions ? (
            <button
              type="button"
              className={`jira__status jira__status--${categoryClass(i.category)} jira__status--button`}
              aria-haspopup="menu"
              {...roving.side(n)}
              aria-label={`Change status of ${i.key} (now ${visible(i.status)})`}
              title={`Change status of ${i.key}`}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                open(i, r.left, r.bottom, e.currentTarget);
              }}
            >
              {visible(i.status)}
              <span className="jira__caret" aria-hidden="true">
                ▾
              </span>
            </button>
          ) : (
            <span className={`jira__status jira__status--${categoryClass(i.category)}`}>
              {visible(i.status)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The Jira widget over the Jira source; with `transitions`, a right click changes an issue's status. `source`: one for
 * every project, or each project's own (its filters, D-109); `actions`: a row's open and copy items (T-INV-41). */
export const jiraWidget = (
  source: Source<JiraSearch> | ((projectId: string) => Source<JiraSearch> | null),
  transitions?: TransitionServices,
  actions?: IssueActionServices,
): WidgetDefinition => {
  // The status shown per project, for this run of Kodare (none or null: all).
  const choice = createStore<{ shown: Record<string, string | null> }>(() => ({ shown: {} }));
  return defineWidget<JiraSearch>({
    id: "jira",
    title: "Jira",
    source: (projectId) => (typeof source === "function" ? source(projectId) : source),
    count: (d) => (d.kind === "issues" ? d.issues.length : null),
    isEmpty: (d) => d.kind === "issues" && d.issues.length === 0,
    emptyText: "No issues match the filter or the project's own search.",
    // A refused token or filter (thrown by the source, so the issues shown stay): "Open Jira settings" (WA-29).
    failureAction: failureLink,
    Body: (props) => (
      <JiraBody {...props} transitions={transitions} actions={actions} choice={choice} />
    ),
  });
};
