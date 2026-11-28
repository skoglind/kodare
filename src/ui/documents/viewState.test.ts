// T-M9-00 (F-M4-A-03, F-M4-Q-04): the per-project, per-tab view-state registry.
import { describe, expect, it } from "vitest";
import * as D from "../../state/documents";
import { EMPTY_DOCUMENTS } from "../../state/documents";
import type { EditorCache } from "./CodeView";
import {
  forgetViews,
  pruneEditors,
  pruneViews,
  resetPageRuns,
  tabView,
  variantKey,
  viewsOf,
} from "./viewState";

const two = () => {
  let m = D.openFile(EMPTY_DOCUMENTS, "a.js");
  m = D.openFile(m, "b.log");
  return m.docs;
};
const entry = {} as EditorCache extends Map<string, infer V> ? V : never;

describe("view-state registry", () => {
  it("prunes every variant of a closed tab, and a disk version once its conflict is over", () => {
    const [a, b] = two() as [D.Doc, D.Doc];
    const cache: EditorCache = new Map();
    for (const v of ["text", "disk", "log", "formatted"] as const) {
      cache.set(variantKey(a, v), entry);
      cache.set(variantKey(b, v), entry);
    }
    pruneEditors(cache, [a]);
    // b is gone; a has no conflict, so its disk version goes too.
    expect([...cache.keys()].sort()).toEqual(
      [variantKey(a, "text"), variantKey(a, "log"), variantKey(a, "formatted")].sort(),
    );
  });

  it("keeps a tab's view state while it is open, by its uid (a rename keeps it)", () => {
    const [a, b] = two() as [D.Doc, D.Doc];
    tabView("vs1", D.editorKey(a)).pdf = { zoom: 2, at: 3.5 };
    tabView("vs1", D.editorKey(b)).asWritten = true;
    const renamed = D.pathMoved({ docs: [a, b], activeId: a.id }, "a.js", "c.js").docs;
    pruneViews("vs1", renamed);
    expect(tabView("vs1", D.editorKey(renamed[0]!)).pdf).toEqual({ zoom: 2, at: 3.5 });
    pruneViews("vs1", [renamed[0]!]);
    expect(tabView("vs1", D.editorKey(b)).asWritten).toBeUndefined();
  });

  it("forgets a closed project as a whole: editor states, tabs, page token, held pages", () => {
    const [a] = two() as [D.Doc];
    const views = viewsOf("vs2");
    views.editors.set(D.editorKey(a), entry);
    views.pageToken = Promise.resolve("t");
    views.heldPages.add("x.html");
    tabView("vs2", D.editorKey(a)).formattedScroll = 10;
    forgetViews("vs2");
    const fresh = viewsOf("vs2");
    expect(fresh).not.toBe(views);
    expect(fresh.editors.size + fresh.tabs.size + fresh.heldPages.size).toBe(0);
    expect(fresh.pageToken).toBeNull();
  });
});

describe("sameTabSet (F-M4-Q-05)", () => {
  it("ignores edits and scrolls; sees opened, closed, moved tabs and conflicts", () => {
    const m = { docs: two(), activeId: null };
    const [a] = m.docs as [D.Doc];
    expect(D.sameTabSet(m.docs, D.edit(m, a.id, "x").docs)).toBe(true);
    expect(
      D.sameTabSet(
        m.docs,
        m.docs.map((d) => ({ ...d, scrollTop: 9 })),
      ),
    ).toBe(true);
    expect(D.sameTabSet(m.docs, m.docs.slice(1))).toBe(false);
    expect(D.sameTabSet(m.docs, D.pathMoved(m, "a.js", "z.js").docs)).toBe(false);
    expect(D.sameTabSet(m.docs, [...m.docs].reverse())).toBe(false);
    const conflict = m.docs.map((d, i) =>
      i === 0 ? ({ ...d, sync: { kind: "conflict" } } as unknown as D.Doc) : d,
    );
    expect(D.sameTabSet(m.docs, conflict)).toBe(false);
  });
});

describe("resetPageRuns (D-135)", () => {
  it("forgets every Run page click of the project, and only of that project", () => {
    tabView("trust-a", "t1").pageRun = "x=1:1";
    tabView("trust-a", "t2").pageChanged = true;
    tabView("trust-b", "t1").pageRun = "y=1:1";
    resetPageRuns("trust-a");
    expect(tabView("trust-a", "t1").pageRun).toBeUndefined();
    expect(tabView("trust-a", "t2").pageChanged).toBe(false);
    expect(tabView("trust-b", "t1").pageRun).toBe("y=1:1");
    resetPageRuns("unknown");
  });
});
