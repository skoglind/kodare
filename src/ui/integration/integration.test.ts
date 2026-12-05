// TASK-000071 (AC-M8-07 / -08): the integration status, and the check at project open — at most one notice; with
// auto-install off nothing is written; with it on only files that do not exist are created.
import { describe, expect, it, vi } from "vitest";
import type { AiwsStatus, Baseline, BlockPlan, BlockState } from "../../ipc/types";
import type { ManagedFileServices } from "./ClaudeMdSection";
import { attention, integrationStatus, onProjectOpen, type OpenDeps } from "./integration";

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };

const aiws = (patch: Partial<AiwsStatus> = {}): AiwsStatus => ({
  configured: "workspace",
  source: "builtin",
  path: "/p/workspace",
  wirePath: "workspace",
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

/** A file that is `text` (null: missing) whose block is `state`. */
function file(text: string | null, state: BlockState) {
  let now = text;
  const services: ManagedFileServices = {
    read: vi.fn(async () => (now === null ? null : { text: now, baseline: base })),
    write: vi.fn(async (_id: string, t: string) => {
      now = t;
      return { kind: "saved" as const, baseline: base };
    }),
    plan: vi.fn(async (): Promise<BlockPlan> => ({
      state: now === null ? { kind: "notInstalled" } : state,
      next: "BLOCK\n",
      refused: null,
    })),
  };
  return services;
}

function deps(kodareMd: ManagedFileServices, claudeMd: ManagedFileServices, auto: boolean) {
  const notify = vi.fn();
  const d: OpenDeps = {
    aiwsStatus: async () => aiws(),
    kodareMd,
    claudeMd,
    autoInstall: async () => auto,
    names: async () => ({ kodareMd: "KODARE.md", claudeMd: "CLAUDE.md" }),
    projectName: () => "alpha",
    notify,
  };
  return { d, notify };
}

describe("the integration check at project open (AC-M8-08)", () => {
  it("says nothing when every part is up to date", async () => {
    const { d, notify } = deps(
      file("K", { kind: "upToDate" }),
      file("C", { kind: "upToDate" }),
      true,
    );
    await onProjectOpen("p1", d);
    expect(notify).not.toHaveBeenCalled();
  });

  it("with auto-install off writes nothing and shows one notice for what is outdated", async () => {
    const k = file(null, { kind: "notInstalled" });
    const c = file("mine", { kind: "updateAvailable", installed: 1 });
    const { d, notify } = deps(k, c, false);
    await onProjectOpen("p1", d);
    expect(k.write).not.toHaveBeenCalled();
    expect(c.write).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    const text = notify.mock.calls[0]![0] as string;
    // A missing file is the view's (Create), not the notice's (D-324).
    expect(text).not.toContain("KODARE.md");
    expect(text).toContain("CLAUDE.md: an update of Kodare's part is available");
    expect(text).toContain("Settings › This project › Kodare in this project");
  });

  it("says nothing when the files are simply not there", async () => {
    const { d, notify } = deps(
      file(null, { kind: "notInstalled" }),
      file("my own", { kind: "notInstalled" }),
      false,
    );
    await onProjectOpen("p1", d);
    expect(notify).not.toHaveBeenCalled();
  });

  it("with auto-install on creates only missing files and leaves user-modified ones alone", async () => {
    const k = file(null, { kind: "notInstalled" });
    const c = file("mine", { kind: "userModified", installed: 1 });
    const { d, notify } = deps(k, c, true);
    await onProjectOpen("p1", d);
    expect(k.write).toHaveBeenCalledWith("p1", "BLOCK\n", null);
    expect(c.write).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    const text = notify.mock.calls[0]![0] as string;
    expect(text).toContain("created KODARE.md");
    expect(text).toContain("changed by hand");
    // An existing file without Kodare's block is not touched either (its change is previewed in its section).
    const plain = file("my own CLAUDE.md", { kind: "notInstalled" });
    const again = deps(file("K", { kind: "upToDate" }), plain, true);
    await onProjectOpen("p1", again.d);
    expect(plain.write).not.toHaveBeenCalled();
  });

  it("creates nothing into an AI workspace that cannot be used, and says why", async () => {
    const k = file(null, { kind: "notInstalled" });
    const { d, notify } = deps(k, file(null, { kind: "notInstalled" }), true);
    d.aiwsStatus = async () => aiws({ state: "missing" });
    await onProjectOpen("p1", d);
    expect(k.write).not.toHaveBeenCalled();
    expect(notify.mock.calls[0]![0]).toContain("the AI workspace workspace does not exist yet");
  });

  it("a read that fails is not announced at open (the view says why), never thrown", async () => {
    const k = file("K", { kind: "upToDate" });
    k.read = vi.fn(async () => {
      throw new Error("no permission");
    });
    const { d, notify } = deps(k, file("C", { kind: "upToDate" }), false);
    await onProjectOpen("p1", d);
    expect(notify).not.toHaveBeenCalled();
    d.aiwsStatus = async () => {
      throw new Error("gone");
    };
    await onProjectOpen("p1", d);
    expect(notify).not.toHaveBeenCalled();
    const status = await integrationStatus("p1", { ...d, aiwsStatus: async () => aiws() });
    expect(status.kodareMd).toEqual({ kind: "error", message: "no permission" });
  });
});

describe("the integration status (AC-M8-07)", () => {
  it("names each state; another project's AI workspace is a conflict; a newer Kodare's part is left alone", async () => {
    const names = { kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" };
    const status = await integrationStatus("p1", {
      aiwsStatus: async () =>
        aiws({ owner: { kind: "other", projectId: "x", projectRoot: "/q", name: "q" } }),
      kodareMd: file("K", { kind: "newer", installed: 9 }),
      claudeMd: file("C", { kind: "malformed", reason: "no end marker" }),
    });
    expect(attention(status, names)).toEqual([
      "the AI workspace workspace is used by another project (q)",
      ".claude/CLAUDE.md: Kodare's markers are broken (no end marker)",
    ]);
  });
});
