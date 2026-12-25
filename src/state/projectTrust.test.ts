import { describe, expect, it, vi } from "vitest";
import { type ProjectTrust as Trust } from "../ipc/types";
import { asksTrust, createProjectTrust, isTrusted } from "./projectTrust";
import { flush } from "../test/flush";

type ProjectTrust = Pick<Trust, "trusted" | "root">;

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
    // "Not now" is kept by root: the project opened again has another session id.
    trust.getState().forget("u");
    status.mockResolvedValueOnce({ trusted: false, root: "/r/u" });
    trust.getState().load("u2");
    await flush();
    expect(asksTrust(trust.getState(), "u2")).toBe(false);
    trust.getState().ask("u2");
    expect(asksTrust(trust.getState(), "u2")).toBe(true);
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
});
