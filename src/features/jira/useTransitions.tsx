// A status changes only on the user's choice in the menu, sent once. After an unclear failure the
// backend reads the issue again: moved, not moved or unknown.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toIpcError } from "../../ipc/errors";
import type { JiraTransitions } from "../../ipc/types";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { visible } from "../../text/visible";
import type { NoticeLevel } from "../../state/notices";
import { notSetUpText } from "./setup";
import { LOADING_TEXT } from "../../text/loading";

export interface TransitionServices {
  transitions(projectId: string, key: string): Promise<JiraTransitions>;
  /** `to`: the target status's name, compared with the issue after an unclear failure. */
  transition(projectId: string, key: string, id: string, to: string): Promise<JiraTransitions>;
  notify(text: string, level?: NoticeLevel): void;
  /** The list and the issue's document refresh. */
  changed(key: string): void;
}

/** The summary when known: the menu's first line. */
interface TransitionIssue {
  key: string;
  summary?: string;
}

/** ms */
const MOVED_MARK_MS = 4_000;

/** Null for an answer that is not a failure. */
function transitionProblem(key: string, r: JiraTransitions): string | null {
  switch (r.kind) {
    case "failed":
      switch (r.error.kind) {
        case "unauthorized":
          return `Jira did not accept the e-mail and API token (401): check them in Settings › Project › Widgets › Jira.`;
        case "rateLimited":
          return `Jira asks to wait ${r.error.seconds} s (rate limit); try again after that.`;
        case "forbidden":
          return `your Jira account may not change ${key} (403).`;
        default:
          return `${visible(r.message)}.`;
      }
    case "notConfigured":
      return `Jira is not set up: ${visible(notSetUpText(r))} (Settings › Project › Widgets › Jira).`;
    case "unconfirmed":
      return `the Jira site ${visible(r.host)} comes from this project's file: confirm it in Settings › Project › Widgets › Jira first.`;
    default:
      return null;
  }
}

/** `moved`: the issue moved for sure. */
function transitionNotice(
  key: string,
  to: string,
  r: JiraTransitions,
): { text: string; level: NoticeLevel; moved: boolean; reread: boolean } {
  const target = visible(to);
  switch (r.kind) {
    case "done":
    // The request failed, but Jira shows the new status.
    case "movedAfterFailure":
      return { text: `${key} moved to ${target}.`, level: "info", moved: true, reread: true };
    case "notMoved":
      return {
        text: `${key} was not moved, it is still ${visible(r.status)}: ${visible(r.message)}.`,
        level: "warning",
        moved: false,
        reread: true,
      };
    case "unknown":
      return {
        text: `Result unknown for ${key}: ${visible(r.message)}. Check its status before trying again.`,
        level: "warning",
        moved: false,
        reread: true,
      };
    default:
      return {
        text: `${key} was not moved: ${transitionProblem(key, r) ?? "Jira did not answer as expected."}`,
        level: "error",
        moved: false,
        reread: false,
      };
  }
}

interface Shown {
  x: number;
  y: number;
  issue: TransitionIssue;
  /** Items before the status changes; [] for the status menu alone. */
  extra: MenuItem[];
  items: MenuItem[];
  busy: boolean;
  back: HTMLElement | null;
  /** Opened by a press on a button of its own. */
  toggle: HTMLElement | null;
}

const LOADING: MenuItem[] = [{ label: LOADING_TEXT, disabled: true, onSelect: () => undefined }];

/**
 * `open` shows the menu at once and fills it when Jira answers; `moved` is the key of the issue
 * that just moved. Without transition services the menu holds the `extra` items only.
 */
export function useTransitions(
  projectId: string,
  services: TransitionServices | undefined,
): {
  open(
    issue: TransitionIssue,
    x: number,
    y: number,
    opener?: HTMLElement | null,
    extra?: MenuItem[],
  ): void;
  /** From a button of its own: a second press closes the menu. */
  toggle(issue: TransitionIssue, button: HTMLElement): void;
  /** The issue whose button has the menu open. */
  openFor: string | null;
  menu: ReactNode;
  moved: string | null;
} {
  const [shown, setShown] = useState<Shown | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  // An answer for an earlier request (or one after the menu closed) is ignored.
  const request = useRef(0);
  const markTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (markTimer.current !== null) clearTimeout(markTimer.current);
    },
    [],
  );
  const mark = useCallback((key: string) => {
    if (markTimer.current !== null) clearTimeout(markTimer.current);
    setMoved(key);
    markTimer.current = setTimeout(() => {
      markTimer.current = null;
      setMoved(null);
    }, MOVED_MARK_MS);
  }, []);

  const close = () => {
    request.current++;
    setShown(null);
  };

  const choose = (key: string, id: string, to: string) => {
    if (!services) return;
    services.transition(projectId, key, id, to).then(
      (r) => {
        const n = transitionNotice(key, to, r);
        services.notify(n.text, n.level);
        if (n.moved) mark(key);
        if (n.reread) services.changed(key);
      },
      // The command failed before any request (settings, project): nothing was sent.
      (e: unknown) =>
        services.notify(`${key} was not moved: ${visible(toIpcError(e).message)}`, "error"),
    );
  };

  const open = (
    issue: TransitionIssue,
    x: number,
    y: number,
    opener?: HTMLElement | null,
    extra: MenuItem[] = [],
    button: HTMLElement | null = null,
  ) => {
    if (!services && extra.length === 0) return;
    const mine = ++request.current;
    const { key } = issue;
    const from = { x, y, issue, extra, back: opener ?? null, toggle: button };
    if (!services) {
      setShown({ ...from, items: [], busy: false });
      return;
    }
    setShown({ ...from, items: LOADING, busy: true });
    // A failed read leaves the other items usable.
    const unavailable = (why: string) => {
      services.notify(`Could not read the status changes of ${key}: ${why}`, "error");
      if (extra.length === 0) close();
      else
        setShown(
          (s) =>
            s && {
              ...s,
              busy: false,
              items: [
                { label: "Status changes unavailable", disabled: true, onSelect: () => undefined },
              ],
            },
        );
    };
    services.transitions(projectId, key).then(
      (r) => {
        if (request.current !== mine) return;
        if (r.kind !== "transitions") {
          unavailable(transitionProblem(key, r) ?? "Jira did not answer as expected.");
          return;
        }
        const items: MenuItem[] =
          r.transitions.length === 0
            ? [
                {
                  label: "No status changes",
                  disabled: true,
                  onSelect: () => undefined,
                },
              ]
            : r.transitions.map((t) => ({
                label:
                  t.name === t.to
                    ? `Set to ${visible(t.to)}`
                    : `${visible(t.name)} → ${visible(t.to)}`,
                disabled: t.requiredFields.length > 0,
                hint:
                  t.requiredFields.length > 0
                    ? `needs ${t.requiredFields.map(visible).join(", ")}`
                    : undefined,
                onSelect: () => choose(key, t.id, t.to),
              }));
        setShown((s) => s && { ...s, items, busy: false });
      },
      (e: unknown) => {
        if (request.current !== mine) return;
        unavailable(visible(toIpcError(e).message));
      },
    );
  };

  const toggle = (issue: TransitionIssue, button: HTMLElement) => {
    if (shown?.toggle === button) return close();
    const r = button.getBoundingClientRect();
    open(issue, r.left, r.bottom, button, [], button);
  };

  const heading = shown
    ? `${shown.issue.key}${shown.issue.summary ? ` · ${visible(shown.issue.summary)}` : ""}`
    : "";
  return {
    open,
    toggle,
    openFor: shown?.toggle ? shown.issue.key : null,
    moved,
    menu: shown && (
      <ContextMenu
        x={shown.x}
        y={shown.y}
        items={[...shown.extra, ...shown.items]}
        heading={heading}
        label={
          shown.extra.length > 0
            ? `Actions for ${shown.issue.key}`
            : `Change status of ${shown.issue.key}`
        }
        busy={shown.busy}
        back={shown.back}
        toggle={shown.toggle}
        onClose={close}
      />
    ),
  };
}
