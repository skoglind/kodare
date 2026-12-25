import type { ComputerUse, ComputerView, TerminalUse } from "../ipc/types";
import { agentOf, commonName } from "./agents";
import type { NoticeLevel } from "./notices";
import type { Source } from "./sources";
import { fileSize } from "../text/fileSize";

export type ComputerSource = Source<{ computer: ComputerView | null }>;

export function sum(uses: readonly ComputerUse[]): ComputerUse {
  const known = uses.flatMap((u) => (u.cpu === null ? [] : [u.cpu]));
  return {
    memory: uses.reduce((total, u) => total + u.memory, 0),
    cpu: known.length > 0 ? known.reduce((total, cpu) => total + cpu, 0) : null,
  };
}

/** Kodare and everything it has started. */
export const kodareUse = (c: ComputerView): ComputerUse => sum([c.kodare, ...c.terminals]);

export const otherMemory = (c: ComputerView): number =>
  Math.max(0, c.total - c.available - kodareUse(c).memory);

interface UseRow extends ComputerUse {
  /** Null: Kodare itself. */
  project: string | null;
  name: string;
  terminals: TerminalUse[];
}

type Named = readonly { id: string; name: string }[];

/** The largest first, by what is short. */
export function rowsOf(c: ComputerView, projects: Named): UseRow[] {
  const size = (u: ComputerUse) => (c.resource === "processor" ? (u.cpu ?? 0) : u.memory);
  const largest = (a: ComputerUse, b: ComputerUse) => size(b) - size(a);
  const rows = projects.flatMap(({ id, name }): UseRow[] => {
    const terminals = c.terminals.filter((t) => t.project === id).sort(largest);
    return terminals.length > 0 ? [{ project: id, name, terminals, ...sum(terminals) }] : [];
  });
  return [
    ...rows,
    { project: null, name: "Kodare itself", terminals: [], ...sum([c.kodare]) },
  ].sort(largest);
}

/** Kodare ends nothing by itself. */
function whatHappensNext(c: ComputerView): string {
  const agents = [...new Set(c.terminals.flatMap((t) => (t.role === "claude" ? [t.project] : [])))];
  const limits =
    c.holds && (agents.length === 0 || agents.some((id) => agentOf(id).abilities.limitsAgents));
  if (c.resource === "processor")
    return limits
      ? "No new agents start until it keeps up; nothing is ended."
      : "Everything goes slower, but nothing is ended.";
  const mayEnd = commonName(agents, "an agent");
  if (c.level !== "critical")
    return limits
      ? "No new agents start in any project until there is more."
      : `If it runs out, the system may end ${mayEnd} or Kodare.`;
  const told = agents.filter((id) => agentOf(id).abilities.told);
  const asked =
    told.length > 0 || agents.length === 0
      ? `${commonName(told, "Each agent")} is asked to save and wait${told.length > 1 ? ", the project you look at last" : ""}. `
      : "";
  return `${c.holds ? asked : ""}The system may end ${mayEnd} or Kodare any moment: end something you can do without.`;
}

const HELD = {
  agents: "more held back",
  command: "a command waits for memory",
  session: "asked to wait",
};

/** What an agent has started, and what the shortage keeps from it; "" when there is nothing to say. */
export function agentsText({ agents, held }: TerminalUse): string {
  const run = agents === 0 ? [] : [`${agents} ${agents === 1 ? "agent" : "agents"}`];
  if (held === "agents" && agents === 0) return "new agents held back";
  if (held !== null) run.push(HELD[held]);
  return run.join(", ");
}

export function shortageText(c: ComputerView, projects: Named): string {
  const first = rowsOf(c, projects)[0]!;
  if (c.resource === "processor") {
    const most = first.cpu === null ? "" : ` ${first.name} uses the most, ${percent(first.cpu)}.`;
    return `The processor has more to do than it can manage.${most} ${whatHappensNext(c)}`;
  }
  const left = fileSize(c.available);
  const short =
    c.level === "critical"
      ? `The memory is almost full: ${left} left.`
      : `The memory is running short: ${left} left.`;
  const other = otherMemory(c);
  const most =
    other > first.memory
      ? `Programs outside Kodare use the most, ${fileSize(other)}.`
      : `${first.name} uses the most, ${fileSize(first.memory)}.`;
  return `${short} ${most} ${whatHappensNext(c)}`;
}

export const percent = (cpu: number): string => `${Math.round(cpu)}%`;

const OVER: Record<ComputerView["resource"], string> = {
  memory: "There is enough memory again.",
  processor: "The processor keeps up again.",
};

/** Tells each change of the level once; returns the function that ends it. */
export function tellShortage(
  source: ComputerSource,
  projects: () => Named,
  notify: (text: string, level: NoticeLevel, key: string) => void,
): () => void {
  let was: Pick<ComputerView, "level" | "resource"> = { level: "fine", resource: "memory" };
  return source.store.subscribe(({ data }) => {
    const now = data?.computer;
    if (!now) return;
    // The same level of the other resource is news too.
    const same = now.level === "fine" || now.resource === was.resource;
    if (now.level === was.level && same) return;
    const over = OVER[was.resource];
    was = now;
    if (now.level === "fine") notify(over, "info", "computer");
    else
      notify(
        shortageText(now, projects()),
        now.level === "critical" ? "error" : "warning",
        "computer",
      );
  });
}
