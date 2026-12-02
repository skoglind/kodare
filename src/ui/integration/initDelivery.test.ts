// TASK-000073 (AC-M8-13, AC-M8-14): the shown initialization status and the delivery's choice.
import { describe, expect, it } from "vitest";
import type { InitStatus, InitStatusFile } from "../../ipc/types";
import { deliveryChoice, initLine, initText, shownInit } from "./initDelivery";

const file = (state: InitStatusFile["state"], note?: string): InitStatus => ({
  available: true,
  file: {
    kind: "valid",
    file: {
      version: 1,
      state,
      updatedAt: "2026-11-30T20:00:00Z",
      by: "cli",
      ...(note ? { note } : {}),
    },
  },
});

describe("the initialization status (AC-M8-14)", () => {
  it("derives every state; running without Claude Code is interrupted; a bad file is unknown", () => {
    expect(shownInit({ available: false, file: { kind: "none" } }, "claude").kind).toBe(
      "notInitialized",
    );
    expect(shownInit({ available: true, file: { kind: "none" } }, "shell").kind).toBe("available");
    expect(shownInit(file("running"), "claude").kind).toBe("running");
    for (const upper of ["shell", "other", "exited", "none"] as const)
      expect(shownInit(file("running"), upper).kind).toBe("interrupted");
    expect(shownInit(file("waiting", "DEC-000002"), "shell")).toEqual({
      kind: "waiting",
      since: "2026-11-30T20:00:00Z",
      note: "DEC-000002",
    });
    expect(shownInit(file("completed"), "none").kind).toBe("completed");
    expect(shownInit(file("failed"), "claude").kind).toBe("failed");
    const unknown = shownInit(
      { available: true, file: { kind: "unknown", reason: "bad JSON" } },
      "claude",
    );
    expect(unknown).toEqual({ kind: "unknown", reason: "bad JSON" });
    expect(initText(unknown)).toBe("Unknown: bad JSON");
    expect(initText(shownInit(file("completed", "done"), "none"))).toBe(
      "Completed 2026-11-30T20:00:00Z — done",
    );
  });
});

describe("the delivery (AC-M8-13)", () => {
  it("sends to Claude Code, starts it in an idle shell, explains otherwise; the line names the file", () => {
    expect(deliveryChoice("claude")).toEqual({ kind: "send" });
    expect(deliveryChoice("shell")).toEqual({ kind: "start" });
    expect(deliveryChoice("other").kind).toBe("explain");
    expect(deliveryChoice("exited").kind).toBe("explain");
    expect(deliveryChoice("none").kind).toBe("explain");
    expect(
      initLine({
        path: ".kodare/prompts/workspace-init.md",
        source: "bundled",
        version: 2,
        unknown: [],
      }),
    ).toBe(
      "Read .kodare/prompts/workspace-init.md in the project root folder and follow the instructions in it.",
    );
  });
});
