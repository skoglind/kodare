// The Jira widget (REQ-JIRA-02, -05, -06, AC-M11-06): the issues assigned to the user that match the filter — key,
// summary and status (coloured by status category), the count, the cap when reached. Refreshed on its interval
// (`jira.refreshMinutes`) while shown, and by its refresh button. Each failure is its own state; data already shown
// stays (stale) after one. A click opens the issue as a document. One choice shows all issues or those of one status,
// each with its count, as the Activity widget does for its sources (D-094).
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { JiraIssue, JiraSearch } from "../../ipc/types";
import { createSource, type Source } from "../../state/sources";
import { visible } from "../git/visible";
import { validIssueKey } from "../../state/documents";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { useTransitions, type TransitionServices } from "./useTransitions";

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

function JiraBody({
  data,
  openView,
  transitions,
  choice,
}: WidgetBodyProps<JiraSearch> & {
  transitions?: TransitionServices;
  choice: StoreApi<{ shown: string | null }>;
}) {
  const change = useTransitions(transitions);
  const chosen = useStore(choice, (s) => s.shown);
  if (data.kind === "notConfigured")
    return (
      <p className="widget__note">
        Not configured: {data.missing.join(", ")}. Set them in the Settings tab.
      </p>
    );
  if (data.kind === "unconfirmed")
    return (
      <p className="widget__note">
        The Jira site {visible(data.host)} comes from this project&apos;s file. Confirm it in the
        Settings tab before Kodare connects to it.
      </p>
    );
  if (data.kind === "failed")
    return <p className="widget__note widget__note--error">{visible(data.message)}</p>;
  const issues = data.issues.filter((i) => validIssueKey(i.key));
  const statuses = statusesOf(issues);
  // A status chosen before a refresh that no issue has any more: all are shown.
  const shown = chosen !== null && statuses.includes(chosen) ? chosen : null;
  return (
    <>
      {statuses.length > 0 && (
        <div className="activity__filter" role="radiogroup" aria-label="Show">
          {[null, ...statuses].map((st) => (
            <button
              key={st ?? ""}
              type="button"
              role="radio"
              className="activity__choice"
              aria-checked={shown === st}
              onClick={() => choice.setState({ shown: st })}
            >
              {st === null ? "All" : visible(st)}
              <span className="activity__count">
                {st === null ? issues.length : issues.filter((i) => i.status === st).length}
              </span>
            </button>
          ))}
        </div>
      )}
      {data.truncated && (
        <p className="widget__note" role="status">
          Showing the first 500 issues.
        </p>
      )}
      <ul className="jira__list" aria-label="Jira issues">
        {issues
          .filter((i) => shown === null || i.status === shown)
          .map((i) => (
            <li
              key={i.key}
              className="jira__row"
              onContextMenu={(e) => {
                if (!transitions) return;
                e.preventDefault();
                change.open(i.key, e.clientX, e.clientY);
              }}
            >
              <button
                type="button"
                className="jira__open"
                title={`Open ${i.key}`}
                disabled={!openView}
                onClick={() => openView?.(`jira:${i.key}`)}
              >
                <span className="jira__key">{i.key}</span> {visible(i.summary)}
              </button>
              <span className={`jira__status jira__status--${categoryClass(i.category)}`}>
                {visible(i.status)}
              </span>
            </li>
          ))}
      </ul>
      {change.menu}
    </>
  );
}

/** The Jira widget over the shared Jira source; with `transitions`, a right click changes an issue's status. */
const NO_SOURCE: Source<JiraSearch> = createSource<JiraSearch>({
  fetch: () => new Promise<JiraSearch>(() => undefined),
  interval: null,
});

/** `source`: one for every project, or each project's own (its filters, D-109). */
export const jiraWidget = (
  source: Source<JiraSearch> | ((projectId: string) => Source<JiraSearch> | null),
  transitions?: TransitionServices,
): WidgetDefinition => {
  // The status shown, for this run of Kodare (null: all).
  const choice = createStore<{ shown: string | null }>(() => ({ shown: null }));
  return defineWidget<JiraSearch>({
    id: "jira",
    title: "Jira",
    source: (projectId) =>
      typeof source === "function" ? (source(projectId) ?? NO_SOURCE) : source,
    count: (d) => (d.kind === "issues" ? d.issues.length : null),
    isEmpty: (d) => d.kind === "issues" && d.issues.length === 0,
    emptyText: "No issues assigned to you match the filter.",
    Body: (props) => <JiraBody {...props} transitions={transitions} choice={choice} />,
  });
};
