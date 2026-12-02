// T-M7-04 — auto mode's countdown (D-165, §7.3; F-M6-01, -02, -05): it starts when a proposal is first shown, only at
// a level that allows the decision, commits when it runs out, stops for good on Pause (kept by the backend, so also
// after a reload), retries a "not yet" once, and never sends a paused proposal.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionAnswerOutcome, DecisionAutoLevel, DecisionDetail } from "../ipc/types";
import { entryOf } from "../test/decisionFixtures";
import { ANSWERED, autoSetup, SHA, withProposal } from "../test/decisionAutoFixtures";
import { countdownOf } from "../widgets/decisions/countdown";
import { levelAllows, RETRY_MS, type DecisionAutoStore } from "./decisionAuto";
import { detailKey } from "./decisions";

const KEY = detailKey("p1", "DEC-000012");
const stateOf = (auto: DecisionAutoStore) => auto.getState().states[KEY];

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("decision auto mode", () => {
  it("counts down from the first update that shows the proposal and commits it when it runs out", async () => {
    const { auto, services } = autoSetup();
    await vi.advanceTimersByTimeAsync(0);
    expect(stateOf(auto)).toMatchObject({ kind: "running", seconds: 10 });
    const countdown = countdownOf(auto);
    expect(countdown.secondsLeft("p1", "DEC-000012")).toBe(10);
    await vi.advanceTimersByTimeAsync(3000);
    expect(countdown.secondsLeft("p1", "DEC-000012")).toBe(7);
    expect(services.commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(7000);
    expect(services.commit).toHaveBeenCalledWith("p1", "DEC-000012", SHA);
    expect(services.commit).toHaveBeenCalledTimes(1);
    expect(stateOf(auto)).toBeUndefined();
    auto.getState().dispose();
  });

  it.each<[string, DecisionAutoLevel, Partial<DecisionDetail>, boolean]>([
    ["off", "off", {}, false],
    ["normal, normal decision", "normal", {}, true],
    ["normal, blocking decision", "normal", { priority: "blocking", blockedTasks: ["T-1"] }, false],
    ["all except locked, blocking", "all_except_locked", { priority: "blocking" }, true],
    ["all except locked, requires_human", "all_except_locked", { requiresHuman: true }, false],
    [
      "edited after it was first seen (F-M6-05)",
      "all_except_locked",
      { editedAfterSeen: true },
      false,
    ],
  ])("%s: counts down = %s", async (_name, level, extra, runs) => {
    const { auto, services } = autoSetup(withProposal(extra), { level });
    await vi.advanceTimersByTimeAsync(0);
    expect(stateOf(auto)?.kind).toBe(runs ? "running" : undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(services.commit).toHaveBeenCalledTimes(runs ? 1 : 0);
    auto.getState().dispose();
  });

  it("levelAllows follows §7.1", () => {
    const e = entryOf(withProposal());
    expect(levelAllows("off", e)).toBe(false);
    expect(levelAllows("normal", e)).toBe(true);
    expect(levelAllows("normal", { ...e, priority: "blocking" })).toBe(false);
    expect(levelAllows("all_except_locked", { ...e, priority: "blocking" })).toBe(true);
    expect(levelAllows("all_except_locked", { ...e, requiresHuman: true })).toBe(false);
  });

  it("Pause stops it for good, records it in the backend, and never sends the proposal", async () => {
    const { auto, services } = autoSetup();
    await vi.advanceTimersByTimeAsync(4000);
    countdownOf(auto).pause!("p1", "DEC-000012");
    expect(stateOf(auto)).toEqual({ kind: "paused" });
    expect(services.pause).toHaveBeenCalledWith("p1", "DEC-000012", SHA);
    expect(countdownOf(auto).secondsLeft("p1", "DEC-000012")).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(services.commit).not.toHaveBeenCalled();
    // Pausing again records nothing new.
    auto.getState().pause("p1", "DEC-000012");
    expect(services.pause).toHaveBeenCalledTimes(1);
    auto.getState().dispose();
  });

  it("a pause the backend kept (after a reload) stays: no countdown, no commit", async () => {
    const { auto, services } = autoSetup(withProposal(), {
      paused: [{ decisionId: "DEC-000012", proposalSha256: SHA, pausedAt: "2026-11-28T15:01:00Z" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stateOf(auto)).toEqual({ kind: "paused" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(services.commit).not.toHaveBeenCalled();
    auto.getState().dispose();
  });

  it("a pause before the proposal's hash is known is recorded once it is", async () => {
    let release: (d: DecisionDetail) => void = () => undefined;
    const { store, auto, services } = autoSetup();
    vi.spyOn(store.getState(), "fetchDetail").mockImplementation(
      () => new Promise<DecisionDetail>((r) => (release = r)),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(stateOf(auto)).toBeUndefined();
    auto.getState().pause("p1", "DEC-000012");
    expect(stateOf(auto)).toEqual({ kind: "paused" });
    release(withProposal());
    await vi.advanceTimersByTimeAsync(0);
    expect(services.pause).toHaveBeenCalledWith("p1", "DEC-000012", SHA);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(services.commit).not.toHaveBeenCalled();
    auto.getState().dispose();
  });

  it("treats the backend's 'not yet' as not yet: one retry shortly after (F-M6-01)", async () => {
    const commit = vi
      .fn<() => Promise<DecisionAnswerOutcome>>()
      .mockResolvedValueOnce({
        kind: "notEligible",
        reason: "notYet",
        // The code decides, not the text (WB-22).
        message: "Noch nicht",
      })
      .mockResolvedValueOnce(ANSWERED);
    const { auto, services } = autoSetup(withProposal(), { commit });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(services.commit).toHaveBeenCalledTimes(1);
    expect(stateOf(auto)?.kind).toBe("running");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(services.commit).toHaveBeenCalledTimes(2);
    expect(stateOf(auto)).toBeUndefined();
    auto.getState().dispose();
  });

  it("treats the backend's 'paused' as a pause made in another window, by its code (WB-22)", async () => {
    const commit = vi.fn<() => Promise<DecisionAnswerOutcome>>().mockResolvedValue({
      kind: "notEligible",
      reason: "paused",
      message: "Angehalten",
    });
    const { auto, services } = autoSetup(withProposal(), { commit });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(services.commit).toHaveBeenCalledTimes(1);
    expect(stateOf(auto)).toEqual({ kind: "paused" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(services.commit).toHaveBeenCalledTimes(1);
    auto.getState().dispose();
  });

  it("a refusal whose text mentions the countdown but whose code is not 'notYet' is not retried", async () => {
    const commit = vi.fn<() => Promise<DecisionAnswerOutcome>>().mockResolvedValue({
      kind: "notEligible",
      reason: "blocking",
      message: "not been shown for the whole countdown; the user paused",
    });
    const { auto, services } = autoSetup(withProposal(), { commit });
    await vi.advanceTimersByTimeAsync(10_000 + RETRY_MS * 2);
    expect(services.commit).toHaveBeenCalledTimes(1);
    expect(stateOf(auto)?.kind).toBe("stopped");
    auto.getState().dispose();
  });

  it("any other refusal ends the countdown and says why; the proposal stays a suggestion", async () => {
    const { auto, services } = autoSetup(withProposal(), {
      commit: async () => ({
        kind: "notEligible",
        reason: "off",
        message: "auto mode is off for this project",
      }),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stateOf(auto)).toEqual({
      kind: "stopped",
      message: "auto mode is off for this project",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(services.commit).toHaveBeenCalledTimes(1);
    auto.getState().dispose();
  });

  it("Settings' level and countdown apply at once: Off stops a countdown, a longer one moves its end", async () => {
    const { auto, services } = autoSetup();
    await vi.advanceTimersByTimeAsync(2000);
    await auto.getState().set("p1", "normal", 30);
    expect(services.set).toHaveBeenCalledWith("p1", "normal", 30);
    expect(countdownOf(auto).secondsLeft("p1", "DEC-000012")).toBe(28);
    await auto.getState().set("p1", "off", 30);
    expect(stateOf(auto)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(services.commit).not.toHaveBeenCalled();
    auto.getState().dispose();
  });
});
