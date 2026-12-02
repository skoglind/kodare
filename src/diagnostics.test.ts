// REQ-DIAG-01, AC-M4-31 — unhandled window errors go to the local log, with a notice.
import { describe, expect, it, vi } from "vitest";
import {
  ERROR_NOTICE,
  ENTRIES_WINDOW_MS,
  MAX_ENTRIES,
  NOTICE_GAP_MS,
  describe as describeError,
  installErrorReporting,
} from "./diagnostics";

function setup() {
  const target = new EventTarget() as unknown as Window;
  const log = vi.fn(async (_m: string) => undefined);
  const notify = vi.fn();
  let t = 0;
  const off = installErrorReporting(target, log, notify, () => t);
  const fire = (e: Event) => target.dispatchEvent(e);
  const rejection = (reason: unknown) => {
    const e = new Event("unhandledrejection") as Event & { reason: unknown };
    e.reason = reason;
    return e;
  };
  return { log, notify, off, fire, rejection, advance: (ms: number) => (t += ms) };
}

describe("installErrorReporting", () => {
  it("logs an unhandled error with its stack and shows one notice", () => {
    const { log, notify, fire } = setup();
    const error = new TypeError("x is undefined");
    fire(new ErrorEvent("error", { error, message: error.message }));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^TypeError: x is undefined/);
    expect(notify).toHaveBeenCalledWith(ERROR_NOTICE);
  });

  it("logs a rejected promise, and an error event without an error object by place", () => {
    const { log, fire, rejection } = setup();
    fire(rejection("lost"));
    fire(
      new ErrorEvent("error", { message: "Script error", filename: "app.js", lineno: 3, colno: 7 }),
    );
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "Unhandled rejection: lost",
      "Script error (app.js:3:7)",
    ]);
  });

  it("logs a repeated message once, caps the entries and spaces the notices", () => {
    const { log, notify, fire, rejection, advance } = setup();
    fire(rejection("same"));
    fire(rejection("same"));
    expect(log).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    advance(NOTICE_GAP_MS);
    fire(rejection("other"));
    expect(notify).toHaveBeenCalledTimes(2);
    for (let i = 0; i < MAX_ENTRIES * 2; i++) fire(rejection(`n${i}`));
    expect(log).toHaveBeenCalledTimes(MAX_ENTRIES);
    // An hour later the window logs again (STAB-04: a rate, not a lifetime cap).
    advance(ENTRIES_WINDOW_MS);
    fire(rejection("an hour later"));
    expect(log).toHaveBeenCalledTimes(MAX_ENTRIES + 1);
  });

  it("a failing log raises nothing, and uninstalling stops it", async () => {
    const target = new EventTarget() as unknown as Window;
    const log = vi.fn(() => Promise.reject(new Error("no backend")));
    const off = installErrorReporting(target, log, vi.fn());
    target.dispatchEvent(new ErrorEvent("error", { message: "a" }));
    await Promise.resolve();
    off();
    target.dispatchEvent(new ErrorEvent("error", { message: "b" }));
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe("describe", () => {
  it("names errors, strings and other values", () => {
    const e = new Error("boom");
    e.stack = "at f (app.js:1:2)";
    expect(describeError(e)).toBe("Error: boom\nat f (app.js:1:2)");
    expect(describeError("s")).toBe("s");
    expect(describeError({ a: 1 })).toBe('{"a":1}');
    expect(describeError(undefined)).toBe("undefined");
  });
});
