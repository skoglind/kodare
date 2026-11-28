// RV-03 — the KODARE.md drafts kept outside the Settings view.
import { describe, expect, it, vi } from "vitest";
import type { Baseline } from "../ipc/types";
import { createKodareMdDrafts, isUnsaved } from "./kodareMdDrafts";

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("KODARE.md drafts", () => {
  it("an edited draft is kept over a later load; Reload (force) reads the file; a late read is ignored", async () => {
    const answers: ((v: { text: string; baseline: Baseline } | null) => void)[] = [];
    const read = vi.fn(
      () => new Promise<{ text: string; baseline: Baseline } | null>((r) => answers.push(r)),
    );
    const drafts = createKodareMdDrafts({ read, write: vi.fn() });
    const s = () => drafts.getState();
    s().load("p1");
    answers[0]!(null);
    await flush();
    expect(s().byProject.p1).toMatchObject({ kind: "loaded", draft: "", baseline: null });
    s().edit("p1", "mine");
    expect(isUnsaved(s().byProject.p1)).toBe(true);
    s().load("p1");
    expect(read).toHaveBeenCalledTimes(1);
    // Reload twice: only the latest answer counts.
    s().load("p1", true);
    s().load("p1", true);
    answers[2]!({ text: "newest", baseline: base });
    answers[1]!({ text: "older", baseline: base });
    await flush();
    expect(s().byProject.p1).toMatchObject({ draft: "newest", saved: "newest" });
    expect(isUnsaved(s().byProject.p1)).toBe(false);
    s().forget("p1");
    expect(s().byProject.p1).toBeUndefined();
  });

  it("while a save runs the text cannot change; a failed write keeps the draft and says why", async () => {
    let finish: (e: unknown) => void = () => undefined;
    const write = vi.fn(() => new Promise<never>((_, reject) => (finish = reject)));
    const drafts = createKodareMdDrafts({ read: async () => null, write });
    const s = () => drafts.getState();
    s().load("p1");
    await flush();
    s().edit("p1", "a");
    const saving = s().save("p1");
    s().edit("p1", "b");
    expect(await s().save("p1")).toBe(false); // busy
    finish({ kind: "Io", message: "disk full" });
    expect(await saving).toBe(false);
    expect(s().byProject.p1).toMatchObject({
      draft: "a",
      busy: false,
      note: { error: true, text: "Could not save KODARE.md: disk full" },
    });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
