import { describe, expect, it, vi } from "vitest";
import type { GateStatus } from "../ipc/types";
import { createTerminalGate, gateAllows } from "./terminalGate";
import { flush } from "../test/flush";

const closed: GateStatus = { allowed: false, trusted: false };
const open: GateStatus = { allowed: true, trusted: false };

describe("terminal gate store", () => {
  it("lets nothing start until known; holds an unknown folder, starts a known one", async () => {
    const gate = createTerminalGate({
      status: async (id) => (id === "known" ? open : closed),
      start: vi.fn(),
    });
    gate.getState().load("known");
    gate.getState().load("new");
    expect(gate.getState().byProject.known).toEqual({ kind: "loading" });
    expect(gateAllows(gate.getState().byProject.known)).toBe(false);
    await flush();
    expect(gateAllows(gate.getState().byProject.known)).toBe(true);
    expect(gate.getState().byProject.new).toEqual({ kind: "closed", busy: false, error: null });
  });

  it("a trust opens it; a late status answer does not close it again", async () => {
    let answer!: (g: GateStatus) => void;
    const gate = createTerminalGate({
      status: () => new Promise<GateStatus>((r) => (answer = r)),
      start: vi.fn(),
    });
    gate.getState().load("p");
    await flush();
    gate.getState().allow("p");
    answer(closed);
    await flush();
    expect(gateAllows(gate.getState().byProject.p)).toBe(true);
    gate.getState().allow("other");
    expect(gate.getState().byProject.other).toBeUndefined();
  });
});
