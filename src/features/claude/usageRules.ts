// Editing a quota's usage rules (the rules: kodare-core `usage_rules.rs`). Each edit gives the new rules, with a note
// when something else moved along, or why not. An edit never leaves rules the backend would refuse, and a higher
// percent is never milder than a lower one.
import type { UsageQuotaRules, UsageRow, UsageRuns, UsageSwitchKind } from "../../ipc/types";

export const USAGE_MAX_ROWS = 12;
export const USAGE_MAX_AGENTS = 50;

type UsageAction = "noNewAgents" | "agentsFinish" | "noNewTask" | "mainStops";

/** In the table's order. */
export const USAGE_ACTIONS: readonly { id: UsageAction; head: string; name: string }[] = [
  { id: "noNewAgents", head: "No new agents", name: "No new agents are started" },
  { id: "agentsFinish", head: "Agents finish", name: "Running agents are asked to finish safely" },
  { id: "noNewTask", head: "No new task", name: "No new task is started" },
  { id: "mainStops", head: "Main stops", name: "The main session saves and stops" },
];

const IN_WORDS: Record<UsageAction, string> = {
  noNewAgents: "no new agents",
  agentsFinish: "running agents finish",
  noNewTask: "no new task",
  mainStops: "the main session saves and stops",
};

/** "from 85 %: no new agents, no new task; from 97 %: the main session saves and stops" */
export function inWords(q: UsageQuotaRules): string {
  const at = [...new Set(USAGE_ACTIONS.map((a) => q[a.id]))].sort((a, b) => a - b);
  return at
    .map((from) => {
      const what = USAGE_ACTIONS.filter((a) => q[a.id] === from).map((a) => IN_WORDS[a.id]);
      return `from ${from} %: ${what.join(", ")}`;
    })
    .join("; ");
}

export type Edit = { rules: UsageQuotaRules; note?: string } | { problem: string };

/** The row in force at `percent`. */
export function rowAt(q: UsageQuotaRules, percent: number): number {
  return q.rows.reduce((at, r) => (r.from <= percent ? r.from : at), 0);
}

const whole = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;

export function setMaxAgents(q: UsageQuotaRules, index: number, max: number): Edit {
  if (!whole(max, USAGE_MAX_AGENTS))
    return { problem: `must be a whole number from 0 to ${USAGE_MAX_AGENTS}` };
  const before = q.rows[index - 1];
  const after = q.rows[index + 1];
  if (before && max > before.maxAgents)
    return { problem: `at most ${before.maxAgents}, as from ${before.from} %` };
  if (after && max < after.maxAgents)
    return { problem: `at least ${after.maxAgents}, as from ${after.from} %` };
  return {
    rules: { ...q, rows: q.rows.map((r, i) => (i === index ? { ...r, maxAgents: max } : r)) },
  };
}

/** What begins at the row goes along. */
export function setFrom(q: UsageQuotaRules, index: number, from: number): Edit {
  const row = q.rows[index]!;
  if (index === 0) return { problem: "the first row is always from 0 %" };
  const low = q.rows[index - 1]!.from + 1;
  const high = (q.rows[index + 1]?.from ?? 101) - 1;
  if (!whole(from, 100) || from < low || from > high)
    return { problem: low === high ? `must be ${low}` : `must be from ${low} to ${high}` };
  const move = (at: number) => (at === row.from ? from : at);
  return {
    rules: {
      ...q,
      rows: q.rows.map((r, i) => (i === index ? { ...r, from } : r)),
      noNewAgents: move(q.noNewAgents),
      agentsFinish: move(q.agentsFinish),
      noNewTask: move(q.noNewTask),
      mainStops: move(q.mainStops),
    },
  };
}

/** In the middle of the widest gap (the last one when equal), as strict as the row before it. */
export function addRow(q: UsageQuotaRules): Edit {
  if (q.rows.length >= USAGE_MAX_ROWS) return { problem: `at most ${USAGE_MAX_ROWS} rows` };
  let index = -1;
  let widest = 1;
  q.rows.forEach((r, i) => {
    const gap = (q.rows[i + 1]?.from ?? 101) - r.from;
    if (gap > 1 && gap >= widest) {
      widest = gap;
      index = i;
    }
  });
  const before = q.rows[index];
  if (!before) return { problem: "there is no percent left between the rows" };
  const row = { from: before.from + Math.floor(widest / 2), maxAgents: before.maxAgents };
  return {
    rules: { ...q, rows: [...q.rows.slice(0, index + 1), row, ...q.rows.slice(index + 1)] },
  };
}

/** In the table's order. */
export const USAGE_WHO: readonly { id: "main" | "agents"; name: string }[] = [
  { id: "main", name: "Main session" },
  { id: "agents", name: "Agents" },
];
type UsageWho = (typeof USAGE_WHO)[number]["id"];
export const USAGE_RUNS: readonly UsageSwitchKind[] = ["model", "effort"];

/** What `who` runs with from the row on, and whether that row names it itself; null: the user's own. */
export function runsAt(
  q: UsageQuotaRules,
  index: number,
  who: UsageWho,
  kind: UsageSwitchKind,
): { value: string; own: boolean } | null {
  for (let i = index; i >= 0; i--) {
    const value = q.rows[i]?.[who]?.[kind];
    if (value) return { value, own: i === index };
  }
  return null;
}

export const hasRuns = (q: UsageQuotaRules): boolean => q.rows.some((r) => r.main || r.agents);

/** "": the row names none. */
export function setRuns(
  q: UsageQuotaRules,
  index: number,
  who: UsageWho,
  kind: UsageSwitchKind,
  value: string,
): Edit {
  const changed = (row: UsageRow): UsageRow => {
    const { [who]: old, ...rest } = row;
    const { [kind]: _, ...other }: UsageRuns = old ?? {};
    const runs: UsageRuns = value ? { ...other, [kind]: value } : other;
    return Object.keys(runs).length > 0 ? { ...rest, [who]: runs } : rest;
  };
  return { rules: { ...q, rows: q.rows.map((r, i) => (i === index ? changed(r) : r)) } };
}

const list = (names: string[]) => {
  const quoted = names.map((n) => `“${n}”`);
  const last = quoted.pop()!;
  return quoted.length === 0 ? last : `${quoted.join(", ")} and ${last}`;
};

/** What began at it begins at the row before, so nothing becomes milder. */
export function removeRow(q: UsageQuotaRules, index: number): Edit {
  if (index === 0) return { problem: "the first row cannot be removed" };
  const { from } = q.rows[index]!;
  const to = q.rows[index - 1]!.from;
  const moved = USAGE_ACTIONS.filter((a) => q[a.id] === from);
  const rules = { ...q, rows: q.rows.filter((_, i) => i !== index) };
  for (const a of moved) rules[a.id] = to;
  return moved.length === 0
    ? { rules }
    : {
        rules,
        note: `${list(moved.map((a) => a.head))} now ${moved.length === 1 ? "begins" : "begin"} at ${to} %.`,
      };
}

/** The first must not begin after the second. */
const PAIRS: readonly [UsageAction, UsageAction][] = [
  ["noNewAgents", "agentsFinish"],
  ["noNewTask", "mainStops"],
];

/** The other one of its pair moves along when the order needs it. */
export function choose(q: UsageQuotaRules, action: UsageAction, from: number): Edit {
  const rules = { ...q, [action]: from };
  for (const [first, second] of PAIRS) {
    if (rules[first] <= rules[second]) continue;
    const other = action === first ? second : first;
    rules[other] = from;
    const head = USAGE_ACTIONS.find((a) => a.id === other)!.head;
    return { rules, note: `“${head}” moved to ${from} % too.` };
  }
  return { rules };
}
