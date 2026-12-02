// F-M2-A-02 — one status call per tick for all terminals, paused while hidden, never overlapping.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionStatus } from "../ipc/types";
import { createStatusPoller, HIDDEN_POLL_MS } from "./statusPoller";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const status = (sessionId: string, patch: Partial<SessionStatus> = {}): SessionStatus => ({
  sessionId,
  foreground: "shell",
  cwd: ".",
  claude: null,
  ...patch,
});

function setup() {
  let visible = true;
  let onVisible: () => void = () => undefined;
  const ptyStatus = vi.fn((ids: string[]) => Promise.resolve(ids.map((id) => status(id))));
  const poller = createStatusPoller(
    { ptyStatus },
    {
      intervalMs: 1000,
      isVisible: () => visible,
      onVisibilityChange: (run) => {
        onVisible = run;
        return () => undefined;
      },
    },
  );
  return {
    ptyStatus,
    poller,
    hide: () => (visible = false),
    show: () => {
      visible = true;
      onVisible();
    },
  };
}

describe("createStatusPoller", () => {
  it("asks about all watched sessions in one call per tick and routes each result", async () => {
    const { ptyStatus, poller } = setup();
    const a = vi.fn();
    const b = vi.fn();
    poller.watch("s1", a);
    poller.watch("s2", b);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ptyStatus.mock.calls).toEqual([[["s1", "s2"]]]);
    expect(a).toHaveBeenCalledWith(status("s1"));
    expect(b).toHaveBeenCalledWith(status("s2"));
  });

  it("pauses while the window is hidden and reports at once when it is shown again", async () => {
    const { ptyStatus, poller, hide, show } = setup();
    poller.watch("s1", vi.fn());
    hide();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ptyStatus).not.toHaveBeenCalled();
    show();
    expect(ptyStatus).toHaveBeenCalledTimes(1);
  });

  it("goes on every HIDDEN_POLL_MS while hidden when asked to (Claude notification on, T-INV-19)", async () => {
    let wanted = true;
    const ptyStatus = vi.fn((ids: string[]) => Promise.resolve(ids.map((id) => status(id))));
    const poller = createStatusPoller(
      { ptyStatus },
      {
        intervalMs: 1000,
        isVisible: () => false,
        onVisibilityChange: () => () => undefined,
        pollWhileHidden: () => wanted,
        now: () => Date.now(),
      },
    );
    poller.watch("s1", vi.fn());
    await vi.advanceTimersByTimeAsync(1000);
    expect(ptyStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS - 1000);
    expect(ptyStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ptyStatus).toHaveBeenCalledTimes(2);
    wanted = false;
    await vi.advanceTimersByTimeAsync(3 * HIDDEN_POLL_MS);
    expect(ptyStatus).toHaveBeenCalledTimes(2);
  });

  it("never starts a call while the previous one is pending", async () => {
    const { ptyStatus, poller } = setup();
    ptyStatus.mockImplementation(() => new Promise(() => undefined));
    poller.watch("s1", vi.fn());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ptyStatus).toHaveBeenCalledTimes(1);
  });

  it("stops polling when nothing is watched; an unwatched session gets no more reports", async () => {
    const { ptyStatus, poller } = setup();
    const cb = vi.fn();
    const stop = poller.watch("s1", cb);
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ptyStatus).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("a session watched again (restart) replaces its watcher; the old unwatch does not remove the new one", async () => {
    const { poller } = setup();
    const old = vi.fn();
    const fresh = vi.fn();
    const stopOld = poller.watch("s1", old);
    poller.watch("s1", fresh);
    stopOld();
    await vi.advanceTimersByTimeAsync(1000);
    expect(old).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledTimes(1);
  });
});

describe("status now for the close questions (T-M4-06)", () => {
  it("asks about the live sessions of the given projects only, reports to their watchers, and names their owners", async () => {
    const { poller, ptyStatus } = setup();
    const seen = vi.fn();
    poller.watch("a", seen, { projectId: "p1", role: "claude" });
    poller.watch("b", vi.fn(), { projectId: "p2", role: "personal" });
    const stop = poller.watch("c", vi.fn(), { projectId: "p1", role: "personal" });
    stop(); // gone
    const list = await poller.check(["p1"]);
    expect(ptyStatus).toHaveBeenLastCalledWith(["a"]);
    expect(list).toEqual([{ ...status("a"), projectId: "p1", role: "claude" }]);
    expect(seen).toHaveBeenCalledWith(status("a"));
    expect(await poller.check(["p3"])).toEqual([]);
    ptyStatus.mockRejectedValueOnce(new Error("gone"));
    await expect(poller.check(["p1"])).rejects.toThrow("gone");
  });
});
