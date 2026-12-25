import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../test/fixtures";
import { createSource } from "./sources";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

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

  it("rests while the window is hidden, however it is asked, and looks once when it is seen again", async () => {
    const c = controlled();
    const source = createSource({ fetch: c.fetch, interval: 1000, now: () => Date.now() });
    source.show();
    c.last().resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    source.setSeen(false);
    await vi.advanceTimersByTimeAsync(10_000);
    source.trigger();
    source.show();
    source.setFocused(false);
    source.setFocused(true);
    expect(c.fetch).toHaveBeenCalledTimes(1);
    source.setSeen(true);
    expect(c.fetch).toHaveBeenCalledTimes(2);
    c.last().resolve(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.fetch).toHaveBeenCalledTimes(3);
    // Nothing is due: it only goes on.
    c.last().resolve(3);
    await vi.advanceTimersByTimeAsync(100);
    source.setSeen(false);
    source.setSeen(true);
    expect(c.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(900);
    expect(c.fetch).toHaveBeenCalledTimes(4);
  });
});

describe("source scheduler: a late failure", () => {
  it("a failure after the interval waits a full interval, not a loop of immediate retries", async () => {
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
