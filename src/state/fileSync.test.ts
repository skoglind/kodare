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

describe("file sync", () => {
  it("a tab with unsaved edits keeps them and enters conflict with the disk version", () => {
    let m = D.edit(opened(), "f.txt", "mine");
    expect(D.discardMine(m, "f.txt")).toBe(m);
    m = D.diskChanged(m, "f.txt", text("theirs", "c"));
    expect(D.currentText(doc(m))).toBe("mine");
    expect(doc(m).sync).toEqual({ kind: "conflict", disk: text("theirs", "c") });
    const discarded = D.discardMine(m, "f.txt");
    expect(D.currentText(doc(discarded))).toBe("theirs");
    expect(D.isDirty(doc(discarded))).toBe(false);
    expect(D.baselineOf(doc(discarded))?.sha256).toBe("c");
    // Overwrite disk with mine = a forced save.
    const overwritten = D.saved(m, "f.txt", "mine", base("d", 4));
    expect(doc(overwritten).sync).toEqual(D.SYNCED);
    expect(D.isDirty(doc(overwritten))).toBe(false);
  });

  it("deleted on disk: the tab keeps its text; the file coming back reloads a clean tab", () => {
    let m = D.diskDeleted(opened(), "f.txt");
    expect(doc(m).sync).toEqual({ kind: "deleted" });
    expect(D.currentText(doc(m))).toBe("one");
    m = D.diskChanged(m, "f.txt", text("one", "a"));
    expect(doc(m).sync).toEqual(D.SYNCED);
    m = D.diskChanged(D.diskDeleted(m, "f.txt"), "f.txt", text("new", "n"));
    expect(doc(m).sync).toEqual({ kind: "reloaded" });
    m = D.saved(D.diskDeleted(m, "f.txt"), "f.txt", "new", base("n"));
    expect(doc(m).sync).toEqual(D.SYNCED);
  });

  it("a conflict ends when the disk returns to the baseline (edits kept) or the edits are undone (disk taken)", () => {
    const conflict = D.diskChanged(D.edit(opened(), "f.txt", "mine"), "f.txt", text("x", "x"));
    const reverted = D.diskChanged(conflict, "f.txt", text("one", "a", "5"));
    expect(doc(reverted).sync).toEqual(D.SYNCED);
    expect(D.currentText(doc(reverted))).toBe("mine");
    const undone = D.edit(conflict, "f.txt", "one");
    expect(doc(undone).sync).toEqual({ kind: "reloaded" });
    expect(D.currentText(doc(undone))).toBe("x");
  });
});
