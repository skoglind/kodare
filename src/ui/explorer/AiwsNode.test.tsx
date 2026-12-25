import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { aiwsOutside } from "../../test/aiwsFixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsStatus } from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import { asksTrust, createProjectTrust } from "../../state/projectTrust";
import type { ExplorerServices } from "./ExplorerHost";
import { quietFiles, showExplorer } from "./explorer.testkit";
import { aiwsTreeServices } from "./AiwsNode";

afterEach(cleanup);

function setup(aiws: AiwsStatus | null) {
  const ipc = quietFiles(() => []);
  const trust = createProjectTrust({
    status: async () => ({ trusted: false, root: "/home/u/proj" }),
    set: async (_id, trusted) => ({ trusted, root: "/home/u/proj" }),
  });
  const services: ExplorerServices = {
    ipc,
    aiws: { current: () => aiws, subscribe: () => () => undefined } as unknown as AiwsServices,
    trust,
    drops: { subscribe: () => () => undefined },
    notify: vi.fn(),
    selected: vi.fn(),
    openFile: vi.fn(),
    openHit: vi.fn(async () => true),
    pathMoved: vi.fn(),
  };
  showExplorer(services);
  return { ipc, trust, services };
}

const node = () => screen.getByRole("region", { name: /AI workspace/ });

describe("the AI workspace node", () => {
  it("an unconfirmed one asks whether the project is trusted, nothing listed", async () => {
    const { ipc, trust } = setup(
      aiwsOutside("/home/u/ai/proj", { state: "unconfirmed", owner: null }),
    );
    const button = () => within(node()).queryByRole("button", { name: "Trust this project…" });
    // The question is on the screen already.
    await act(async () => trust.getState().load("p1"));
    expect(button()).toBeNull();
    act(() => trust.getState().dismiss("p1"));
    expect(node()).toHaveTextContent("Not confirmed");
    expect(node()).toHaveTextContent("until you trust this project");
    fireEvent.click(button()!);
    expect(asksTrust(trust.getState(), "p1")).toBe(true);
    expect(ipc.fsListDir).not.toHaveBeenCalledWith("p1", "", "aiWorkspace");
  });

  it("every file operation of its tree goes to its own root; moves stay inside it", async () => {
    const { ipc, services } = setup(null);
    const t = aiwsTreeServices(services);
    await t.ipc.fsRename("p1", "a", "b");
    await t.ipc.fsMove("p1", "a", "d");
    await t.ipc.fsCopy("p1", "a", "d");
    await t.ipc.fsTrash("p1", "a");
    await t.ipc.fsDuplicate("p1", "a");
    await t.ipc.fsCreateFile("p1", "", "n");
    await t.ipc.fsCreateDir("p1", "", "m");
    await t.ipc.fsListDir("p1", "");
    await t.ipc.fsImportDrop("p1", "tok", "");
    await t.ipc.revealInFileManager("p1", "a");
    expect(ipc.fsRename).toHaveBeenCalledWith("p1", "a", "b", "aiWorkspace");
    expect(ipc.fsMove).toHaveBeenCalledWith("p1", "a", "d", "aiWorkspace", "aiWorkspace");
    expect(ipc.fsCopy).toHaveBeenCalledWith("p1", "a", "d", "aiWorkspace", "aiWorkspace");
    expect(ipc.fsTrash).toHaveBeenCalledWith("p1", "a", "aiWorkspace");
    expect(ipc.fsDuplicate).toHaveBeenCalledWith("p1", "a", "aiWorkspace");
    expect(ipc.fsCreateFile).toHaveBeenCalledWith("p1", "", "n", "aiWorkspace");
    expect(ipc.fsCreateDir).toHaveBeenCalledWith("p1", "", "m", "aiWorkspace");
    expect(ipc.fsListDir).toHaveBeenCalledWith("p1", "", "aiWorkspace");
    expect(ipc.fsImportDrop).toHaveBeenCalledWith("p1", "tok", "", "aiWorkspace");
    expect(ipc.revealInFileManager).toHaveBeenCalledWith("p1", "a", "aiWorkspace");
    t.pathMoved("p1", "a", "b");
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "a", "b", "aiWorkspace");
    await expect(t.ipc.terminalCd("p1", "worklog")).rejects.toThrow("AI workspace");
    expect(ipc.terminalCd).not.toHaveBeenCalled();
  });
});
