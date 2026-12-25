// Data already shown stays (stale) after a failure.
import { SegmentedChoice } from "../../ui/common/SegmentedChoice";
import { useRovingRows } from "../../ui/common/useRovingRows";

import { ageText, useNow } from "../../ui/common/age";
import { issueMenuItems, type IssueActionServices } from "./issueActions";
import { isText } from "../../state/keptView";
import { useKept } from "../../ui/useKept";
import type { JiraIssue, JiraList } from "../../ipc/types";
import type { Source } from "../../state/sources";
import { visible } from "../../text/visible";
import { previewRow } from "../../ui/selection";
import { validIssueKey } from "../../state/documents";
import {
  defineWidget,
  WIDGET_INFO,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../../widgets/registry";
import { useTransitions, type TransitionServices } from "./useTransitions";
import { SettingsButton } from "../../widgets/SettingsButton";
import { StateNote } from "../../widgets/StateNote";
import { failureLink, JIRA_SETTINGS, missingText, notSetUpText } from "./setup";

/** Jira's three keys, else "unknown": a server value never adds classes. */
export const categoryClass = (c: string): string =>
  c === "new" || c === "indeterminate" || c === "done" ? c : "unknown";

const CATEGORY_ORDER = ["new", "indeterminate", "done", "unknown"];

/** To Do-like first, then in progress, then done; else in the order they appear. */
function statusesOf(issues: readonly JiraIssue[]): string[] {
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

/** Null when not known. */
function updatedAge(issue: JiraIssue, now: number): string | null {
  const t = Date.parse(issue.updated ?? "");
  return Number.isNaN(t) ? null : ageText(Math.max(0, now - t));
}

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
  return <SegmentedChoice options={options} shown={shown} choose={choose} />;
}

function JiraBody({
  projectId,
  data,
  openView,
  transitions,
  actions,
}: WidgetBodyProps<JiraList> & {
  transitions?: TransitionServices;
  actions?: IssueActionServices;
}) {
  const change = useTransitions(projectId, transitions);
  const now = useNow(data.kind === "issues");
  const [chosen, choose] = useKept<string | null>(projectId, "jira.status", isText, null);
  const settings = (label = JIRA_SETTINGS.label) => (
    <SettingsButton projectId={projectId} openView={openView} link={{ ...JIRA_SETTINGS, label }} />
  );
  if (data.kind === "notConfigured") {
    const why = visible(notSetUpText(data));
    return (
      <>
        {data.refused.length > 0 ? (
          <StateNote
            text="Invalid setting"
            info={`${why.charAt(0).toUpperCase()}${why.slice(1)}.`}
          />
        ) : (
          // Without a site nothing is set up: the button says it.
          !data.missing.includes("jira.url") && (
            <StateNote text={`Missing: ${visible(missingText(data.missing))}`} />
          )
        )}
        {settings("Set up…")}
      </>
    );
  }
  if (data.kind === "unconfirmed")
    return (
      <>
        <StateNote
          text={`Connect to ${visible(data.host)}?`}
          info="The site comes from this project's file. Kodare does not connect before you confirm it."
        />
        {settings("Review…")}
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
          choose={choose}
        />
      )}
      {data.truncated && (
        <p className="widget__note" role="status">
          First 500 issues
        </p>
      )}
      <IssueRows
        issues={issues.filter((i) => shown === null || i.status === shown)}
        moved={change.moved}
        open={change.open}
        toggle={change.toggle}
        openFor={change.openFor}
        now={now}
        openView={openView}
        transitions={transitions}
        actions={actions}
      />
      {change.menu}
    </>
  );
}

function IssueRows({
  issues,
  moved,
  open,
  toggle,
  openFor,
  now,
  openView,
  transitions,
  actions,
}: {
  issues: JiraIssue[];
  moved: ReturnType<typeof useTransitions>["moved"];
  open: ReturnType<typeof useTransitions>["open"];
  toggle: ReturnType<typeof useTransitions>["toggle"];
  openFor: string | null;
  now: number;
  openView: WidgetBodyProps<JiraList>["openView"];
  transitions?: TransitionServices;
  actions?: IssueActionServices;
}) {
  const roving = useRovingRows(issues.length);
  return (
    <ul className="jira__list" aria-label="Jira issues">
      {issues.map((i, n) => {
        const age = updatedAge(i, now);
        return (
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
              title={`${i.key} · ${visible(i.summary)}`}
              // Reachable with the arrow keys even when it opens nothing (no document host): not
              // `disabled`.
              aria-disabled={openView ? undefined : true}
              {...roving.row(n)}
              {...previewRow((keep) => openView?.(`jira:${i.key}`, { keep }))}
            >
              <span className="jira__summary">{visible(i.summary)}</span>{" "}
              <span className="jira__line">
                <span className="jira__key">{i.key}</span>
                <span className="jira__facts">
                  {[i.issueType, i.priority].filter(Boolean).map((f) => ` · ${visible(f)}`)}
                </span>
                {age && <span> · {age}</span>}
              </span>
            </button>
            {transitions ? (
              <button
                type="button"
                className={`jira__status jira__status--${categoryClass(i.category)} jira__status--button`}
                aria-haspopup="menu"
                aria-expanded={openFor === i.key}
                {...roving.side(n)}
                aria-label={`Change status of ${i.key} (now ${visible(i.status)})`}
                onClick={(e) => toggle(i, e.currentTarget)}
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
        );
      })}
    </ul>
  );
}

/**
 * `source`: each project's own; `transitions`: a right click changes an issue's status; `actions`:
 * a row's open and copy items.
 */
export const jiraWidget = (
  source: (projectId: string) => Source<JiraList> | null,
  transitions?: TransitionServices,
  actions?: IssueActionServices,
): WidgetDefinition => {
  return defineWidget<JiraList>({
    id: "jira",
    title: WIDGET_INFO.jira.title,
    source,
    isEmpty: (d) => d.kind === "issues" && d.issues.length === 0,
    emptyText: "No issues",
    // Thrown by the source, so the issues shown stay.
    failureAction: failureLink,
    Body: (props) => <JiraBody {...props} transitions={transitions} actions={actions} />,
  });
};
