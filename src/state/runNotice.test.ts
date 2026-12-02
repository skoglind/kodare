// T-INV-16 — the notice about how Kodare's last run or page ended (STAB-03): which notice for which status, Copy
// diagnostics after a crash only, and the drafts offer made once while drafts are off (DEC-000015).
import { describe, expect, it, vi } from "vitest";
import type { RunStatus } from "../ipc/types";
import { createRunNotice, runNoticeOf } from "./runNotice";

const status = (over: Partial<RunStatus> = {}): RunStatus => ({
  previous: null,
  pageEnd: null,
  draftsOffered: false,
  ...over,
});
const unclean = { end: "unclean", startedMs: 1, version: "26.4.1", lostUnsaved: 0 } as const;

describe("runNoticeOf", () => {
  it("says nothing after a clean run", () => {
    expect(runNoticeOf(status(), false)).toBeNull();
    // A session end that lost nothing is no news either.
    expect(
      runNoticeOf(status({ previous: { ...unclean, end: "sessionEnd", lostUnsaved: 0 } }), false),
    ).toBeNull();
  });

  it("an unclean exit: did not close properly, Copy diagnostics, and the offer while drafts are off", () => {
    const n = runNoticeOf(status({ previous: unclean }), false)!;
    expect(n.kind).toBe("unclean");
    expect(n.text).toContain("Kodare did not close properly");
    expect(n.text).toContain("not saved are lost");
    expect(n).toMatchObject({ diagnostics: true, offerDrafts: true });
    // Drafts on: they are pointed to, and nothing is offered.
    const on = runNoticeOf(status({ previous: unclean }), true)!;
    expect(on.text).toContain("offered in Documents");
    expect(on.offerDrafts).toBe(false);
    // Offered before: never again (DEC-000015, once).
    expect(
      runNoticeOf(status({ previous: unclean, draftsOffered: true }), false)!.offerDrafts,
    ).toBe(false);
  });

  it("a session end that lost documents names how many; no diagnostics", () => {
    const one = runNoticeOf(
      status({ previous: { ...unclean, end: "sessionEnd", lostUnsaved: 1 } }),
      false,
    )!;
    expect(one.text).toBe(
      "A logout or shutdown closed Kodare with 1 unsaved document; its changes were lost.",
    );
    expect(one).toMatchObject({ kind: "sessionEnd", diagnostics: false, offerDrafts: true });
    const three = runNoticeOf(
      status({ previous: { ...unclean, end: "sessionEnd", lostUnsaved: 3 } }),
      false,
    )!;
    expect(three.text).toContain("3 unsaved documents; their changes");
  });

  it("a stopped page: reloaded, why, and told before the previous run", () => {
    const n = runNoticeOf(
      status({ previous: unclean, pageEnd: { reason: "crashed", atMs: 5 } }),
      false,
    )!;
    expect(n.kind).toBe("pageReloaded");
    expect(n.text).toContain("Kodare's page stopped (its web process crashed) and was reloaded");
    expect(n.text).toContain("terminals were started anew");
    expect(n).toMatchObject({ diagnostics: true, offerDrafts: true });
    expect(
      runNoticeOf(status({ pageEnd: { reason: "exceeded-memory-limit", atMs: 5 } }), true)!.text,
    ).toContain("(it used too much memory)");
    expect(runNoticeOf(status({ pageEnd: { reason: "unknown", atMs: 5 } }), true)!.text).toContain(
      "Kodare's page stopped and was reloaded",
    );
  });
});

describe("createRunNotice", () => {
  function setup(s: RunStatus, draftsOn = false) {
    const services = {
      status: vi.fn(async () => s),
      draftsOn: vi.fn(() => draftsOn),
      turnOnDrafts: vi.fn(async () => undefined),
      offered: vi.fn(async () => undefined),
    };
    return { services, notice: createRunNotice(services) };
  }

  it("asks at once, shows after the settings, and records the offer when it is shown", async () => {
    const { services, notice } = setup(status({ previous: unclean }));
    let loaded!: () => void;
    const settings = new Promise<void>((r) => (loaded = r));
    const started = notice.start(settings);
    await Promise.resolve();
    expect(services.status).toHaveBeenCalledTimes(1);
    expect(notice.store.getState().notice).toBeNull();
    loaded();
    await started;
    expect(notice.store.getState().notice?.kind).toBe("unclean");
    expect(services.offered).toHaveBeenCalledTimes(1);
    notice.store.getState().dismiss();
    expect(notice.store.getState().notice).toBeNull();
  });

  it("no offer, no record: drafts on, or nothing to say", async () => {
    const on = setup(status({ previous: unclean }), true);
    await on.notice.start(Promise.resolve());
    expect(on.notice.store.getState().notice?.offerDrafts).toBe(false);
    expect(on.services.offered).not.toHaveBeenCalled();
    const clean = setup(status());
    await clean.notice.start(Promise.resolve());
    expect(clean.notice.store.getState().notice).toBeNull();
    expect(clean.services.offered).not.toHaveBeenCalled();
  });

  it("a failed status says nothing", async () => {
    const { services, notice } = setup(status({ previous: unclean }));
    services.status.mockRejectedValueOnce(new Error("no backend"));
    await notice.start(Promise.resolve());
    expect(notice.store.getState().notice).toBeNull();
  });

  it("Keep drafts turns them on once; a failure is shown and can be tried again", async () => {
    const { services, notice } = setup(status({ previous: unclean }));
    await notice.start(Promise.resolve());
    services.turnOnDrafts.mockRejectedValueOnce(new Error("disk full"));
    await notice.store.getState().keepDrafts();
    expect(notice.store.getState().drafts).toEqual({ kind: "failed", message: "disk full" });
    await notice.store.getState().keepDrafts();
    expect(notice.store.getState().drafts).toEqual({ kind: "on" });
    await notice.store.getState().keepDrafts();
    expect(services.turnOnDrafts).toHaveBeenCalledTimes(2);
  });
});
