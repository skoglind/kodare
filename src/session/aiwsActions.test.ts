// T-M5-07/08 — the AI workspace's actions call their command with the path shown, then ask for the status again (so
// worklogTracking and the views follow), also when the command fails.
import { describe, expect, it, vi } from "vitest";
import { IpcError, type AiwsInitReport, type AiwsStatus } from "../ipc/types";
import { createAiwsServices } from "./aiwsActions";
import { createProjectSession } from "./projectSession";
import { createDocumentsStore } from "../state/documentsStore";

const report: AiwsInitReport = {
  root: "aiWorkspace",
  createdDirs: ["project"],
  createdFiles: [],
  existing: [],
  userFiles: [],
  newerAvailable: [],
};

function setup() {
  const ipc = {
    aiwsCreate: vi.fn(async () => ({}) as AiwsStatus),
    aiwsTakeOwnership: vi.fn(async () => ({}) as AiwsStatus),
    aiwsInitStructure: vi.fn(async () => report),
    aiwsDismissPrevious: vi.fn(async () => ({}) as AiwsStatus),
  };
  const docs = createDocumentsStore("p1", { fsReadFile: vi.fn(), fsWriteFile: vi.fn() }, vi.fn());
  const session = createProjectSession("p1", docs);
  const order: string[] = [];
  const refresh = vi.fn(async () => {
    order.push("refresh");
  });
  const services = createAiwsServices({
    ipc,
    session: (id) => (id === "p1" ? session : undefined),
    refresh,
    openSettings: vi.fn(),
    showInFiles: vi.fn(),
  });
  return { ipc, session, refresh, services, order };
}

describe("aiwsActions", () => {
  it("each action calls its command with the path, then the status is asked again", async () => {
    const { ipc, refresh, services } = setup();
    await services.create("p1", "/ai/p");
    expect(ipc.aiwsCreate).toHaveBeenCalledWith("p1", "/ai/p");
    await services.takeOwnership("p1", "/ai/p");
    expect(ipc.aiwsTakeOwnership).toHaveBeenCalledWith("p1", "/ai/p");
    await expect(services.initialize("p1", "/ai/p")).resolves.toEqual(report);
    expect(ipc.aiwsInitStructure).toHaveBeenCalledWith("p1", "/ai/p");
    await services.dismissPrevious("p1", "/old");
    expect(ipc.aiwsDismissPrevious).toHaveBeenCalledWith("p1", "/old");
    expect(refresh).toHaveBeenCalledTimes(4);
    expect(refresh).toHaveBeenCalledWith("p1");
  });

  it("a refusal is passed on and the status is asked again anyway", async () => {
    const { ipc, refresh, services } = setup();
    ipc.aiwsTakeOwnership.mockRejectedValueOnce(new IpcError("Unavailable", "in use by q"));
    await expect(services.takeOwnership("p1", "/ai/p")).rejects.toThrow("in use by q");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("reads the session's status and its changes", () => {
    const { session, services } = setup();
    expect(services.current("p1")).toBeNull();
    expect(services.current("gone")).toBeNull();
    const seen: string[] = [];
    const off = services.subscribe("p1", (s) => seen.push(s.path));
    session.aiwsStatus.emit({ path: "/ai/p" } as AiwsStatus);
    off();
    session.aiwsStatus.emit({ path: "/ai/q" } as AiwsStatus);
    expect(seen).toEqual(["/ai/p"]);
    expect(services.subscribe("gone", () => {})).toBeTypeOf("function");
  });
});
