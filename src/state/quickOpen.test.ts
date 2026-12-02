import { describe, expect, it } from "vitest";
import { relativeCost } from "../test/timing";
import { filterFiles, parseQuery, prepare, QUICK_OPEN_MAX, touchRecent } from "./quickOpen";
import { deepPaths, linearScan, shortPaths } from "./quickOpen.testkit";

// ≥ 30 paths (AC-M3-41).
const FIXTURE = [
  "README.md",
  "package.json",
  "Cargo.toml",
  "src/main.ts",
  "src/main.rs",
  "src/App.tsx",
  "src/bootstrap.ts",
  "src/state/documents.ts",
  "src/state/documentsStore.ts",
  "src/state/explorer.ts",
  "src/state/quickOpen.ts",
  "src/state/search.ts",
  "src/ui/documents/DocumentView.tsx",
  "src/ui/documents/DocumentsPanel.tsx",
  "src/ui/documents/CodeView.tsx",
  "src/ui/explorer/ExplorerTree.tsx",
  "src/ui/explorer/ExplorerPanel.tsx",
  "src/ui/explorer/icons.ts",
  "src/ipc/commands.ts",
  "src/ipc/types.ts",
  "src-tauri/src/lib.rs",
  "src-tauri/src/main.rs",
  "src-tauri/src/fs/read.rs",
  "src-tauri/src/fs/list.rs",
  "src-tauri/src/search/mod.rs",
  "docs/main/overview.md",
  "docs/guide.md",
  "workspace/decisions-for-review.md",
  "workspace/planning/roadmap.md",
  "e2e/specs/m3.e2e.ts",
  "tests/config.test.ts",
  "vite.config.ts",
];
const list = prepare(FIXTURE);
const paths = (q: string, recents: string[] = []) =>
  filterFiles(list, q, recents).map((i) => i.path);

describe("quick open matching (AC-M3-41)", () => {
  it("excludes paths the query is not a subsequence of", () => {
    expect(paths("zzz")).toEqual([]);
    expect(paths("qopn")).toEqual(["src/state/quickOpen.ts"]);
    for (const p of paths("doc")) expect(p.toLowerCase()).toMatch(/d.*o.*c/);
  });

  it("a file-name match ranks above a directory-only match", () => {
    const r = paths("main");
    // docs/main/overview.md matches only in a directory.
    expect(r.indexOf("docs/main/overview.md")).toBeGreaterThan(r.indexOf("src/main.rs"));
    expect(r.indexOf("docs/main/overview.md")).toBeGreaterThan(r.indexOf("src-tauri/src/main.rs"));
  });

  it("consecutive and segment-start matches rank higher", () => {
    // "dv" at word starts (DocumentView) beats scattered letters.
    expect(paths("dv")[0]).toBe("src/ui/documents/DocumentView.tsx");
    // A run ("store") beats the same letters spread out.
    expect(paths("store")[0]).toBe("src/state/documentsStore.ts");
    expect(paths("rdm")[0]).toBe("README.md");
  });

  it("uses the best occurrence, not the first one (F-T-M3-12-01)", () => {
    const l = prepare([
      "src/contest.ts",
      "src/contest.test.ts",
      "inspector.ts",
      "inspector.spec.ts",
      "re_index.ts",
      "src/a_xb_ab.ts",
    ]);
    const top = (q: string) => filterFiles(l, q)[0]!;
    expect(top("test").path).toBe("src/contest.test.ts");
    expect(top("test").positions).toEqual([12, 13, 14, 15]);
    expect(top("spec").path).toBe("inspector.spec.ts");
    const index = filterFiles(l, "index").find((i) => i.path === "re_index.ts")!;
    expect(index.positions).toEqual([3, 4, 5, 6, 7]);
    const ab = filterFiles(l, "ab").find((i) => i.path === "src/a_xb_ab.ts")!;
    expect(ab.positions).toEqual([9, 10]);
  });

  it("any file-name match ranks above a directory-only match (F-T-M3-12-02)", () => {
    const l = prepare(["abc/z.ts", "y/xaxxbxxc.ts"]);
    expect(filterFiles(l, "abc").map((i) => i.path)).toEqual(["y/xaxxbxxc.ts", "abc/z.ts"]);
  });

  it("characters whose lower case is longer keep positions in place (F-T-M3-12-04)", () => {
    const l = prepare(["İstanbul/ab.ts", "İİ/data.ts", "x/data.ts"]);
    expect(filterFiles(l, "ab")[0]!.positions).toEqual([9, 10]);
    const data = filterFiles(l, "data");
    expect(data.find((i) => i.path === "İİ/data.ts")!.positions).toEqual([3, 4, 5, 6]);
  });

  it("a recently opened file ranks above an equal non-recent one", () => {
    expect(paths("main.rs").slice(0, 2)).toEqual(["src/main.rs", "src-tauri/src/main.rs"]);
    expect(paths("main.rs", ["src-tauri/src/main.rs"]).slice(0, 2)).toEqual([
      "src-tauri/src/main.rs",
      "src/main.rs",
    ]);
  });

  it("highlighted positions are the matched characters", () => {
    for (const q of ["main", "dv", "srcmain", "qopn", "e2e"]) {
      for (const item of filterFiles(list, q)) {
        expect(item.positions).toHaveLength(q.length);
        expect(item.positions.map((p) => item.path[p]!.toLowerCase()).join("")).toBe(q);
        expect([...item.positions].sort((a, b) => a - b)).toEqual(item.positions);
      }
    }
  });

  it("results carry their list index, so equal display names stay apart (F-T-M3-12-10)", () => {
    const l = prepare(["a\ufffd.txt", "a\ufffd.txt"]);
    expect(
      filterFiles(l, "a")
        .map((i) => i.index)
        .sort(),
    ).toEqual([0, 1]);
  });

  it("an empty query lists recently opened files first", () => {
    const r = paths("", ["src/state/search.ts", "gone.md", "README.md"]);
    expect(r.slice(0, 3)).toEqual(["src/state/search.ts", "README.md", "package.json"]);
    expect(r).toHaveLength(FIXTURE.length);
  });

  // The 50 ms budget itself (AC-M3-41) is quickOpen.perf.test.ts (`npm run test:perf`): here, among parallel test
  // files on a possibly busy machine, a wall-clock budget failed now and then (52-1030 ms, T-INV-70). The gate checks
  // the scale instead: 50 000 paths cost a small multiple of one plain pass over them (measured about 1.6-2x), and a
  // query with a character no path holds costs next to nothing (the character mask). Both ratios hold under load;
  // work per path growing again (F-T-M3-12-03: the best alignment for every path) moves them.
  // A generous timeout: the runs take a few seconds on a busy machine, and only their ratio is the check.
  it(
    "filters 50 000 deep paths at the cost of about one pass over them (F-T-M3-12-03)",
    { timeout: 60_000 },
    () => {
      const deep = deepPaths();
      for (const q of ["commonjsjs", "babelfile"]) {
        expect(filterFiles(deep, q), q).toHaveLength(QUICK_OPEN_MAX);
        const cost = relativeCost(
          () => filterFiles(deep, q),
          () => linearScan(deep, q),
        );
        expect(cost, q).toBeLessThan(6);
      }
      expect(filterFiles(deep, "zzz")).toEqual([]);
      const cost = relativeCost(
        () => filterFiles(deep, "zzz"),
        () => linearScan(deep, "zzz"),
      );
      expect(cost, "rejected by the character mask").toBeLessThan(0.25);
    },
  );

  it(
    "filters 50 000 short paths at the cost of about one pass over them",
    { timeout: 60_000 },
    () => {
      const short = shortPaths();
      expect(filterFiles(short, "mod5file").length).toBeGreaterThan(0);
      const cost = relativeCost(
        () => filterFiles(short, "mod5file"),
        () => linearScan(short, "mod5file"),
      );
      expect(cost).toBeLessThan(6);
    },
  );
});

describe("quick open queries and recents (AC-M3-42)", () => {
  it("parses name:line", () => {
    expect(parseQuery("main.rs:42")).toEqual({ query: "main.rs", line: 42 });
    expect(parseQuery(" main.rs:0 ")).toEqual({ query: "main.rs", line: 1 });
    expect(parseQuery("main.rs:")).toEqual({ query: "main.rs:", line: null });
    expect(parseQuery(":42")).toEqual({ query: ":42", line: null });
    expect(parseQuery("a:b")).toEqual({ query: "a:b", line: null });
    // Compiler and grep output, spaces (F-T-M3-12-12).
    expect(parseQuery("foo.ts:12:3")).toEqual({ query: "foo.ts", line: 12 });
    expect(parseQuery("foo.ts: 12")).toEqual({ query: "foo.ts", line: 12 });
    expect(parseQuery("foo.ts :12")).toEqual({ query: "foo.ts", line: 12 });
  });

  it("keeps at most 50 recents, most recent first", () => {
    let r: string[] = [];
    for (let i = 0; i < 60; i++) r = touchRecent(r, `f${i}`);
    r = touchRecent(r, "f55");
    expect(r).toHaveLength(50);
    expect(r.slice(0, 2)).toEqual(["f55", "f59"]);
  });
});
