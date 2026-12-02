// T-M9-02 — the source scheduler (AC-M9-07, AC-M9-08), with fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../test/fixtures";
import type { AgentsList } from "../ipc/types";
import { AGENTS_BACKOFF, noAgentSessions } from "../widgets/agents/polling";
import { createSource, viewOf } from "./sources";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A fetch whose calls the test answers one by one. */
function controlled() {
  const calls: ReturnType<typeof deferred<number>>[] = [];
  const fetch = vi.fn(() => {
    const d = deferred<number>();
    calls.push(d);
    return d.promise;
  });
  return { fetch, calls, last: () => calls[calls.length - 1]! };
}

describe("source scheduler", () => {
  it("never runs two fetches at once and coalesces triggers during a fetch into one follow-up", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: null, now: () => Date.now() });
    source.show();
    expect(c.fetch).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) source.trigger();
    expect(c.fetch).toHaveBeenCalledTimes(1);
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.fetch).toHaveBeenCalledTimes(2); // one follow-up for all 20
    c.last().resolve(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.fetch).toHaveBeenCalledTimes(2);
    expect(source.store.getState().data).toBe(2);
  });

  it("pauses while nothing shows it; a trigger meanwhile runs when it is shown again", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: 1000, now: () => Date.now() });
    const hide = source.show();
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    hide();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.fetch).toHaveBeenCalledTimes(1); // no interval refreshes while hidden
    source.trigger();
    expect(c.fetch).toHaveBeenCalledTimes(1);
    source.show();
    expect(c.fetch).toHaveBeenCalledTimes(2);
  });

  it("refreshes on its interval while shown, and less often while the window is not focused", async () => {
    const c = controlled();
    const source = createSource({
      fetch: c.fetch,
      interval: 1000,
      unfocusedInterval: 5000,
      now: () => Date.now(),
    });
    source.show();
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(c.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.fetch).toHaveBeenCalledTimes(2);
    c.last().resolve(2);
    await vi.advanceTimersByTimeAsync(0);
    source.setFocused(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(c.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.fetch).toHaveBeenCalledTimes(3);
    c.last().resolve(3);
    await vi.advanceTimersByTimeAsync(1500);
    // Focus again with the data older than the focused interval: refreshed at once.
    source.setFocused(true);
    expect(c.fetch).toHaveBeenCalledTimes(4);
  });

  it("two consumers share one fetch; the source runs until the last one hides", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: 1000, now: () => Date.now() });
    const a = source.show();
    const b = source.show();
    expect(c.fetch).toHaveBeenCalledTimes(1);
    c.last().resolve(1);
    a();
    a(); // twice is once
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.fetch).toHaveBeenCalledTimes(2);
    c.last().resolve(2);
    await vi.advanceTimersByTimeAsync(0);
    b();
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.fetch).toHaveBeenCalledTimes(2);
  });

  it("states: loading, data, stale data with its age after a failure, the error without data (AC-M9-07)", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: null, now: () => Date.now() });
    source.show();
    expect(viewOf(source.store.getState())).toEqual({ kind: "loading" });
    c.last().reject(new Error("git not found"));
    await vi.advanceTimersByTimeAsync(0);
    expect(viewOf(source.store.getState())).toEqual({ kind: "error", message: "git not found" });
    source.trigger();
    c.last().resolve(7);
    await vi.advanceTimersByTimeAsync(0);
    const at = source.store.getState().updatedAt!;
    expect(viewOf(source.store.getState())).toEqual({
      kind: "data",
      data: 7,
      stale: false,
      updatedAt: at,
      refreshing: false,
    });
    source.trigger();
    // A refresh of data that exists keeps showing it (no layout shift), marked as refreshing.
    expect(viewOf(source.store.getState())).toMatchObject({ kind: "data", refreshing: true });
    c.last().reject({ kind: "Io", message: "index locked" });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewOf(source.store.getState())).toEqual({
      kind: "data",
      data: 7,
      stale: true,
      updatedAt: at,
      refreshing: false,
    });
    expect(source.store.getState().error).toBe("index locked");
  });

  it("keeps the failure as thrown beside its text until the next success (T-INV-38)", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: null, now: () => Date.now() });
    source.show();
    const thrown = { kind: "Io", message: "index locked" };
    c.last().reject(thrown);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.store.getState().failure).toBe(thrown);
    source.trigger();
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.store.getState().failure).toBeUndefined();
  });

  it("dispose stops timers and ignores a fetch still running", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: 1000, now: () => Date.now() });
    source.show();
    source.dispose();
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(source.store.getState().data).toBeNull();
    expect(c.fetch).toHaveBeenCalledTimes(1);
    source.trigger();
    expect(c.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("source scheduler review fixes (M9)", () => {
  it("a failure after the interval waits a full interval, not a loop of immediate retries (F-M9-R-01)", async () => {
    let fail = false;
    const fetch = vi.fn(async () => {
      if (fail) throw new Error("not a folder any more");
      return 1;
    });
    const source = createSource({ fetch, interval: 1000, now: () => Date.now() });
    source.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    fail = true;
    await vi.advanceTimersByTimeAsync(1000); // the interval refresh fails
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(900);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe("restart: what the fetch asks about changed (the m10 Agents race, TASK-000057)", () => {
  it("abandons a running fetch — its answer is never shown — and fetches again now", async () => {
    const old = deferred<string>();
    const answers = [old.promise, Promise.resolve("new claude: one session")];
    const fetch = vi.fn(() => answers.shift()!);
    const source = createSource({ fetch, interval: 60_000 });
    source.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1); // the old claude.path's fetch, still running
    source.restart();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(source.store.getState().data).toBe("new claude: one session");
    // The old answer arrives late: ignored.
    old.resolve("old claude: no sessions");
    await vi.advanceTimersByTimeAsync(0);
    expect(source.store.getState().data).toBe("new claude: one session");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("while nothing shows the source, it fetches when next shown", async () => {
    const fetch = vi.fn(async () => 1);
    const source = createSource({ fetch, interval: 60_000 });
    source.restart();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
    source.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("agents poll backoff (J14, AC-M10-10')", () => {
  const empty: AgentsList = { kind: "sessions", sessions: [] };
  const one: AgentsList = {
    kind: "sessions",
    sessions: [
      {
        id: null,
        sessionId: "s1",
        pid: 1,
        cwd: "/p",
        kind: "interactive",
        startedAt: null,
        name: null,
        state: null,
        status: "busy",
        waitingFor: null,
        projects: ["p1"],
        canonicalCwd: null,
      },
    ],
  };
  /** The shared agents source over a fake `claude agents` that counts its starts. */
  function fakeCli(answer: () => AgentsList | Error) {
    const fetch = vi.fn(async () => {
      const a = answer();
      if (a instanceof Error) throw a;
      return a;
    });
    const source = createSource<AgentsList>({
      fetch,
      interval: 15_000,
      unfocusedInterval: 60_000,
      backoff: AGENTS_BACKOFF,
      now: () => Date.now(),
    });
    return { fetch, source };
  }

  it("measured: an hour with no session starts the CLI 62 times instead of 241 (focused, 15 s)", async () => {
    const cli = fakeCli(() => empty);
    cli.source.show();
    await vi.advanceTimersByTimeAsync(0);
    // Three polls at the configured 15 s, then one per 60 s.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cli.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(cli.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(cli.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(3_600_000 - 90_000);
    // Without the backoff: one start per 15 s over the hour, 0..3600 s = 241.
    expect(cli.fetch).toHaveBeenCalledTimes(62);
  });

  it("unfocused and backed off: one start per 240 s", async () => {
    const cli = fakeCli(() => empty);
    cli.source.setFocused(false);
    cli.source.show();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(cli.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(239_999);
    expect(cli.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(cli.fetch).toHaveBeenCalledTimes(4);
  });

  it("a session appearing brings the configured interval back within one poll", async () => {
    let answer = empty;
    const cli = fakeCli(() => answer);
    cli.source.show();
    await vi.advanceTimersByTimeAsync(30_000); // 3 empty answers: backed off
    answer = one;
    await vi.advanceTimersByTimeAsync(60_000); // the next (backed-off) poll sees the session
    expect(cli.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cli.fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cli.fetch).toHaveBeenCalledTimes(6);
  });

  it("a failure neither counts as empty nor ends the backoff", async () => {
    let answer: AgentsList | Error = empty;
    const cli = fakeCli(() => answer);
    cli.source.show();
    await vi.advanceTimersByTimeAsync(15_000); // 2 empty answers
    answer = new Error("timeout");
    await vi.advanceTimersByTimeAsync(15_000); // a failure: still at 15 s
    answer = empty;
    await vi.advanceTimersByTimeAsync(15_000); // the third empty answer
    expect(cli.fetch).toHaveBeenCalledTimes(4);
    answer = new Error("timeout");
    await vi.advanceTimersByTimeAsync(60_000); // backed off; the failure keeps it so
    expect(cli.fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(cli.fetch).toHaveBeenCalledTimes(5);
  });

  it("an expanded widget or a manual refresh returns to the configured interval", async () => {
    const cli = fakeCli(() => empty);
    cli.source.show(); // the statusbar
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cli.fetch).toHaveBeenCalledTimes(3);
    // A widget is expanded 20 s after the last poll: due by 15 s, so asked at once, then every 15 s.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(cli.fetch).toHaveBeenCalledTimes(3);
    const hideWidget = cli.source.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(cli.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cli.fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(15_000); // three empty answers again: backed off
    expect(cli.fetch).toHaveBeenCalledTimes(6);
    hideWidget();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cli.fetch).toHaveBeenCalledTimes(6);
    cli.source.trigger(); // Refresh
    await vi.advanceTimersByTimeAsync(0);
    expect(cli.fetch).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cli.fetch).toHaveBeenCalledTimes(8);
  });

  it("nothing to watch: no session at all, or no CLI", () => {
    expect(noAgentSessions({ kind: "cliMissing" })).toBe(true);
    expect(noAgentSessions(empty)).toBe(true);
    expect(noAgentSessions(one)).toBe(false);
  });
});

describe("background consumers: a collapsed widget's count (T-INV-45, DEC-000014 collapsed_poll)", () => {
  const slowSource = (c: ReturnType<typeof controlled>, background?: number) =>
    createSource({
      fetch: c.fetch,
      interval: 1000,
      unfocusedInterval: 4000,
      ...(background !== undefined ? { backgroundInterval: background } : {}),
      now: () => Date.now(),
    });

  it("refreshes on the slow interval while only a background consumer shows it", async () => {
    const c = controlled();
    const source = slowSource(c, 10_000);
    const hide = source.show({ background: true });
    expect(c.fetch).toHaveBeenCalledTimes(1); // never read: due at once
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(c.fetch).toHaveBeenCalledTimes(1);
    expect(source.overdueAfter?.()).toBe(10_000);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.fetch).toHaveBeenCalledTimes(2);
    c.last().resolve(2);
    await vi.advanceTimersByTimeAsync(0);
    hide();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.fetch).toHaveBeenCalledTimes(2); // nothing shows it: paused
  });

  it("starts nothing for a source without a background interval (REQ-WS-05 stands for it)", async () => {
    const c = controlled();
    const source = slowSource(c);
    source.show({ background: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.fetch).not.toHaveBeenCalled();
    source.trigger();
    expect(c.fetch).not.toHaveBeenCalled(); // remembered until shown
    source.show();
    expect(c.fetch).toHaveBeenCalledTimes(1);
  });

  it("expanding the widget returns to the normal interval; collapsing it again to the slow one", async () => {
    const c = controlled();
    const source = slowSource(c, 10_000);
    source.show({ background: true });
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(c.fetch).toHaveBeenCalledTimes(1);
    // Expanded: the data is older than the normal interval, so it is read at once.
    const hide = source.show();
    expect(c.fetch).toHaveBeenCalledTimes(2);
    c.last().resolve(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(c.fetch).toHaveBeenCalledTimes(3);
    c.last().resolve(3);
    await vi.advanceTimersByTimeAsync(0);
    hide();
    expect(source.overdueAfter?.()).toBe(10_000);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(c.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.fetch).toHaveBeenCalledTimes(4);
  });

  it("is never faster than the interval in use otherwise (unfocused)", async () => {
    const c = controlled();
    const source = slowSource(c, 2_000);
    source.setFocused(false);
    source.show({ background: true });
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(c.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.fetch).toHaveBeenCalledTimes(2);
  });

  it("a trigger fetches at once while a background consumer keeps it refreshing", async () => {
    const c = controlled();
    const source = slowSource(c, 10_000);
    source.show({ background: true });
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    source.trigger();
    expect(c.fetch).toHaveBeenCalledTimes(2);
  });

  it("overdueAfter: the interval in use, null for a source refreshed only on triggers", () => {
    const c = controlled();
    const source = slowSource(c, 10_000);
    expect(source.overdueAfter?.()).toBe(1000);
    source.setFocused(false);
    expect(source.overdueAfter?.()).toBe(4000);
    expect(createSource({ fetch: c.fetch, interval: null }).overdueAfter?.()).toBeNull();
  });
});
