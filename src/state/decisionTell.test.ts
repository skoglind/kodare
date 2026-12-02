// T-DEC-07 — telling Claude Code that a decision was answered (DEC-000014 `tell_claude` = auto, D-293, D-294): one
// line per new answer Kodare wrote after the project's baseline, typed once Claude Code is idle (retried until then),
// several in one line, nothing for external answers, used or closed decisions, or with the setting off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionEntry, DecisionsUpdate } from "../ipc/types";
import type { TellResult } from "../terminal/claudeWorklog";
import { detailOf, entryOf, summaryOf } from "../test/decisionFixtures";
import { createDecisionsStore } from "./decisions";
import { createDecisionTell, RETRY_MS, TELL_MAX, tellLine } from "./decisionTell";

const pending = (id: string): DecisionEntry =>
  entryOf(detailOf({ id }), {
    status: "pending",
    activeVersion: null,
    answeredBy: null,
    provenance: null,
    used: false,
  });

const answered = (id: string, extra: Partial<DecisionEntry> = {}): DecisionEntry =>
  entryOf(detailOf({ id }), {
    status: "answered",
    activeVersion: 1,
    answeredBy: "user",
    provenance: "kodare",
    used: false,
    ...extra,
  });

async function setup(initial: DecisionEntry[], { enabled = true } = {}) {
  let deliver: ((u: DecisionsUpdate) => void) | null = null;
  let revision = 1;
  const decisions = createDecisionsStore({
    listen: async (cb) => {
      deliver = cb;
    },
    list: async () => summaryOf(initial),
    show: async () => {
      throw new Error("not used");
    },
  });
  await decisions.getState().start();
  decisions.getState().track("p1");
  await vi.advanceTimersByTimeAsync(0);
  const on = { enabled };
  /** What the fake Claude Code answers to the next tells. */
  let answer: TellResult = { typed: true };
  const tell = vi.fn(async (_projectId: string, _line: string) => answer);
  const told = createDecisionTell(decisions, { enabled: () => on.enabled, tell });
  const push = (entries: DecisionEntry[], projectId = "p1") =>
    deliver!({ id: projectId, summary: summaryOf(entries, null, ++revision) });
  const lines = () => tell.mock.calls.map((c) => c[1]);
  return {
    decisions,
    told,
    tell,
    push,
    lines,
    on,
    setAnswer: (r: TellResult) => {
      answer = r;
    },
  };
}

const BUSY: TellResult = { typed: false, reason: "busy", textTyped: false };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the line (D-294)", () => {
  it("names one answer, a correction, an accepted proposal, and several in ID order", () => {
    expect(tellLine([{ id: "DEC-000012", version: 1, auto: false }])).toBe(
      "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`.",
    );
    expect(tellLine([{ id: "DEC-000012", version: 2, auto: false }])).toBe(
      "Kodare: DEC-000012 answer corrected (version 2) — read it with `kodare-decision show DEC-000012`.",
    );
    expect(tellLine([{ id: "DEC-000012", version: 1, auto: true }])).toBe(
      "Kodare: DEC-000012 answered (your proposal, accepted) — read it with `kodare-decision show DEC-000012`.",
    );
    expect(
      tellLine([
        { id: "DEC-000013", version: 3, auto: false },
        { id: "DEC-000012", version: 1, auto: false },
      ]),
    ).toBe(
      "Kodare: DEC-000012 answered, DEC-000013 answer corrected (version 3) — read them with " +
        "`kodare-decision show <id>`.",
    );
    const many = Array.from({ length: TELL_MAX + 3 }, (_, i) => ({
      id: `DEC-${String(i + 1).padStart(6, "0")}`,
      version: 1,
      auto: false,
    }));
    const line = tellLine(many);
    expect(line).toContain("3 more (kodare-decision list)");
    expect(line).not.toContain(`DEC-${String(TELL_MAX + 1).padStart(6, "0")}`);
  });
});

describe("telling Claude Code (T-DEC-07)", () => {
  it("tells nothing about what was answered at the baseline; tells a new answer once", async () => {
    const s = await setup([answered("DEC-000001"), pending("DEC-000002")]);
    expect(s.tell).not.toHaveBeenCalled();
    s.push([answered("DEC-000001"), answered("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.lines()).toEqual([
      "Kodare: DEC-000002 answered — read it with `kodare-decision show DEC-000002`.",
    ]);
    expect(s.told.waiting("p1")).toEqual([]);
    // Later summaries (other changes) tell nothing more.
    s.push([answered("DEC-000001"), answered("DEC-000002", { warnings: 1 })]);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(s.tell).toHaveBeenCalledTimes(1);
  });

  it("tells a correction, also of an answer from the baseline", async () => {
    const s = await setup([answered("DEC-000001")]);
    s.push([answered("DEC-000001", { activeVersion: 2 })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.lines()).toEqual([
      "Kodare: DEC-000001 answer corrected (version 2) — read it with `kodare-decision show DEC-000001`.",
    ]);
  });

  it("tells an accepted proposal as such", async () => {
    const s = await setup([pending("DEC-000001")]);
    s.push([answered("DEC-000001", { answeredBy: "claude_auto" })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.lines()[0]).toContain("DEC-000001 answered (your proposal, accepted)");
  });

  it("does not tell an external answer, but does once Kodare's record shows it", async () => {
    const s = await setup([pending("DEC-000001"), pending("DEC-000002")]);
    s.push([answered("DEC-000001", { provenance: "external" }), pending("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(s.tell).not.toHaveBeenCalled();
    // The derivation ran before the record: the next summary shows it as Kodare's.
    s.push([answered("DEC-000001"), pending("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.lines()).toHaveLength(1);
  });

  it("waits for an idle Claude Code: retried on status reports and every RETRY_MS, several in one line", async () => {
    const s = await setup([pending("DEC-000001"), pending("DEC-000002")]);
    s.setAnswer(BUSY);
    s.push([answered("DEC-000001"), pending("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.tell).toHaveBeenCalledTimes(1);
    expect(s.told.waiting("p1")).toEqual([{ id: "DEC-000001", version: 1, auto: false }]);
    s.push([answered("DEC-000001"), answered("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.told.waiting("p1").map((a) => a.id)).toEqual(["DEC-000001", "DEC-000002"]);
    const before = s.tell.mock.calls.length;
    s.told.poke("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.tell.mock.calls.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(s.tell.mock.calls.length).toBe(before + 2);
    s.setAnswer({ typed: true });
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(s.lines().at(-1)).toBe(
      "Kodare: DEC-000001 answered, DEC-000002 answered — read them with `kodare-decision show <id>`.",
    );
    expect(s.told.waiting("p1")).toEqual([]);
    const after = s.tell.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    s.told.poke("p1");
    expect(s.tell.mock.calls.length).toBe(after);
  });

  it("does not type a line again whose text reached the prompt without its Enter", async () => {
    const s = await setup([pending("DEC-000001")]);
    s.setAnswer({ typed: false, reason: "You typed meanwhile", textTyped: true });
    s.push([answered("DEC-000001")]);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(s.tell).toHaveBeenCalledTimes(1);
    expect(s.told.waiting("p1")).toEqual([]);
  });

  it("drops what waits once the decision is used, no longer answered or gone, and when the project closes", async () => {
    const s = await setup([pending("DEC-000001"), pending("DEC-000002"), pending("DEC-000003")]);
    s.setAnswer(BUSY);
    s.push([answered("DEC-000001"), answered("DEC-000002"), answered("DEC-000003")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.told.waiting("p1")).toHaveLength(3);
    // Claude acted on DEC-000001 (after `kodare-decision wait`, say); DEC-000002 left the folder (archived).
    s.push([answered("DEC-000001", { used: true }), answered("DEC-000003")]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(s.lines().at(-1)).toBe(
      "Kodare: DEC-000003 answered — read it with `kodare-decision show DEC-000003`.",
    );
    s.decisions.getState().forget("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.told.waiting("p1")).toEqual([]);
    const calls = s.tell.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(s.tell.mock.calls.length).toBe(calls);
  });

  it("with the setting off nothing is queued, and turning it off drops what waits", async () => {
    const s = await setup([pending("DEC-000001"), pending("DEC-000002")], { enabled: false });
    s.push([answered("DEC-000001"), pending("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(s.tell).not.toHaveBeenCalled();
    // Turned on later: the earlier answer is not told after the fact.
    s.on.enabled = true;
    s.setAnswer(BUSY);
    s.push([answered("DEC-000001"), answered("DEC-000002")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.lines()).toEqual([
      "Kodare: DEC-000002 answered — read it with `kodare-decision show DEC-000002`.",
    ]);
    s.on.enabled = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(s.tell).toHaveBeenCalledTimes(1);
    expect(s.told.waiting("p1")).toEqual([]);
  });

  it("one tell at a time per project; a poke during one tries again after it", async () => {
    const s = await setup([pending("DEC-000001")]);
    let finish: (r: TellResult) => void = () => undefined;
    s.tell.mockImplementationOnce(
      () =>
        new Promise<TellResult>((r) => {
          finish = r;
        }),
    );
    s.push([answered("DEC-000001")]);
    await vi.advanceTimersByTimeAsync(0);
    s.told.poke("p1");
    s.told.poke("p1");
    expect(s.tell).toHaveBeenCalledTimes(1);
    finish(BUSY);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.tell).toHaveBeenCalledTimes(2);
  });
});
