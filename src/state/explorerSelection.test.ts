// T-INV-60 — Explorer multi-selection and type-ahead (UX-14).
import { describe, expect, it } from "vitest";
import {
  extendTo,
  isMulti,
  isSelected,
  moveFocus,
  NO_SELECTION,
  pruneSelection,
  selectAll,
  selectMany,
  selectOnly,
  toggleSelected,
  topLevel,
  typeAheadMatch,
} from "./explorerSelection";

const ORDER = ["src", "src/lib", "src/lib/x.rs", "src/main.rs", "a.md", "b.md"];

describe("selection", () => {
  it("a plain click or arrow selects one row, which is the focus and the anchor", () => {
    expect(selectOnly("a.md")).toEqual({ focus: "a.md", anchor: "a.md", paths: ["a.md"] });
    expect(selectOnly(null)).toBe(NO_SELECTION);
    expect(selectMany(["a.md", "b.md"])).toEqual({
      focus: "a.md",
      anchor: "a.md",
      paths: ["a.md", "b.md"],
    });
    expect(selectMany([])).toBe(NO_SELECTION);
  });

  it("Ctrl+click toggles a row in and out; the focus and anchor follow it", () => {
    let s = toggleSelected(selectOnly("src"), "a.md");
    expect(s).toEqual({ focus: "a.md", anchor: "a.md", paths: ["src", "a.md"] });
    expect(isMulti(s)).toBe(true);
    s = toggleSelected(s, "src");
    expect(s).toEqual({ focus: "src", anchor: "src", paths: ["a.md"] });
    expect(isSelected(s, "src")).toBe(false);
    expect(isMulti(s)).toBe(false);
  });

  it("Shift selects the range from the anchor in the shown order, either way; the anchor stays", () => {
    const down = extendTo(selectOnly("src/lib"), ORDER, "a.md");
    expect(down).toEqual({
      focus: "a.md",
      anchor: "src/lib",
      paths: ["src/lib", "src/lib/x.rs", "src/main.rs", "a.md"],
    });
    // A second Shift+click replaces the range, from the same anchor.
    expect(extendTo(down, ORDER, "src").paths).toEqual(["src", "src/lib"]);
    // No anchor, or one no longer shown: the row alone.
    expect(extendTo(NO_SELECTION, ORDER, "b.md")).toEqual(selectOnly("b.md"));
    expect(extendTo(selectOnly("gone"), ORDER, "b.md")).toEqual(selectOnly("b.md"));
    // A target not shown changes nothing.
    const s = selectOnly("a.md");
    expect(extendTo(s, ORDER, "gone")).toBe(s);
  });

  it("Ctrl+arrows move the focus only; Ctrl+A selects every shown row", () => {
    const s = moveFocus(selectOnly("src"), "a.md");
    expect(s).toEqual({ focus: "a.md", anchor: "src", paths: ["src"] });
    expect(selectAll(s, ORDER)).toEqual({ focus: "a.md", anchor: "a.md", paths: ORDER });
    expect(selectAll(NO_SELECTION, ORDER).focus).toBe("src");
    expect(selectAll(NO_SELECTION, [])).toBe(NO_SELECTION);
  });

  it("forgets rows no longer shown; unchanged gives the same object", () => {
    const s = { focus: "src/lib/x.rs", anchor: "src", paths: ["src", "src/lib/x.rs", "a.md"] };
    const shown = new Set(["src", "a.md", "b.md"]);
    expect(pruneSelection(s, shown)).toEqual({
      focus: null,
      anchor: "src",
      paths: ["src", "a.md"],
    });
    const kept = selectOnly("a.md");
    expect(pruneSelection(kept, shown)).toBe(kept);
  });

  it("an operation acts on the top-level selected entries, in the shown order", () => {
    expect(topLevel(["a.md", "src/lib/x.rs", "src"], ORDER)).toEqual(["src", "a.md"]);
    expect(topLevel(["b.md", "src/main.rs"], ORDER)).toEqual(["src/main.rs", "b.md"]);
    // "srcx" is not inside "src".
    expect(topLevel(["src", "srcx"], ["src", "srcx"])).toEqual(["src", "srcx"]);
  });
});

describe("type-ahead (UX-14)", () => {
  const rows = [
    { path: "src", name: "src" },
    { path: "main.rs", name: "main.rs" },
    { path: "Makefile", name: "Makefile" },
    { path: "map.ts", name: "map.ts" },
    { path: "README.md", name: "README.md" },
  ];

  it("goes to the next name starting with the typed text, ignoring case, wrapping", () => {
    expect(typeAheadMatch(rows, null, "r")).toBe("README.md");
    expect(typeAheadMatch(rows, "README.md", "s")).toBe("src");
    expect(typeAheadMatch(rows, "src", "MA")).toBe("main.rs");
    expect(typeAheadMatch(rows, "src", "x")).toBeNull();
    expect(typeAheadMatch(rows, "src", "")).toBeNull();
    expect(typeAheadMatch([], null, "a")).toBeNull();
  });

  it("one character, or the same one repeated, steps through the names starting with it", () => {
    expect(typeAheadMatch(rows, "main.rs", "m")).toBe("Makefile");
    expect(typeAheadMatch(rows, "Makefile", "mm")).toBe("map.ts");
    expect(typeAheadMatch(rows, "map.ts", "mmm")).toBe("main.rs");
  });

  it("a longer text stays on the focused row while it still matches", () => {
    expect(typeAheadMatch(rows, "main.rs", "ma")).toBe("main.rs");
    expect(typeAheadMatch(rows, "main.rs", "map")).toBe("map.ts");
  });
});
