// Changing an issue's status (REQ-JIRA-04, AC-M11-09, T-M11-05): the transitions the workflow offers now, as a menu;
// one that needs screen fields Kodare cannot fill is shown unavailable with their names. A status changes only
// through the transitions API; Jira's error is shown when it refuses.
import { useState, type ReactNode } from "react";
import { toIpcError } from "../../ipc/errors";
import type { JiraTransitions } from "../../ipc/types";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { visible } from "../git/visible";

export interface TransitionServices {
  transitions(key: string): Promise<JiraTransitions>;
  /** `to`: the target status's name, the Activity event's label. */
  transition(key: string, id: string, to: string): Promise<JiraTransitions>;
  notify(text: string): void;
  /** The issue changed status (the list and its document refresh). */
  changed(key: string): void;
}

/** `open(key, x, y)` asks for the transitions and shows them at (x, y); `menu` renders the open menu. */
export function useTransitions(services: TransitionServices | undefined): {
  open(key: string, x: number, y: number): void;
  menu: ReactNode;
} {
  const [shown, setShown] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const failed = (key: string, r: JiraTransitions) =>
    services?.notify(
      r.kind === "failed"
        ? `Jira: ${visible(r.message)}`
        : r.kind === "notConfigured"
          ? `Jira is not configured: ${r.missing.join(", ")}`
          : r.kind === "unconfirmed"
            ? `The Jira site ${visible(r.host)} comes from this project's file: confirm it in the Settings tab first`
            : `Jira did not answer as expected for ${key}`,
    );
  const open = (key: string, x: number, y: number) => {
    if (!services) return;
    services.transitions(key).then(
      (r) => {
        if (r.kind !== "transitions") return failed(key, r);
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
                label: `${visible(t.name)} → ${visible(t.to)}`,
                disabled: t.requiredFields.length > 0,
                hint:
                  t.requiredFields.length > 0
                    ? `requires fields: ${t.requiredFields.map(visible).join(", ")}`
                    : undefined,
                onSelect: () =>
                  services.transition(key, t.id, t.to).then(
                    (done) => {
                      if (done.kind !== "done") return failed(key, done);
                      services.notify(`${key} moved to ${visible(t.to)}.`);
                      services.changed(key);
                    },
                    (e: unknown) => services.notify(`Jira: ${visible(toIpcError(e).message)}`),
                  ),
              }));
        setShown({ x, y, items });
      },
      (e: unknown) => services.notify(`Jira: ${visible(toIpcError(e).message)}`),
    );
  };
  return {
    open,
    menu: shown && (
      <ContextMenu
        x={shown.x}
        y={shown.y}
        items={shown.items}
        label="Change status"
        onClose={() => setShown(null)}
      />
    ),
  };
}
