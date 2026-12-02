// TASK-000065 (D-326): which projects are offered the set-up, the dialog's two answers, and what "Set up" does.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsStatus, Baseline, BlockPlan } from "../../ipc/types";
import type { ManagedFileServices } from "../integration/ClaudeMdSection";
import { SetupDialog } from "./SetupDialog";
import { createSetupOffers, runSetup, setupOffer, type SetupServices } from "./setupOffer";

afterEach(cleanup);

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };

const aiws = (patch: Partial<AiwsStatus> = {}): AiwsStatus => ({
  configured: ".kodare",
  source: "project",
  path: "/p/.kodare",
  wirePath: ".kodare",
  homePath: null,
  insideRoot: true,
  state: "ok",
  needsConfirmation: false,
  caution: null,
  owner: null,
  previous: null,
  heldBy: null,
  ...patch,
});

function file(text: string | null): ManagedFileServices {
  let now = text;
  return {
    read: vi.fn(async () => (now === null ? null : { text: now, baseline: base })),
    write: vi.fn(async (_id: string, t: string) => {
      now = t;
      return { kind: "saved" as const, baseline: base };
    }),
    plan: vi.fn(async (): Promise<BlockPlan> => ({
      state: now === null ? { kind: "notInstalled" } : { kind: "upToDate" },
      next: "BLOCK\n",
      refused: null,
    })),
  };
}

function services(kodareMd = file(null), claudeMd = file("mine")): SetupServices {
  return {
    offers: createSetupOffers(),
    aiwsCreate: vi.fn(async () => undefined),
    aiwsInitStructure: vi.fn(async () => undefined),
    kodareMd,
    claudeMd,
    names: async () => ({ kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" }),
    refresh: vi.fn(async () => undefined),
    notify: vi.fn(),
  };
}

describe("which projects are offered the set-up", () => {
  it("a missing AI workspace, and a Kodare layout without decisions/ or tasks/", () => {
    expect(setupOffer(aiws({ state: "missing", wirePath: "workspace" }), null)).toEqual({
      kind: "missing",
      path: "/p/.kodare",
      shown: "workspace",
    });
    expect(setupOffer(aiws(), ["project.json", "settings.json", "worklog"])).toEqual({
      kind: "new",
      path: "/p/.kodare",
    });
    expect(setupOffer(aiws(), ["tasks"])).toBeNull();
    expect(setupOffer(aiws(), ["decisions"])).toBeNull();
    // Not the layout before (a workspace/ that exists), nor an AI workspace that cannot be used.
    expect(setupOffer(aiws({ wirePath: "workspace" }), [])).toBeNull();
    expect(setupOffer(aiws({ state: "unconfirmed" }), [])).toBeNull();
    expect(setupOffer(aiws(), null)).toBeNull();
  });

  it("asks once per session", () => {
    const offers = createSetupOffers();
    offers.getState().offer("p1", { kind: "new", path: "/p/.kodare" });
    offers.getState().dismiss("p1");
    offers.getState().offer("p1", { kind: "new", path: "/p/.kodare" });
    expect(offers.getState().byProject.p1).toBeUndefined();
  });
});

describe("the set-up", () => {
  it("creates a missing AI workspace, its structure and the files that do not exist", async () => {
    const s = services();
    const done = await runSetup("p1", { kind: "missing", path: "/p/ws", shown: "ws" }, s);
    expect(s.aiwsCreate).toHaveBeenCalledWith("p1", "/p/ws");
    expect(s.aiwsInitStructure).toHaveBeenCalledWith("p1", "/p/ws");
    expect(s.kodareMd.write).toHaveBeenCalledWith("p1", "BLOCK\n", null);
    expect(s.claudeMd.write).not.toHaveBeenCalled();
    expect(done).toBe("The AI workspace is set up; .kodare/KODARE.md created.");
    expect(s.refresh).toHaveBeenCalledWith("p1");
  });

  it("the dialog: Set up runs it and closes; Later leaves everything", async () => {
    const s = services();
    s.offers.getState().offer("p1", { kind: "new", path: "/p/.kodare" });
    render(<SetupDialog projectId="p1" name="alpha" services={s} />);
    expect(screen.getByRole("group").textContent).toContain("This folder is new to Kodare");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    });
    expect(s.aiwsCreate).not.toHaveBeenCalled();
    expect(s.aiwsInitStructure).toHaveBeenCalledWith("p1", "/p/.kodare");
    expect(s.notify).toHaveBeenCalledWith("The AI workspace is set up; .kodare/KODARE.md created.");
    expect(screen.queryByRole("group")).toBeNull();

    cleanup();
    const t = services();
    t.offers.getState().offer("p2", { kind: "new", path: "/q/.kodare" });
    render(<SetupDialog projectId="p2" name="beta" services={t} />);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(t.aiwsInitStructure).not.toHaveBeenCalled();
    expect(screen.queryByRole("group")).toBeNull();
  });
});
