// T-INV-11 (SEC-07): the frontend's view of the terminal gate.
import { describe, expect, it, vi } from "vitest";
import type { GateStatus } from "../ipc/types";
import { IpcError } from "../ipc/types";
import { createTerminalGate, gateAllows } from "./terminalGate";

const flush = () => new Promise((r) => setTimeout(r, 0));
const closed: GateStatus = { allowed: false, trusted: false };
const open: GateStatus = { allowed: true, trusted: false };

describe("terminal gate store", () => {
  it("lets nothing start until known; asks an unknown folder, starts a known one", async () => {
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
    expect(gate.getState().byProject.new).toEqual({ kind: "ask", busy: false, error: null });
  });

  it("Not now, then Start terminals: started for this session through the backend", async () => {
    const start = vi.fn(async () => open);
    const gate = createTerminalGate({ status: async () => closed, start });
    gate.getState().load("p");
    await flush();
    gate.getState().notNow("p");
    expect(gate.getState().byProject.p?.kind).toBe("notNow");
    expect(await gate.getState().start("p")).toBe(true);
    expect(start).toHaveBeenCalledWith("p");
    expect(gateAllows(gate.getState().byProject.p)).toBe(true);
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
    // A project that is not open is not added.
    gate.getState().allow("other");
    expect(gate.getState().byProject.other).toBeUndefined();
  });

  it("a failed start or status says why and keeps the question", async () => {
    const gate = createTerminalGate({
      status: async () => closed,
      start: async () => {
        throw new IpcError("UnknownProject", "gone");
      },
    });
    gate.getState().load("p");
    await flush();
    expect(await gate.getState().start("p")).toBe(false);
    expect(gate.getState().byProject.p).toEqual({ kind: "ask", busy: false, error: "gone" });
    gate.getState().failed("p", "no trust");
    expect(gate.getState().byProject.p).toEqual({ kind: "ask", busy: false, error: "no trust" });

    const broken = createTerminalGate({
      status: async () => {
        throw new IpcError("Io", "unreadable");
      },
      start: async () => open,
    });
    broken.getState().load("q");
    await flush();
    expect(broken.getState().byProject.q).toEqual({
      kind: "error",
      message: "unreadable",
      busy: false,
    });
    expect(await broken.getState().start("q")).toBe(true);
    broken.getState().forget("q");
    expect(broken.getState().byProject.q).toBeUndefined();
  });
});
