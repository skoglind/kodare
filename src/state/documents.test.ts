import { describe, expect, it } from "vitest";
import type { Baseline, FileContent } from "../ipc/types";
import * as D from "./documents";

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "aa" };
const text = (t: string): FileContent => ({
  kind: "text",
  text: t,
  editable: true,
  baseline: base,
});
const doc = (m: D.DocumentsModel, id: string) => m.docs.find((d) => d.id === id)!;

describe("late reads, ids and titles", () => {
  it("a read fills only the tab still waiting for it, also after a rename", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.txt", { token: 1 });
    m = D.pathMoved(m, "a.txt", "b.txt");
    m = D.loaded(m, 1, text("one"));
    expect(doc(m, "b.txt").load).toMatchObject({ status: "loaded" });
    // Closed and reopened: the first read's late result is ignored.
    let n = D.openFile(D.EMPTY_DOCUMENTS, "a.txt", { token: 1 });
    n = D.openFile(D.close(n, "a.txt"), "a.txt", { token: 2 });
    n = D.loaded(n, 1, text("stale"));
    expect(doc(n, "a.txt").load.status).toBe("loading");
    n = D.edit(D.loaded(n, 2, text("fresh")), "a.txt", "fresh!");
    expect(D.loaded(n, 2, text("again"))).toBe(n); // no second fill under an edit
    expect(
      D.loadFailed(D.openFile(D.EMPTY_DOCUMENTS, "x", { token: 3 }), 3, "gone").docs[0]!.load,
    ).toEqual({
      status: "error",
      message: "gone",
    });
  });
});
