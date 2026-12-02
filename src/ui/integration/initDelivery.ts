// The initialization's status and delivery (M8, REQ-INIT-05 / -06, AC-M8-13 / -14 / -20; TASK-000073): the shown
// status derived from the status file and the upper terminal, and what a delivery does — send the line to a running
// Claude Code, start Claude Code with it in an idle shell, or explain why nothing is sent. Framework-free.
import type { InitStatus, RenderedPrompt } from "../../ipc/types";
import type { UpperState } from "../../terminal/claudeWorklog";

/** The status as shown (AC-M8-14). */
export type ShownInit =
  | { kind: "notInitialized" }
  | { kind: "available" }
  | { kind: "running"; since: string }
  | { kind: "interrupted"; since: string }
  | { kind: "waiting"; since: string; note?: string }
  | { kind: "completed"; since: string; note?: string }
  | { kind: "failed"; since: string; note?: string }
  | { kind: "unknown"; reason: string };

/**
 * The status shown for `status` while the upper terminal is `upper`: `running` is `interrupted` when no Claude Code
 * runs there; a file that cannot be used is `unknown`, never `completed`.
 */
export function shownInit(status: InitStatus, upper: UpperState): ShownInit {
  const f = status.file;
  if (f.kind === "unknown") return { kind: "unknown", reason: f.reason };
  if (f.kind === "none")
    return status.available ? { kind: "available" } : { kind: "notInitialized" };
  const { state, updatedAt: since, note } = f.file;
  if (state === "running")
    return upper === "claude" ? { kind: "running", since } : { kind: "interrupted", since };
  return note === undefined ? { kind: state, since } : { kind: state, since, note };
}

export function initText(s: ShownInit): string {
  switch (s.kind) {
    case "notInitialized":
      return "Not initialized: the AI workspace is not ready";
    case "available":
      return "Not initialized yet";
    case "running":
      return `Running since ${s.since}`;
    case "interrupted":
      return `Interrupted: started ${s.since}, but Claude Code no longer runs in the upper terminal`;
    case "waiting":
      return `Waiting for your decisions (${s.since})${s.note ? ` — ${s.note}` : ""}`;
    case "completed":
      return `Completed ${s.since}${s.note ? ` — ${s.note}` : ""}`;
    case "failed":
      return `Failed ${s.since}${s.note ? ` — ${s.note}` : ""}`;
    case "unknown":
      return `Unknown: ${s.reason}`;
  }
}

/** The one line given to Claude Code, naming the rendered prompt (AC-M8-13: the preview shows exactly this). */
export const initLine = (rendered: RenderedPrompt): string =>
  `Read ${rendered.path} in the project root folder and follow the instructions in it.`;

/** What a delivery can do now, by what runs in the upper terminal (AC-M8-13). */
export type DeliveryChoice =
  { kind: "send" } | { kind: "start" } | { kind: "explain"; why: string };

export function deliveryChoice(upper: UpperState): DeliveryChoice {
  switch (upper) {
    case "claude":
      return { kind: "send" };
    case "shell":
      return { kind: "start" };
    case "other":
      return {
        kind: "explain",
        why: "Another program runs in the upper terminal; nothing is sent. End it, then try again.",
      };
    case "exited":
    case "none":
      return {
        kind: "explain",
        why: "The upper terminal is not running; start it (Restart shell), then try again.",
      };
  }
}
