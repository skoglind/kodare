import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { aiwsStatus, managedFile } from "../../test/aiwsFixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AgentId, type AiwsStatus, type EffectiveSettings } from "../../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { createProjectTrust } from "../../state/projectTrust";
import { CLOSED_GATE } from "../../state/terminalGate";
import { TrustNotice } from "../documents/TrustNotice";
import { integrationPaths } from "../integration/agentFiles";
import { SetupDialog } from "./SetupDialog";
import { resetKept } from "../../state/keptView";
import { createSetupOffers, runSetup, setupOffer, type SetupServices } from "./setupOffer";

afterEach(() => {
  cleanup();
  resetKept();
});

const aiws = (patch: Partial<AiwsStatus> = {}) => aiwsStatus({ owner: null, ...patch });

function services(
  kodareMd = managedFile(null),
  claudeMd = managedFile("mine"),
  agentsMd = managedFile(null),
): SetupServices {
  return {
    offers: createSetupOffers(),
    aiwsCreate: vi.fn(async () => undefined),
    aiwsInitStructure: vi.fn(async () => undefined),
    kodareMd,
    agentMd: { claude: claudeMd, codex: agentsMd },
    names: async () => integrationPaths(true),
    projectSettings: createProjectSettingsStore(),
    refresh: vi.fn(async () => undefined),
    notify: vi.fn(),
    fillIn: vi.fn(),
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
    // Not the older layout (a workspace/ that exists), nor an AI workspace that cannot be used.
    expect(setupOffer(aiws({ wirePath: "workspace" }), [])).toBeNull();
    expect(setupOffer(aiws({ state: "unconfirmed" }), [])).toBeNull();
    expect(setupOffer(aiws(), null)).toBeNull();
  });
});

describe("the questions about a new project", () => {
  const questions = () => screen.queryAllByRole("group").map((g) => g.textContent);
  const offer = { kind: "new" as const, path: "/p/.kodare" };
  const SETUP = expect.stringContaining("Set up “p1” for Kodare?");
  const TRUST = expect.stringContaining("Trust this project?");

  it("come one at a time: trust, and the set-up once the project is trusted", async () => {
    const s = services();
    const trust = createProjectTrust({
      status: async () => ({ trusted: false, root: "/p" }),
      set: async (_id, trusted) => ({ trusted, root: "/p" }),
    });
    trust.getState().load("p1");
    await act(async () =>
      render(
        <>
          <TrustNotice projectId="p1" trust={trust} gate={CLOSED_GATE} />
          <SetupDialog projectId="p1" name="p1" services={s} trust={trust} />
        </>,
      ),
    );
    const click = (name: string) =>
      act(async () => void fireEvent.click(screen.getByRole("button", { name })));
    act(() => s.offers.getState().offer("p1", offer));
    expect(questions()).toEqual([TRUST]);
    await click("Trust");
    expect(questions()).toEqual([SETUP]);
    expect(s.aiwsInitStructure).not.toHaveBeenCalled();
    await click("Later");
    expect(questions()).toEqual([]);
    expect(s.aiwsInitStructure).not.toHaveBeenCalled();
  });
});

describe("the set-up", () => {
  const choose = (s: SetupServices, agent: AgentId) =>
    setProjectSettings(s.projectSettings, "p1", {
      settings: { terminal: { fontSize: 13, agent } } as EffectiveSettings,
      version: null,
    });
  const NEW = { kind: "new", path: "/p/.kodare" } as const;

  it("creates the file of the project's agent, and leaves the other's and the user's own", async () => {
    const s = services();
    choose(s, "codex");
    expect(await runSetup("p1", NEW, s)).toContain(".kodare/KODARE.md and AGENTS.md created.");
    expect(s.agentMd.codex!.write).toHaveBeenCalledWith("p1", "BLOCK\n", null);
    expect(s.agentMd.claude!.write).not.toHaveBeenCalled();

    const own = services(
      managedFile(null),
      managedFile(null),
      managedFile("mine", { kind: "notInstalled" }),
    );
    choose(own, "codex");
    expect(await runSetup("p1", NEW, own)).toBe(
      "The AI workspace is set up; .kodare/KODARE.md created. AGENTS.md is your own: add Kodare's part to it in Settings › Project › Kodare in this project, or Codex does not read KODARE.md.",
    );
    expect(own.agentMd.codex!.write).not.toHaveBeenCalled();
    expect(own.agentMd.claude!.write).not.toHaveBeenCalled();
  });
});
