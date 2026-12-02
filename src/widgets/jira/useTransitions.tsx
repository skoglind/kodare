// Changing an issue's status (REQ-JIRA-04, AC-M11-09, T-M11-05): the transitions the workflow offers now, as a menu;
// one that needs screen fields Kodare cannot fill is shown unavailable with their names. A status changes only
// through the transitions API, on the user's choice in the menu, sent once (H5); Jira's error is shown when it
// refuses.
// T-INV-42 (WA-26, WA-30, D-196): no confirmation dialog, but the menu names the issue (key and summary) in its first
// line; it opens at once with "Loading…" and is filled when Jira answers, and an answer for an earlier request is
// ignored. After an unclear failure (no answer, a server error) the backend reads the issue again: the notice says
// moved, not moved or unknown, and the list and the document are read again. A refusal (401, rate limit, Jira's
// message) says in plain words that nothing moved. When the menu closes the focus goes back to what opened it.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toIpcError } from "../../ipc/errors";
import type { JiraTransitions } from "../../ipc/types";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { visible } from "../git/visible";
import type { NoticeLevel } from "../../state/notices";
import { notSetUpText } from "./setup";

export interface TransitionServices {
  transitions(key: string): Promise<JiraTransitions>;
  /** `to`: the target status's name, the Activity event's label (and what the issue is compared with after an
   * unclear failure). */
  transition(key: string, id: string, to: string): Promise<JiraTransitions>;
  notify(text: string, level?: NoticeLevel): void;
  /** The issue changed status (the list and its document refresh). */
  changed(key: string): void;
}

/** The issue a menu is for: its key and, when known, its summary (the menu's first line). */
export interface TransitionIssue {
  key: string;
  summary?: string;
}

/** How long a moved issue's row stays marked (ms). */
export const MOVED_MARK_MS = 4_000;

/** Why a request about `key` failed or was not sent, in the notice's words; null for an answer that is not one. */
export function transitionProblem(key: string, r: JiraTransitions): string | null {
  switch (r.kind) {
    case "failed":
      switch (r.error.kind) {
        case "unauthorized":
          return `Jira did not accept the e-mail and API token (401): check them in Settings › Jira.`;
        case "rateLimited":
          return `Jira asks to wait ${r.error.seconds} s (rate limit); try again after that.`;
        case "forbidden":
          return `your Jira account may not change ${key} (403).`;
        default:
          return `${visible(r.message)}.`;
      }
    case "notConfigured":
      return `Jira is not set up: ${visible(notSetUpText(r))} (Settings › Jira).`;
    case "unconfirmed":
      return `the Jira site ${visible(r.host)} comes from this project's file: confirm it in Settings › Jira first.`;
    default:
      return null;
  }
}

/** The notice after a status change of `key` to `to`, and its level; `moved` when the issue moved for sure. */
export function transitionNotice(
  key: string,
  to: string,
  r: JiraTransitions,
): { text: string; level: NoticeLevel; moved: boolean; reread: boolean } {
  const target = visible(to);
  switch (r.kind) {
    case "done":
      return { text: `${key} moved to ${target}.`, level: "info", moved: true, reread: true };
    case "movedAfterFailure":
      return {
        text: `${key} moved to ${target}. The request failed (${visible(r.message)}), but Jira shows the new status; it was not sent again.`,
        level: "info",
        moved: true,
        reread: true,
      };
    case "notMoved":
      return {
        text: `${key} was not moved: the request failed (${visible(r.message)}) and Jira still shows it as ${visible(r.status)}.`,
        level: "warning",
        moved: false,
        reread: true,
      };
    case "unknown":
      return {
        text: `Result unknown for ${key}: the request failed (${visible(r.message)}) and the issue could not be read again. It is refreshed; check its status before trying again.`,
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
  /** Items before the status changes (a row's copy and open actions, T-INV-41); [] for the status menu alone. */
  extra: MenuItem[];
  items: MenuItem[];
  busy: boolean;
}

const LOADING: MenuItem[] = [{ label: "Loading…", disabled: true, onSelect: () => undefined }];

/** `open(issue, x, y, opener, extra)` shows the menu at (x, y) at once and fills it with the transitions (after the
 * `extra` items, T-INV-41); `menu` renders it; `moved` is the key of the issue that just moved (marked for
 * [`MOVED_MARK_MS`]). Without transition services the menu holds the `extra` items only. */
export function useTransitions(services: TransitionServices | undefined): {
  open(
    issue: TransitionIssue,
    x: number,
    y: number,
    opener?: HTMLElement | null,
    extra?: MenuItem[],
  ): void;
  menu: ReactNode;
  moved: string | null;
} {
  const [shown, setShown] = useState<Shown | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  // The latest request: an answer for an earlier one (or one after the menu closed) is ignored (WA-26).
  const request = useRef(0);
  const openerRef = useRef<HTMLElement | null>(null);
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

  // Closes the menu; the focus goes back to what opened it when the menu took it along (T-UX-01: a click elsewhere
  // keeps its own focus).
  const close = () => {
    request.current++;
    const opener = openerRef.current;
    openerRef.current = null;
    setShown(null);
    if (opener)
      setTimeout(() => {
        const active = document.activeElement;
        if (opener.isConnected && (active === null || active === document.body)) opener.focus();
      }, 0);
  };

  const choose = (key: string, id: string, to: string) => {
    if (!services) return;
    services.transition(key, id, to).then(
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
  ) => {
    if (!services && extra.length === 0) return;
    const mine = ++request.current;
    const { key } = issue;
    openerRef.current = opener ?? null;
    if (!services) {
      setShown({ x, y, issue, extra, items: [], busy: false });
      return;
    }
    setShown({ x, y, issue, extra, items: LOADING, busy: true });
    // With other items above, the status changes say what they are; a failed read leaves those items usable.
    const prefix = extra.length > 0 ? "Change status: " : "";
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
    services.transitions(key).then(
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
                  label: "No status changes are available",
                  disabled: true,
                  onSelect: () => undefined,
                },
              ]
            : r.transitions.map((t) => ({
                label: `${prefix}${visible(t.name)} → ${visible(t.to)}`,
                disabled: t.requiredFields.length > 0,
                hint:
                  t.requiredFields.length > 0
                    ? `requires fields: ${t.requiredFields.map(visible).join(", ")}`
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

  const heading = shown
    ? `${shown.issue.key}${shown.issue.summary ? `: ${visible(shown.issue.summary)}` : ""}`
    : "";
  return {
    open,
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
        onClose={close}
      />
    ),
  };
}
