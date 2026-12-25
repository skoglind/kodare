import { describe, expect, it } from "vitest";
import type { UsageQuotaRules } from "../../ipc/types";
import {
  addRow,
  choose,
  hasRuns,
  removeRow,
  runsAt,
  setFrom,
  setMaxAgents,
  setRuns,
  USAGE_ACTIONS,
  USAGE_MAX_ROWS,
  type Edit,
} from "./usageRules";

const FIVE: UsageQuotaRules = {
  rows: [
    { from: 0, maxAgents: 10 },
    { from: 70, maxAgents: 2 },
    { from: 85, maxAgents: 0 },
    { from: 97, maxAgents: 0 },
  ],
  noNewAgents: 85,
  agentsFinish: 85,
  noNewTask: 85,
  mainStops: 97,
  afterReset: "resume",
};

const ok = (e: Edit) => {
  if ("problem" in e) throw new Error(e.problem);
  return e;
};
const problem = (e: Edit) => ("problem" in e ? e.problem : null);

/** As the backend's `QuotaRules::problem`. */
const valid = (q: UsageQuotaRules) =>
  q.rows.length >= 1 &&
  q.rows.length <= USAGE_MAX_ROWS &&
  q.rows[0]!.from === 0 &&
  q.rows.every((r, i) => {
    const next = q.rows[i + 1];
    return r.from <= 100 && (!next || (next.from > r.from && next.maxAgents <= r.maxAgents));
  }) &&
  USAGE_ACTIONS.every((a) => q.rows.some((r) => r.from === q[a.id])) &&
  q.noNewAgents <= q.agentsFinish &&
  q.noNewTask <= q.mainStops;

describe("editing the usage rules", () => {
  it("moves a row between its neighbours with what begins there", () => {
    const { rules } = ok(setFrom(FIVE, 2, 90));
    expect(rules).toMatchObject({
      noNewAgents: 90,
      agentsFinish: 90,
      noNewTask: 90,
      mainStops: 97,
    });
    expect(problem(setFrom(FIVE, 2, 70))).toBe("must be from 71 to 96");
    expect(problem(setFrom(FIVE, 3, 101))).toBe("must be from 86 to 100");
    expect(problem(setFrom(FIVE, 0, 5))).toContain("always from 0 %");
  });

  it("removing a row makes nothing milder, and says what moved", () => {
    const e = ok(removeRow(FIVE, 2));
    expect(e.rules).toMatchObject({ noNewAgents: 70, agentsFinish: 70, noNewTask: 70 });
    expect(e.note).toBe("“No new agents”, “Agents finish” and “No new task” now begin at 70 %.");
    expect(ok(removeRow(FIVE, 1)).note).toBeUndefined();
    expect(problem(removeRow(FIVE, 0))).toContain("cannot be removed");
  });

  it("exactly one choice per action; the pair keeps its order", () => {
    expect(ok(choose(FIVE, "noNewAgents", 70))).toEqual({ rules: { ...FIVE, noNewAgents: 70 } });
    const earlier = ok(choose(FIVE, "agentsFinish", 70));
    expect(earlier.rules).toMatchObject({ noNewAgents: 70, agentsFinish: 70 });
    expect(earlier.note).toBe("“No new agents” moved to 70 % too.");
    const later = ok(choose(FIVE, "noNewAgents", 97));
    expect(later.rules).toMatchObject({ noNewAgents: 97, agentsFinish: 97 });
    expect(ok(choose(FIVE, "mainStops", 0)).rules.noNewTask).toBe(0);
  });

  it("no series of edits gives rules the backend would refuse", () => {
    // A fixed pseudo-random walk: the same one on every run.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
    let q = FIVE;
    for (let i = 0; i < 4000; i++) {
      const row = next(q.rows.length);
      const edits = [
        () => setMaxAgents(q, row, next(52)),
        () => setFrom(q, row, next(103)),
        () => addRow(q),
        () => removeRow(q, row),
        () => choose(q, USAGE_ACTIONS[next(4)]!.id, q.rows[row]!.from),
      ];
      const e = edits[next(edits.length)]!();
      if ("problem" in e) continue;
      q = e.rules;
      expect(valid(q), JSON.stringify(q)).toBe(true);
    }
  });

  it("a model holds from its row until another names one, and an emptied row is as before", () => {
    const set = (q: UsageQuotaRules, i: number, value: string) => {
      const edit = setRuns(q, i, "agents", "model", value);
      if ("problem" in edit) throw new Error(edit.problem);
      return edit.rules;
    };
    const q = set(FIVE, 1, "sonnet");
    expect(q.rows[1]).toEqual({ ...FIVE.rows[1], agents: { model: "sonnet" } });
    expect(hasRuns(q)).toBe(true);
    expect(runsAt(q, 0, "agents", "model")).toBeNull();
    expect(runsAt(q, 1, "agents", "model")).toEqual({ value: "sonnet", own: true });
    expect(runsAt(q, 2, "agents", "model")).toEqual({ value: "sonnet", own: false });
    expect(runsAt(q, 2, "main", "model")).toBeNull();
    expect(set(q, 1, "")).toEqual(FIVE);
    expect(hasRuns(FIVE)).toBe(false);
  });
});
