// T-SAFE-01, J2: the page's heartbeat.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HEARTBEAT_MS, startHeartbeat } from "./heartbeat";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("heartbeat", () => {
  it("beats at once and then every second until stopped; a failed beat does not stop it", async () => {
    const windowHeartbeat = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValue(undefined);
    const stop = startHeartbeat({ windowHeartbeat });
    expect(windowHeartbeat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(windowHeartbeat).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(windowHeartbeat).toHaveBeenCalledTimes(4);
  });
});
