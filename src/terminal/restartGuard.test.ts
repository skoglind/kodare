// T-M2-06 — crash-loop guard (AC-M2-22).
import { describe, expect, it } from "vitest";
import { createRestartGuard } from "./restartGuard";

describe("restart guard", () => {
  it("restarts after a single exit and after exits more than 2 s apart", () => {
    const g = createRestartGuard();
    expect(g.exited(0)).toBe("restart");
    expect(g.exited(2000)).toBe("restart");
    expect(g.exited(5000)).toBe("restart");
  });

  it("stops when the shell exits twice within 2 s", () => {
    const g = createRestartGuard();
    expect(g.exited(1000)).toBe("restart");
    expect(g.exited(2999)).toBe("stop");
  });

  it("a retry by the user starts a fresh window", () => {
    const g = createRestartGuard();
    g.exited(0);
    expect(g.exited(100)).toBe("stop");
    g.reset();
    expect(g.exited(200)).toBe("restart");
  });
});
