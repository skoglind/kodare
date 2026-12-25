import { describe, expect, it, vi } from "vitest";
import type { UpperState } from "../../terminal/claudeInput";
import { giveLine } from "./initDelivery";

describe("the delivery", () => {
  it("a line is given without a dialog: typed, or as the first prompt; else it says why not", async () => {
    const init = { send: vi.fn(async () => undefined), start: vi.fn(async () => undefined) };
    const give = (upper: UpperState) =>
      giveLine({ ...init, upperState: () => upper })("p1", "Do it");
    expect(await give("claude")).toBe("sent");
    expect(init.send).toHaveBeenCalledExactlyOnceWith("p1", "Do it", []);
    expect(await give("shell")).toBe("started");
    expect(init.start).toHaveBeenCalledExactlyOnceWith("p1", "Do it", []);
    await expect(give("other")).rejects.toThrow("Another program runs");
    await expect(give("none")).rejects.toThrow("is not running");
  });
});
