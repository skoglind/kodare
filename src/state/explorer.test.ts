// T-M3-05 — Explorer tree model (AC-M3-10, -14, -34).
import { describe, expect, it } from "vitest";
import type { DirEntry } from "../ipc/types";
import {
  ancestorsOf,
  displayItems,
  displayName,
  pruneExpanded,
  isWithin,
  keyAction,
  movePaths,
  nameProblem,
  parentOf,
  reveal,
  stemSelection,
  toggleExpanded,
  visibleRows,
  type DirState,
} from "./explorer";

const entry = (path: string, kind: DirEntry["kind"], patch: Partial<DirEntry> = {}): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind,
  symlink: false,
  outsideRoot: false,
  broken: false,
  excluded: false,
  ...patch,
});

const loaded = (...entries: DirEntry[]): DirState => ({
  status: "loaded",
  listing: { entries, limited: false },
});

const cache = new Map<string, DirState>([
  [
    "",
    loaded(
      entry("src", "dir"),
      entry("out", "other", { symlink: true, outsideRoot: true }),
      entry("a.md", "file"),
    ),
  ],
  ["src", loaded(entry("src/lib", "dir"), entry("src/main.rs", "file"))],
  ["src/lib", loaded(entry("src/lib/x.rs", "file"))],
]);

const paths = (rows: ReturnType<typeof visibleRows>) => rows.map((r) => r.entry.path);

describe("paths", () => {
  it("derives parents, ancestors and containment from the wire form", () => {
    expect(parentOf("a.md")).toBe("");
    expect(parentOf("src/lib/x.rs")).toBe("src/lib");
    expect(ancestorsOf("src/lib/x.rs")).toEqual(["src", "src/lib"]);
    expect(ancestorsOf("a.md")).toEqual([]);
    expect(isWithin("src/lib/x.rs", "src")).toBe(true);
    expect(isWithin("src", "src")).toBe(true);
    expect(isWithin("srcx/a", "src")).toBe(false);
    expect(isWithin("anything", "")).toBe(true);
  });
});

describe("visibleRows (AC-M3-10, AC-M3-14)", () => {
  it("shows the root's children and the children of expanded directories, with depth", () => {
    expect(paths(visibleRows(cache, new Set()))).toEqual(["src", "out", "a.md"]);
    const rows = visibleRows(cache, new Set(["src", "src/lib"]));
    expect(paths(rows)).toEqual(["src", "src/lib", "src/lib/x.rs", "src/main.rs", "out", "a.md"]);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2, 1, 0, 0]);
  });

  it("keeps nested expansion while a parent is collapsed", () => {
    expect(paths(visibleRows(cache, new Set(["src/lib"])))).toEqual(["src", "out", "a.md"]);
  });

  it("links outside the root are neither usable nor expandable", () => {
    const out = visibleRows(cache, new Set(["out"])).find((r) => r.entry.path === "out")!;
    expect(out.usable).toBe(false);
    expect(out.expandable).toBe(false);
    expect(out.expanded).toBe(false);
  });

  it("shows nothing below a directory that is still loading", () => {
    const c = new Map(cache).set("src", { status: "loading" });
    expect(paths(visibleRows(c, new Set(["src"])))).toEqual(["src", "out", "a.md"]);
  });
});

describe("expansion", () => {
  it("toggles, reveals ancestors and follows renames", () => {
    expect(toggleExpanded(["src"], "src")).toEqual([]);
    expect(toggleExpanded([], "src")).toEqual(["src"]);
    expect(reveal(["src"], "src/lib/x.rs")).toEqual(["src", "src/lib"]);
    expect(reveal([], "a.md")).toEqual([]);
    expect(movePaths(["src", "src/lib", "srcx", "docs"], "src", "code")).toEqual([
      "code",
      "code/lib",
      "srcx",
      "docs",
    ]);
  });
});

describe("keyAction (AC-M3-10)", () => {
  const rows = visibleRows(cache, new Set(["src"]));

  it("moves the selection with Up/Down/Home/End", () => {
    expect(keyAction(rows, null, "ArrowDown")).toEqual({ kind: "select", path: "src" });
    expect(keyAction(rows, "src", "ArrowDown")).toEqual({ kind: "select", path: "src/lib" });
    expect(keyAction(rows, "a.md", "ArrowDown")).toBeNull();
    expect(keyAction(rows, "src/lib", "ArrowUp")).toEqual({ kind: "select", path: "src" });
    expect(keyAction(rows, "src", "ArrowUp")).toBeNull();
    expect(keyAction(rows, "src/main.rs", "Home")).toEqual({ kind: "select", path: "src" });
    expect(keyAction(rows, "src", "End")).toEqual({ kind: "select", path: "a.md" });
  });

  it("PageUp / PageDown move by a page, stopping at the ends (UX-14)", () => {
    expect(keyAction(rows, "src", "PageDown", 2)).toEqual({ kind: "select", path: "src/main.rs" });
    expect(keyAction(rows, "src", "PageDown", 99)).toEqual({ kind: "select", path: "a.md" });
    expect(keyAction(rows, "a.md", "PageUp", 2)).toEqual({ kind: "select", path: "src/main.rs" });
    expect(keyAction(rows, "src/lib", "PageUp", 99)).toEqual({ kind: "select", path: "src" });
    expect(keyAction(rows, null, "PageDown", 2)).toEqual({ kind: "select", path: "src" });
    // A page is at least one row.
    expect(keyAction(rows, "src", "PageDown", 0)).toEqual({ kind: "select", path: "src/lib" });
  });

  it("Right expands, then enters; Left collapses, then goes to the parent", () => {
    expect(keyAction(rows, "src/lib", "ArrowRight")).toEqual({ kind: "expand", path: "src/lib" });
    expect(keyAction(rows, "src", "ArrowRight")).toEqual({ kind: "select", path: "src/lib" });
    expect(keyAction(rows, "src", "ArrowLeft")).toEqual({ kind: "collapse", path: "src" });
    expect(keyAction(rows, "src/main.rs", "ArrowLeft")).toEqual({ kind: "select", path: "src" });
    expect(keyAction(rows, "a.md", "ArrowLeft")).toBeNull();
    expect(keyAction(rows, "a.md", "ArrowRight")).toBeNull();
  });

  it("Enter opens files and toggles directories, never an outside link", () => {
    expect(keyAction(rows, "a.md", "Enter")).toEqual({ kind: "open", path: "a.md" });
    expect(keyAction(rows, "src", "Enter")).toEqual({ kind: "collapse", path: "src" });
    expect(keyAction(rows, "src/lib", "Enter")).toEqual({ kind: "expand", path: "src/lib" });
    expect(keyAction(rows, "out", "Enter")).toBeNull();
  });
});

describe("rename (AC-M3-34)", () => {
  it("selects the stem", () => {
    expect(stemSelection("a.test.ts", false)).toEqual([0, 6]);
    expect(stemSelection(".env", false)).toEqual([0, 4]);
    expect(stemSelection("Makefile", false)).toEqual([0, 8]);
    expect(stemSelection("v1.2", true)).toEqual([0, 4]);
  });

  it("explains unusable names", () => {
    expect(nameProblem("ok.md")).toBeNull();
    expect(nameProblem(" ")).toMatch(/Enter a name/);
    expect(nameProblem("..")).toMatch(/cannot be used/);
    expect(nameProblem("a/b")).toMatch(/\//);
  });
});

describe("displayItems (F-T-M3-05-06/-11)", () => {
  it("puts loading and error messages below their directory and the cut-off notice after its children", () => {
    const c = new Map<string, DirState>(cache)
      .set("src", {
        status: "loaded",
        listing: { entries: [entry("src/a", "file")], limited: true },
      })
      .set("src/lib", { status: "error", message: "denied" });
    const items = displayItems(c, new Set(["src"]));
    expect(items.map((i) => (i.kind === "row" ? i.key : i.kind + ":" + i.text))).toEqual([
      "src",
      "src/a",
      "message:Not all entries are shown.",
      "out",
      "a.md",
    ]);
    const loading = displayItems(
      new Map(cache).set("src", { status: "loading" }),
      new Set(["src"]),
    );
    expect(loading[1]).toMatchObject({ kind: "message", text: "Loading…", depth: 1 });
    const failing = displayItems(
      new Map(cache).set("src", { status: "error", message: "denied" }),
      new Set(["src"]),
    );
    expect(failing[1]).toMatchObject({
      kind: "message",
      error: true,
      text: "Could not list the folder: denied",
    });
  });

  it("numbers rows within their directory", () => {
    const rows = displayItems(cache, new Set()).filter((i) => i.kind === "row");
    expect(rows.map((r) => (r.kind === "row" ? [r.posinset, r.setsize] : null))).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});

describe("pruneExpanded (F-T-M3-05-08)", () => {
  const listing = (entries: DirEntry[], limited = false) => ({ entries, limited });
  it("forgets expanded directories that are gone from their parent, with their subtree", () => {
    const expanded = ["src", "src/lib", "src/lib/deep", "src/keep", "docs"];
    expect(pruneExpanded(expanded, "src", listing([entry("src/keep", "dir")]))).toEqual([
      "src",
      "src/keep",
      "docs",
    ]);
    // Unchanged when nothing is missing; a cut-off listing proves nothing.
    expect(pruneExpanded(expanded, "docs", listing([]))).toBe(expanded);
    expect(pruneExpanded(expanded, "src", listing([], true))).toBe(expanded);
  });
});

describe("displayName (F-T-M3-05-16)", () => {
  it("makes control and direction characters visible", () => {
    expect(displayName("x\u202Egnp.sh")).toBe("x\ufffdgnp.sh");
    expect(displayName("a\tb")).toBe("a\ufffdb");
    expect(displayName("åäö.md")).toBe("åäö.md");
  });
});
