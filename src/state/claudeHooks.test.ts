// T-INV-53 — each project's Claude hook status as a store (WB-11).
import { describe, expect, it, vi } from "vitest";
import type { ClaudeStatus } from "../ipc/types";
import { createClaudeHooks } from "./claudeHooks";

const status = (patch: Partial<ClaudeStatus> = {}): ClaudeStatus => ({
  state: "busy",
  event: "UserPromptSubmit",
  detail: null,
  sessionId: "s1",
  backgroundTasks: null,
  at: 1,
  usage: null,
  ...patch,
});

describe("claudeHooks", () => {
  it("keeps each project's status and forgets it when Claude Code stops", () => {
    const hooks = createClaudeHooks();
    hooks.getState().report("p1", status());
    hooks.getState().report("p2", status({ state: "asking" }));
    expect(hooks.getState().byProject.p1?.state).toBe("busy");
    expect(hooks.getState().byProject.p2?.state).toBe("asking");
    hooks.getState().report("p1", null);
    expect(hooks.getState().byProject).not.toHaveProperty("p1");
    expect(hooks.getState().byProject.p2?.state).toBe("asking");
  });

  it("changes only when something shown changes, not on each poll", () => {
    const hooks = createClaudeHooks();
    const listener = vi.fn();
    hooks.subscribe(listener);
    hooks.getState().report("p1", status());
    expect(listener).toHaveBeenCalledTimes(1);
    // The poller's next tick: a new time, the same state.
    hooks.getState().report("p1", status({ at: 2 }));
    hooks.getState().report("p9", null);
    expect(listener).toHaveBeenCalledTimes(1);
    for (const patch of [
      { state: "idle" as const },
      { event: "Stop" },
      { detail: "background" },
      { sessionId: "s2" },
      { backgroundTasks: 3 },
    ]) {
      const before = listener.mock.calls.length;
      hooks.getState().report("p1", status({ ...hooks.getState().byProject.p1, ...patch }));
      expect(listener).toHaveBeenCalledTimes(before + 1);
    }
  });
});
