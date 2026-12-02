// RV-03 — the KODARE.md drafts kept outside the Settings view.
import { describe, expect, it, vi } from "vitest";
import type { Baseline } from "../ipc/types";
import { fakePlan } from "./kodareMdDrafts.testkit";
import { createKodareMdDrafts, isUnsaved, SECTION_CHECK_MS } from "./kodareMdDrafts";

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

describe("Kodare's section in the KODARE.md draft (TASK-000069, J8)", () => {
  it("is checked on load and after edits; Add puts it into the draft, which Save then writes", async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn(async () => ({ kind: "saved" as const, baseline: base }));
      const plan = vi.fn(fakePlan);
      const drafts = createKodareMdDrafts({
        read: async () => ({ text: "My rules\n", baseline: base }),
        write,
        plan,
      });
      const s = () => drafts.getState();
      s().load("p1");
      await vi.advanceTimersByTimeAsync(0);
      expect(s().byProject.p1).toMatchObject({
        section: { plan: { state: { kind: "notInstalled" } } },
      });
      // Edits are checked once the text rests.
      s().edit("p1", "My rules\nHAND\n");
      s().edit("p1", "My rules\nBROKEN\n");
      await vi.advanceTimersByTimeAsync(SECTION_CHECK_MS);
      expect(plan).toHaveBeenCalledTimes(2);
      expect(s().byProject.p1).toMatchObject({
        section: { plan: { state: { kind: "malformed" } } },
      });
      // Refused: the draft stays.
      expect(await s().applySection("p1", true)).toBe(false);
      expect(s().byProject.p1).toMatchObject({ draft: "My rules\nBROKEN\n" });
      s().edit("p1", "My rules\n");
      expect(await s().applySection("p1")).toBe(true);
      expect(s().byProject.p1).toMatchObject({ draft: "SECTION\n\nMy rules\n" });
      await vi.advanceTimersByTimeAsync(0);
      expect(s().byProject.p1).toMatchObject({
        section: { plan: { state: { kind: "upToDate" } } },
      });
      expect(write).not.toHaveBeenCalled(); // nothing written until Save
      await s().save("p1");
      expect(write).toHaveBeenCalledWith("p1", "SECTION\n\nMy rules\n", base);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a section changed by hand is replaced only when confirmed; the preview is the draft after it", async () => {
    const drafts = createKodareMdDrafts({
      read: async () => ({ text: "HAND\nmine\n", baseline: base }),
      write: vi.fn(),
      plan: fakePlan,
    });
    const s = () => drafts.getState();
    s().load("p1");
    await flush();
    await flush();
    expect(s().byProject.p1).toMatchObject({
      section: { plan: { state: { kind: "userModified" } } },
    });
    expect(await s().applySection("p1")).toBe(false);
    expect(s().byProject.p1).toMatchObject({ draft: "HAND\nmine\n" });
    expect(await s().sectionPreview("p1")).toBe("SECTION\nmine\n");
    expect(await s().applySection("p1", true)).toBe(true);
    expect(s().byProject.p1).toMatchObject({ draft: "SECTION\nmine\n" });
  });

  it("without a plan service nothing is offered; a failed check says why", async () => {
    const plain = createKodareMdDrafts({ read: async () => null, write: vi.fn() });
    plain.getState().load("p1");
    await flush();
    expect(plain.getState().byProject.p1).toMatchObject({ section: null });
    expect(await plain.getState().applySection("p1")).toBe(false);
    const failing = createKodareMdDrafts({
      read: async () => null,
      write: vi.fn(),
      plan: async () => {
        throw { kind: "TooLarge", message: "too large" };
      },
    });
    failing.getState().load("p1");
    await flush();
    await flush();
    expect(failing.getState().byProject.p1).toMatchObject({ section: { error: "too large" } });
  });
});
