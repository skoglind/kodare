import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionEntry, DecisionsUpdate } from "../../ipc/types";
import { detailOf, entryOf, summaryOf } from "../../test/decisionFixtures";
import { createDecisionNotices } from "./notices";
import { createDecisionsStore } from "../../state/decisions";

const pending = (id: string, extra: Partial<DecisionEntry> = {}): DecisionEntry =>
  entryOf(detailOf({ id }), {
    title: `Title ${id}`,
    priority: "normal",
    blockedTasks: [],
    ...extra,
  });

/** `push` delivers a newer summary. */
async function setup(initial: DecisionEntry[] | "unavailable") {
  let deliver: ((u: DecisionsUpdate) => void) | null = null;
  let revision = 1;
  const decisions = createDecisionsStore({
    listen: async (cb) => {
      deliver = cb;
    },
    list: async () =>
      initial === "unavailable"
        ? summaryOf([], { reason: "noFolder", detail: null })
        : summaryOf(initial),
    show: async (_p, id) => detailOf({ id }),
  });
  await decisions.getState().start();
  decisions.getState().track("p1");
  await vi.advanceTimersByTimeAsync(0);
  const fresh = vi.fn();
  const notices = createDecisionNotices(decisions, { open: vi.fn(), openAll: vi.fn(), fresh });
  const push = (entries: DecisionEntry[]) =>
    deliver!({ id: "p1", summary: summaryOf(entries, null, ++revision) });
  const unreadable = () =>
    deliver!({
      id: "p1",
      summary: summaryOf([], { reason: "noFolder", detail: null }, ++revision),
    });
  const items = () => notices.getState().items;
  return { push, unreadable, items, fresh };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("decision notices", () => {
  it("decisions pending when the project's summary first arrives get no notice; a new one gets one, once", async () => {
    const s = await setup([pending("DEC-000001"), pending("DEC-000002")]);
    expect(s.items()).toEqual([]);
    expect(s.fresh).not.toHaveBeenCalled();

    s.push([pending("DEC-000001"), pending("DEC-000002"), pending("DEC-000003")]);
    const notice = { projectId: "p1", decisionId: "DEC-000003", title: "Title DEC-000003" };
    expect(s.items()).toMatchObject([{ ...notice, blocking: false }]);
    expect(s.fresh).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectId: "p1", decisionId: "DEC-000003", blocking: false }),
    );
    // Later summaries (other changes) do not add it again.
    s.push([pending("DEC-000001"), pending("DEC-000002"), pending("DEC-000003", { warnings: 1 })]);
    expect(s.items()).toHaveLength(1);
    expect(s.fresh).toHaveBeenCalledTimes(1);
  });

  it("an unreadable folder is no baseline: the decisions there once it can be read are known, not new", async () => {
    const s = await setup("unavailable");
    s.push([pending("DEC-000001")]);
    expect(s.items()).toEqual([]);
    s.push([pending("DEC-000001"), pending("DEC-000002")]);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000002"]);
  });

  it("notices stay while the folder cannot be read for a moment", async () => {
    const s = await setup([]);
    s.push([pending("DEC-000001")]);
    s.unreadable();
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000001"]);
    s.push([pending("DEC-000001")]);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000001"]);
    s.push([]);
    expect(s.items()).toEqual([]);
  });
});
