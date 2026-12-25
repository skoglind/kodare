import { describe, expect, it } from "vitest";
import { installDropGuard } from "./dropGuard";

describe("drop guard", () => {
  it("cancels drops and dragovers nobody handled, so a dropped link never navigates the window", () => {
    const stop = installDropGuard(window);
    const drop = new Event("drop", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    const over = new Event("dragover", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    stop();
    const later = new Event("drop", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });
});
