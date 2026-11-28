// T-TRUST-01 (D-135): the frontend's view of the one trust per project.
import { describe, expect, it, vi } from "vitest";
import type { ProjectTrust } from "../ipc/types";
import { IpcError } from "../ipc/types";
import { asksTrust, createProjectTrust, isTrusted } from "./projectTrust";

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("project trust store", () => {
  it("is untrusted until known; asks only a known untrusted project not answered Not now", async () => {
    const status = vi.fn(async (id: string): Promise<ProjectTrust> => ({
      trusted: id === "t",
      root: `/r/${id}`,
    }));
    const trust = createProjectTrust({ status, set: vi.fn() });
    trust.getState().load("u");
    trust.getState().load("t");
    expect(isTrusted(trust.getState().byProject.t)).toBe(false);
    expect(asksTrust(trust.getState(), "u")).toBe(false);
    await flush();
    expect(isTrusted(trust.getState().byProject.t)).toBe(true);
    expect(asksTrust(trust.getState(), "t")).toBe(false);
    expect(asksTrust(trust.getState(), "u")).toBe(true);
    trust.getState().dismiss("u");
    expect(asksTrust(trust.getState(), "u")).toBe(false);
    expect(isTrusted(trust.getState().byProject.u)).toBe(false);
    // Not now is kept by root: the project opened again (another session id) is not asked.
    trust.getState().forget("u");
    status.mockResolvedValueOnce({ trusted: false, root: "/r/u" });
    trust.getState().load("u2");
    await flush();
    expect(asksTrust(trust.getState(), "u2")).toBe(false);
  });

  it("an older answer that comes late does not overwrite a newer one", async () => {
    let answer!: (t: ProjectTrust) => void;
    const status = vi.fn(() => new Promise<ProjectTrust>((r) => (answer = r)));
    const set = vi.fn(async (_id: string, t: boolean) => ({ trusted: t, root: "/r" }));
    const trust = createProjectTrust({ status, set });
    trust.getState().load("p");
    await flush();
    const late = answer;
    trust.getState().load("p");
    await flush();
    answer({ trusted: false, root: "/r" });
    await flush();
    expect(await trust.getState().set("p", true)).toBe(true);
    late({ trusted: false, root: "/r" });
    await flush();
    expect(isTrusted(trust.getState().byProject.p)).toBe(true);
  });

  it("a failed write keeps the state and says why", async () => {
    const trust = createProjectTrust({
      status: async () => ({ trusted: true, root: "/r" }),
      set: async () => {
        throw new IpcError("NotWritable", "nope");
      },
    });
    trust.getState().load("p");
    await flush();
    expect(await trust.getState().set("p", false)).toBe(true);
    const e = trust.getState().byProject.p;
    expect(e).toMatchObject({ kind: "known", trusted: true, busy: false, error: "nope" });
  });
});
