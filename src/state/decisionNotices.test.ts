// T-M7-05 — decision notices (D-161 (b), D-165): one per new pending decision, never for the decisions known when a
// project's summary first arrives, gone when the decision is no longer pending or the project closes; auto mode's
// countdown on the notice, paused by any interaction with it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionDetail, DecisionEntry, DecisionsUpdate } from "../ipc/types";
import { IpcError } from "../ipc/types";
import { ANSWERED, SHA, withProposal } from "../test/decisionAutoFixtures";
import { detailOf, entryOf, summaryOf } from "../test/decisionFixtures";
import { createDecisionAuto } from "./decisionAuto";
import { createDecisionNotices } from "./decisionNotices";
import { createDecisionsStore } from "./decisions";

const pending = (id: string, extra: Partial<DecisionEntry> = {}): DecisionEntry =>
  entryOf(detailOf({ id }), {
    title: `Title ${id}`,
    priority: "normal",
    blockedTasks: [],
    ...extra,
  });

/** A decisions store whose project "p1" lists `initial`; `push` delivers a newer summary. */
async function setup(
  initial: DecisionEntry[] | "unavailable",
  {
    details = [],
    auto = false,
    others = {},
  }: { details?: DecisionDetail[]; auto?: boolean; others?: Record<string, DecisionEntry[]> } = {},
) {
  let deliver: ((u: DecisionsUpdate) => void) | null = null;
  let revision = 1;
  const decisions = createDecisionsStore({
    listen: async (cb) => {
      deliver = cb;
    },
    list: async (projectId) =>
      projectId !== "p1"
        ? summaryOf(others[projectId] ?? [])
        : initial === "unavailable"
          ? summaryOf([], { reason: "noFolder", detail: null })
          : summaryOf(initial),
    show: async (_p, id) => {
      const d = details.find((x) => x.id === id);
      if (!d) throw new IpcError("NotFound", `${id} does not exist`);
      return d;
    },
  });
  await decisions.getState().start();
  decisions.getState().track("p1");
  await vi.advanceTimersByTimeAsync(0);
  const autoServices = {
    status: vi.fn(async () => ({ level: "normal" as const, countdownSeconds: 10 })),
    set: vi.fn(),
    commit: vi.fn(async () => ANSWERED),
    pause: vi.fn(async () => undefined),
    paused: vi.fn(async () => []),
  };
  const autoStore = auto ? createDecisionAuto(decisions, autoServices) : null;
  const open = vi.fn();
  const fresh = vi.fn();
  const notices = createDecisionNotices(decisions, autoStore, { open, fresh });
  const push = (entries: DecisionEntry[], projectId = "p1") =>
    deliver!({ id: projectId, summary: summaryOf(entries, null, ++revision) });
  const items = () => notices.getState().items;
  return { decisions, notices, push, items, open, fresh, autoStore, autoServices };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("decision notices", () => {
  it("decisions pending when the project's summary first arrives get no notice; a new one gets one, once", async () => {
    const s = await setup([pending("DEC-000001"), pending("DEC-000002")]);
    expect(s.items()).toEqual([]);

    s.push([pending("DEC-000001"), pending("DEC-000002"), pending("DEC-000003")]);
    expect(s.items()).toMatchObject([
      { projectId: "p1", decisionId: "DEC-000003", title: "Title DEC-000003", blocking: false },
    ]);
    // Later summaries (other changes) do not add it again.
    s.push([pending("DEC-000001"), pending("DEC-000002"), pending("DEC-000003", { warnings: 1 })]);
    expect(s.items()).toHaveLength(1);
  });

  it("asks for one desktop notification per new pending decision, none for the baseline (D-187)", async () => {
    const s = await setup([pending("DEC-000001")]);
    expect(s.fresh).not.toHaveBeenCalled();
    s.push([pending("DEC-000001"), pending("DEC-000002", { priority: "blocking" })]);
    expect(s.fresh).toHaveBeenCalledTimes(1);
    expect(s.fresh).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", decisionId: "DEC-000002", blocking: true }),
    );
    s.push([pending("DEC-000001"), pending("DEC-000002", { warnings: 1 })]);
    expect(s.fresh).toHaveBeenCalledTimes(1);
  });

  it("a blocking decision says so; the notice follows the decision's title", async () => {
    const s = await setup([]);
    s.push([pending("DEC-000004", { priority: "blocking", blockedTasks: ["T-1"] })]);
    expect(s.items()[0]).toMatchObject({ decisionId: "DEC-000004", blocking: true });
    s.push([pending("DEC-000004", { priority: "blocking", title: "Renamed" })]);
    expect(s.items()[0]?.title).toBe("Renamed");
  });

  it("a dismissed notice does not come back; one per new decision", async () => {
    const s = await setup([]);
    s.push([pending("DEC-000001"), pending("DEC-000002")]);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000001", "DEC-000002"]);
    s.notices.getState().dismiss(s.items()[0]!.key);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000002"]);
    s.push([pending("DEC-000001"), pending("DEC-000002", { warnings: 2 })]);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000002"]);
  });

  it("goes by itself when the decision is answered, withdrawn or gone", async () => {
    const s = await setup([]);
    s.push([pending("DEC-000001"), pending("DEC-000002"), pending("DEC-000003")]);
    s.push([
      pending("DEC-000001", { status: "answered" }),
      pending("DEC-000002", { status: "withdrawn" }),
    ]);
    expect(s.items()).toEqual([]);
  });

  it("Open opens the decision and removes the notice", async () => {
    const s = await setup([]);
    s.push([pending("DEC-000007")]);
    s.notices.getState().open(s.items()[0]!.key);
    expect(s.open).toHaveBeenCalledWith("p1", "DEC-000007");
    expect(s.items()).toEqual([]);
  });

  it("an unreadable folder is no baseline: the decisions there once it can be read are known, not new", async () => {
    const s = await setup("unavailable");
    s.push([pending("DEC-000001")]);
    expect(s.items()).toEqual([]);
    s.push([pending("DEC-000001"), pending("DEC-000002")]);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000002"]);
  });

  it("an invalid file that becomes a valid pending decision is new", async () => {
    const s = await setup([pending("DEC-000001", { status: "invalid" })]);
    s.push([pending("DEC-000001")]);
    expect(s.items().map((n) => n.decisionId)).toEqual(["DEC-000001"]);
  });

  it("each project has its own baseline; a closed project's notices go", async () => {
    const s = await setup([], { others: { p2: [pending("DEC-000001")] } });
    s.push([pending("DEC-000001")]);
    // Project p2 opens with a pending decision: known, no notice.
    s.decisions.getState().track("p2");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.items().map((n) => n.projectId)).toEqual(["p1"]);
    s.push([pending("DEC-000001"), pending("DEC-000009")], "p2");
    expect(s.items().map((n) => `${n.projectId} ${n.decisionId}`)).toEqual([
      "p1 DEC-000001",
      "p2 DEC-000009",
    ]);
    s.decisions.getState().forget("p1");
    expect(s.items().map((n) => n.projectId)).toEqual(["p2"]);
  });

  describe("auto mode", () => {
    const proposal = withProposal();
    const withOpen = (extra: Partial<DecisionEntry> = {}) => entryOf(proposal, extra);

    it("a countdown shows on the decision's notice, with the seconds left", async () => {
      const s = await setup([], { details: [proposal], auto: true });
      s.push([withOpen()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(s.items()).toHaveLength(1);
      expect(s.items()[0]).toMatchObject({
        decisionId: "DEC-000012",
        auto: { kind: "running", secondsLeft: 10 },
      });
      await vi.advanceTimersByTimeAsync(3000);
      expect(s.items()[0]?.auto).toEqual({ kind: "running", secondsLeft: 7 });
      s.autoStore!.getState().dispose();
    });

    it("a countdown on a decision that was already known gets a notice too", async () => {
      const s = await setup([withOpen()], { details: [proposal], auto: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(s.items()).toMatchObject([
        { decisionId: "DEC-000012", auto: { kind: "running", secondsLeft: 10 } },
      ]);
      // Not a new decision: no desktop notification.
      expect(s.fresh).not.toHaveBeenCalled();
      s.autoStore!.getState().dispose();
    });

    it.each(["interact", "dismiss", "open"] as const)(
      "%s on the notice pauses the countdown for good",
      async (action) => {
        const s = await setup([], { details: [proposal], auto: true });
        s.push([withOpen()]);
        await vi.advanceTimersByTimeAsync(2000);
        s.notices.getState()[action](s.items()[0]!.key);
        expect(s.autoServices.pause).toHaveBeenCalledWith("p1", "DEC-000012", SHA);
        expect(s.autoStore!.getState().states[s.items()[0]?.key ?? "p1\nDEC-000012"]).toEqual({
          kind: "paused",
        });
        if (action === "interact") expect(s.items()[0]?.auto).toEqual({ kind: "paused" });
        else expect(s.items()).toEqual([]);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(s.autoServices.commit).not.toHaveBeenCalled();
        // A dismissed notice of a paused countdown does not come back.
        s.push([withOpen({ warnings: 1 })]);
        expect(s.items()).toHaveLength(action === "interact" ? 1 : 0);
        s.autoStore!.getState().dispose();
      },
    );

    it("without interaction the countdown commits and the notice goes with the pending decision", async () => {
      const s = await setup([], { details: [proposal], auto: true });
      s.push([withOpen()]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(s.autoServices.commit).toHaveBeenCalledTimes(1);
      s.push([withOpen({ status: "answered", proposal: "accepted" })]);
      expect(s.items()).toEqual([]);
      s.autoStore!.getState().dispose();
    });
  });
});
