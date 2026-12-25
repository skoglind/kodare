// Fixed pseudo-random sequences: after every step all ids are unique, and no unsaved text is gone
// unless the step took it away on purpose.
import { describe, expect, it } from "vitest";
import type { Baseline } from "../ipc/types";
import * as D from "./documents";

const PATHS = ["a.txt", "b.txt", "c.txt", "d.txt"];
const base: Baseline = { mtimeNs: "1", size: 1, sha256: "h" };
const SEEDS = 300;
const STEPS = 40;

/** mulberry32: the same sequence every run. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dirtyTexts = (m: D.DocumentsModel) => m.docs.filter(D.isDirty).map(D.currentText);

function handedOver(path: string, text: string): D.Doc {
  let m = D.openFile(D.EMPTY_DOCUMENTS, path, { token: 1 });
  m = D.loaded(m, 1, { kind: "text", text: "disk", editable: true, baseline: base });
  m = D.edit(m, m.docs[0]!.id, text);
  return JSON.parse(JSON.stringify(m.docs[0])) as D.Doc;
}

function run(seed: number, ontoDeleted: boolean): string | null {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  let m = D.EMPTY_DOCUMENTS;
  let token = 1;
  let n = 0;
  for (let step = 0; step < STEPS; step++) {
    const before = m;
    const held = new Set(dirtyTexts(before));
    const target = before.docs.length > 0 ? pick(before.docs) : undefined;
    const text = `text-${seed}-${n++}`;
    const op = pick([
      "open",
      "open",
      "edit",
      "edit",
      "rename",
      "delete",
      "saveAs",
      "adopt",
      "close",
      "untitled",
    ]);
    /** The texts this step may take away: the target tab's own. */
    const own = target && D.isDirty(target) ? [D.currentText(target)] : [];
    if (op === "open") {
      const path = pick(PATHS);
      m = D.openFile(m, path, { token });
      m = D.loaded(m, token++, { kind: "text", text: "disk", editable: true, baseline: base });
    } else if (op === "untitled") m = D.newUntitled(m);
    else if (op === "edit" && target) m = D.edit(m, target.id, text);
    else if (op === "delete" && target?.path) m = D.diskDeleted(m, target.id);
    else if (op === "rename" && target?.path) {
      const to = pick(PATHS);
      const taken = m.docs.some((d) => d.id !== target.id && D.isFileAt(d, to));
      // The Explorer allows a name that is free on disk: a tab whose file was deleted does not hold
      // it.
      const free =
        !taken ||
        (ontoDeleted && m.docs.some((d) => D.isFileAt(d, to) && d.sync.kind === "deleted"));
      if (free && to !== target.path) m = D.pathMoved(m, target.path, to);
    } else if (op === "saveAs" && target) {
      const to = pick(PATHS);
      if (!D.dirtyTabAt(m, to, target.id))
        m = D.bind(m, target.id, to, D.currentText(target), base);
    } else if (op === "adopt") {
      const doc = handedOver(pick(PATHS), text);
      // As the store does: unsaved work here is never replaced.
      const same = m.docs.find((d) => d.id === doc.id);
      if (same && D.holdsUnsaved(same)) {
        m = D.newUntitled(m);
        m = D.edit(m, m.activeId!, text);
      } else m = D.adopt(m, doc, token++);
    } else if (op === "close" && target) m = D.close(m, target.id);
    const ids = m.docs.map((d) => d.id);
    if (new Set(ids).size !== ids.length)
      return `seed ${seed} step ${step} (${op}): ids ${ids.join(",")}`;
    if (m.activeId !== null && !ids.includes(m.activeId))
      return `seed ${seed} step ${step} (${op}): active id gone`;
    const now = new Set(dirtyTexts(m));
    for (const t of held)
      if (!now.has(t) && !own.includes(t))
        return `seed ${seed} step ${step} (${op}): "${t}" is gone`;
    // Editing a tab through its id must reach that tab only.
    if (
      op === "edit" &&
      target &&
      m.docs.filter((d) => d.id === target.id && D.currentText(d) === text).length > 1
    )
      return `seed ${seed} step ${step} (edit): one edit reached two tabs`;
  }
  return null;
}

const failures = (ontoDeleted: boolean) =>
  Array.from({ length: SEEDS }, (_, i) => run(i + 1, ontoDeleted)).filter((f) => f !== null);

describe("the document model under fixed random sequences", () => {
  it("keeps ids unique and unsaved text through open, edit, rename, delete, save as, adopt and close", () => {
    expect(failures(false)).toEqual([]);
  });

  it("also when a rename takes the name of an open tab whose file is deleted", () => {
    expect(failures(true)).toEqual([]);
  });
});
