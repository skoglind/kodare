import { describe, expect, it, vi } from "vitest";
import {
  ENTRIES_WINDOW_MS,
  MAX_ENTRIES,
  NOTICE_GAP_MS,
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
    advance(ENTRIES_WINDOW_MS);
    fire(rejection("an hour later"));
    expect(log).toHaveBeenCalledTimes(MAX_ENTRIES + 1);
  });
});
