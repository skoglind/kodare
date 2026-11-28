// File sync transitions (T-M4-04, AC-M4-03, -04, -06, -07; ADR-0004).
import { describe, expect, it } from "vitest";
import type { Baseline, FileContent } from "../ipc/types";
import * as D from "./documents";

const base = (sha: string, size = 1, mtime = "1"): Baseline => ({
  mtimeNs: mtime,
  size,
  sha256: sha,
});
const text = (t: string, sha: string, mtime = "1"): FileContent => ({
  kind: "text",
  text: t,
  editable: true,
  baseline: base(sha, t.length, mtime),
});

function opened(content = text("one", "a")) {
  let m = D.openFile(D.EMPTY_DOCUMENTS, "f.txt", { token: 1 });
  m = D.loaded(m, 1, content);
  return m;
}
const doc = (m: D.DocumentsModel) => m.docs[0]!;

describe("file sync (AC-M4-03 … -07)", () => {
  it("the same contents (the app's own save, a touch) change nothing", () => {
    const m = opened();
    expect(D.diskChanged(m, "f.txt", text("one", "a", "999"))).toBe(m);
  });

  it("a clean tab takes the disk version in place and shows it was reloaded", () => {
    const m = D.diskChanged(opened(), "f.txt", text("two", "b"));
    expect(D.currentText(doc(m))).toBe("two");
    expect(doc(m).sync).toEqual({ kind: "reloaded" });
    expect(doc(m).baseline?.sha256).toBe("b");
    expect(doc(D.reloadShown(m, "f.txt")).sync).toEqual(D.SYNCED);
  });

  it("a tab with unsaved edits keeps them and enters conflict with the disk version", () => {
    let m = D.edit(opened(), "f.txt", "mine");
    m = D.diskChanged(m, "f.txt", text("theirs", "c"));
    expect(D.currentText(doc(m))).toBe("mine");
    expect(doc(m).sync).toEqual({
      kind: "conflict",
      disk: text("theirs", "c"),
      viewing: false,
    });
    // View the disk version and back.
    expect(doc(D.viewDisk(m, "f.txt", true)).sync).toMatchObject({ viewing: true });
    // Discard mine: the disk version, clean.
    const discarded = D.discardMine(m, "f.txt");
    expect(D.currentText(doc(discarded))).toBe("theirs");
    expect(D.isDirty(doc(discarded))).toBe(false);
    expect(doc(discarded).baseline?.sha256).toBe("c");
    // Overwrite disk with mine = a forced save: synced with the new baseline.
    const overwritten = D.saved(m, "f.txt", "mine", base("d", 4));
    expect(doc(overwritten).sync).toEqual(D.SYNCED);
    expect(D.isDirty(doc(overwritten))).toBe(false);
  });

  it("deleted on disk: the tab keeps its text; the file coming back reloads a clean tab", () => {
    let m = D.diskDeleted(opened(), "f.txt");
    expect(doc(m).sync).toEqual({ kind: "deleted" });
    expect(D.currentText(doc(m))).toBe("one");
    // Recreated with the same contents: in sync again (F-T-M4-04-08).
    m = D.diskChanged(m, "f.txt", text("one", "a"));
    expect(doc(m).sync).toEqual(D.SYNCED);
    // Recreated with other contents: reloaded.
    m = D.diskChanged(D.diskDeleted(m, "f.txt"), "f.txt", text("new", "n"));
    expect(doc(m).sync).toEqual({ kind: "reloaded" });
    // Deleted then saved (recreated): synced.
    m = D.saved(D.diskDeleted(m, "f.txt"), "f.txt", "new", base("n"));
    expect(doc(m).sync).toEqual(D.SYNCED);
  });

  it("a tab not read yet ignores disk changes (it reads when shown)", () => {
    const m = D.openFile(D.EMPTY_DOCUMENTS, "f.txt", { token: 1 });
    expect(D.diskChanged(m, "f.txt", text("x", "x"))).toBe(m);
  });

  // F-T-M4-04-01: edits are never dropped because the file is no longer text.
  it("a tab with edits whose file turns binary, too large or an image enters conflict; Discard loads it as is", () => {
    for (const disk of [
      { kind: "binary", size: 9 },
      { kind: "tooLarge", size: 99 },
      { kind: "image", mime: "image/png", size: 5 },
    ] as FileContent[]) {
      const m = D.diskChanged(D.edit(opened(), "f.txt", "mine"), "f.txt", disk);
      expect(D.currentText(doc(m))).toBe("mine");
      expect(doc(m).sync).toEqual({ kind: "conflict", disk, viewing: false });
      // Viewing needs text: not offered by the banner, and never shown.
      const discarded = D.discardMine(m, "f.txt");
      expect(doc(discarded).load).toEqual({ status: "loaded", content: disk });
      expect(D.isDirty(doc(discarded))).toBe(false);
    }
  });

  // F-T-M4-04-03: the disk going back to the baseline, or the edits undone, end the conflict.
  it("a conflict ends when the disk returns to the baseline (edits kept) or the edits are undone (disk taken)", () => {
    const conflict = D.diskChanged(D.edit(opened(), "f.txt", "mine"), "f.txt", text("x", "x"));
    const reverted = D.diskChanged(conflict, "f.txt", text("one", "a", "5"));
    expect(doc(reverted).sync).toEqual(D.SYNCED);
    expect(D.currentText(doc(reverted))).toBe("mine");
    const undone = D.edit(conflict, "f.txt", "one");
    expect(doc(undone).sync).toEqual({ kind: "reloaded" });
    expect(D.currentText(doc(undone))).toBe("x");
  });

  // F-T-M4-04-11: a disk version over the editing limit stays read-only after Discard mine.
  it("discard keeps the disk version's own limits", () => {
    const big: FileContent = {
      kind: "text",
      text: "theirs",
      editable: false,
      baseline: base("c", 6),
    };
    const m = D.discardMine(
      D.diskChanged(D.edit(opened(), "f.txt", "mine"), "f.txt", big),
      "f.txt",
    );
    expect(D.isEditableText(doc(m))).toBe(false);
  });

  // F-T-M4-04-15: a newer disk version keeps the disk view open.
  it("a newer disk version during a conflict keeps viewing", () => {
    let m = D.diskChanged(D.edit(opened(), "f.txt", "mine"), "f.txt", text("x", "x"));
    m = D.diskChanged(D.viewDisk(m, "f.txt", true), "f.txt", text("y", "y"));
    expect(doc(m).sync).toEqual({ kind: "conflict", disk: text("y", "y"), viewing: true });
  });

  // F-T-M4-04-14: an image or binary read again with the same size and type is no change.
  it("an unchanged image is not reloaded", () => {
    const png: FileContent = { kind: "image", mime: "image/png", size: 5 };
    const m = opened(png);
    expect(D.diskChanged(m, "f.txt", { ...png })).toBe(m);
  });
});
