import type { AgentInfo, InitStatus, RenderedPrompt } from "../../ipc/types";
import { agentOf, nextAgent } from "../../state/agents";
import type { UpperState } from "../../terminal/claudeInput";
import type { InitServices } from "./IntegrationSection";

type ShownInit =
  | { kind: "notInitialized" }
  | { kind: "available" }
  | { kind: "running"; since: string }
  | { kind: "interrupted"; since: string }
  | { kind: "waiting"; since: string; note?: string }
  | { kind: "completed"; since: string; note?: string }
  | { kind: "failed"; since: string; note?: string }
  | { kind: "unknown"; reason: string };

/** One that Kodare cannot follow is only seen as a program that runs. */
export const agentRuns = (upper: UpperState, agent: AgentInfo): boolean =>
  upper === "claude" || (upper === "other" && !agent.abilities.state);

/**
 * `running` is `interrupted` when the agent does not run in the upper terminal; a file that cannot be
 * used is `unknown`, never `completed`.
 */
export function shownInit(status: InitStatus, upper: UpperState, agent: AgentInfo): ShownInit {
  const f = status.file;
  if (f.kind === "unknown") return { kind: "unknown", reason: f.reason };
  if (f.kind === "none")
    return status.available ? { kind: "available" } : { kind: "notInitialized" };
  const { state, updatedAt: since, note } = f.file;
  if (state === "running")
    return agentRuns(upper, agent) ? { kind: "running", since } : { kind: "interrupted", since };
  return note === undefined ? { kind: state, since } : { kind: state, since, note };
}

export function initText(s: ShownInit): string {
  switch (s.kind) {
    case "notInitialized":
      return "After step 1";
    case "available":
      return "Not done yet";
    case "running":
      return `Running since ${s.since}`;
    case "interrupted":
      return `Interrupted (started ${s.since})`;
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

/** The one line given to the agent: the preview shows exactly this. */
export const initLine = (rendered: RenderedPrompt): string =>
  `Read ${rendered.path} in the project root folder and follow the instructions in it.`;

export type DeliveryHow = "sent" | "started" | "copied";

export function deliveredText(how: DeliveryHow, projectId: string): string {
  const agent = agentOf(projectId).name;
  switch (how) {
    case "sent":
      return `Sent to ${agent}.`;
    case "started":
      return `${nextAgent(projectId).name} started.`;
    case "copied":
      return `Copied. Paste it into ${agent} and press Enter.`;
  }
}

export type GiveLine = (projectId: string, line: string) => Promise<DeliveryHow>;

/** Without showing the line first. Rejects with why it was not given. */
export const giveLine =
  (init: Pick<InitServices, "upperState" | "send" | "start">): GiveLine =>
  async (projectId, line) => {
    const choice = deliveryChoice(init.upperState(projectId), agentOf(projectId));
    if (choice.kind === "explain") throw new Error(choice.why);
    if (choice.kind === "copy") throw new Error("Kodare cannot send it");
    if (choice.kind === "send") await init.send(projectId, line, []);
    else await init.start(projectId, line, []);
    return choice.kind === "send" ? "sent" : "started";
  };

/** By what runs in the upper terminal. */
type DeliveryChoice =
  | { kind: "send" }
  | { kind: "start" }
  /** It runs, but takes nothing from Kodare. */
  | { kind: "copy" }
  | { kind: "explain"; why: string };

export function deliveryChoice(upper: UpperState, agent: AgentInfo): DeliveryChoice {
  if (!agent.abilities.told && agentRuns(upper, agent)) return { kind: "copy" };
  switch (upper) {
    case "claude":
      return { kind: "send" };
    case "shell":
      return { kind: "start" };
    case "other":
      return {
        kind: "explain",
        why: `Another program runs in the ${agent.name} terminal. End it, then try again.`,
      };
    case "exited":
    case "none":
      return {
        kind: "explain",
        why: `The ${agent.name} terminal is not running. Restart its shell, then try again.`,
      };
  }
}
