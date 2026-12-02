import { describe, expect, it } from "vitest";
import type { SearchHit } from "../ipc/types";
import {
  hitInLine,
  mergeUnsaved,
  queryRegExp,
  runnable,
  searchItems,
  searchUnsaved,
  snippetParts,
} from "./search";

const hit = (path: string, line: number, extra: Partial<SearchHit> = {}): SearchHit => ({
  path,
  line,
  column: [0, 1],
  snippet: "x",
  highlights: [[0, 1]],
  cutStart: false,
  cutEnd: false,
  ...extra,
});

describe("search mode (AC-M3-38)", () => {
  it("filters the tree to folders with hits, one row per hit, in the tree's order", () => {
    const items = searchItems([
      hit("src/b.ts", 9),
      hit("README.md", 3),
      hit("src/b.ts", 2),
      hit("src/Lib/a.rs", 1),
      hit("src/a.ts", 5),
      hit("docs/x.md", 1),
    ]);
    expect(
      items.map((i) =>
        i.kind === "dir"
          ? `${"  ".repeat(i.depth)}${i.name}/`
          : `${"  ".repeat(i.depth)}${i.name}:${i.hit.line}`,
      ),
    ).toEqual([
      "docs/",
      "  x.md:1",
      "src/",
      "  Lib/",
      "    a.rs:1",
      "  a.ts:5",
      "  b.ts:2",
      "  b.ts:9",
      "README.md:3",
    ]);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it("shows non-UTF-8 names decoded like the tree", () => {
    const items = searchItems([hit("\u00006869/a.txt", 1)]);
    expect(items[0]).toMatchObject({ kind: "dir", name: "hi", path: "\u00006869" });
  });

  it("splits a snippet into highlighted parts with ellipses where the line was cut", () => {
    expect(
      snippetParts(
        hit("a", 1, {
          snippet: "foo bar foo",
          highlights: [
            [8, 11],
            [0, 3],
          ],
          cutStart: true,
          cutEnd: true,
        }),
      ),
    ).toEqual([
      { text: "…", match: false },
      { text: "foo", match: true },
      { text: " bar ", match: false },
      { text: "foo", match: true },
      { text: "…", match: false },
    ]);
    expect(snippetParts(hit("a", 1, { snippet: "abc", highlights: [] }))).toEqual([
      { text: "abc", match: false },
    ]);
  });

  it("runs only with at least 2 characters", () => {
    expect(runnable("a")).toBe(false);
    expect(runnable(" a ")).toBe(false);
    expect(runnable("ab")).toBe(true);
  });
});

// T-INV-65, DOC-29: the unsaved text of open documents is searched with the backend's rules (`search::hit_in_line`,
// the same cases as src-tauri/tests/search.rs).
describe("unsaved text (T-INV-65, DOC-29)", () => {
  const re = (q: string) => queryRegExp(q)!;

  it("builds the backend's matcher: literal but * and ?, case-insensitive, never an empty match", () => {
    expect(re("a.b").test("A.B")).toBe(true);
    expect(re("a.b").test("axb")).toBe(false);
    expect(re("f(x)-[y]").test("call F(X)-[Y] here")).toBe(true);
    expect(re("a*d").exec("xabcd")![0]).toBe("abcd");
    expect(re("a?c").test("abc")).toBe(true);
    expect(re("a*c").test("a\nc")).toBe(false);
    expect(queryRegExp("**")).toBeNull();
  });

  it("hits carry UTF-16 columns and a centred snippet with every match highlighted", () => {
    const hit = hitInLine(re("foo"), "a.txt", 2, "å😀 foo bar FOO")!;
    expect(hit).toMatchObject({
      path: "a.txt",
      line: 3,
      column: [4, 7],
      snippet: "å😀 foo bar FOO",
      highlights: [
        [4, 7],
        [12, 15],
      ],
      cutStart: false,
      cutEnd: false,
    });
    const long = hitInLine(re("needle"), "a", 0, `${"x".repeat(500)}needle${"y".repeat(500)}`)!;
    expect([...long.snippet].length).toBe(200);
    expect(long.cutStart && long.cutEnd).toBe(true);
    const at = long.snippet.indexOf("needle");
    expect(at).toBeGreaterThanOrEqual(95);
    expect(at).toBeLessThanOrEqual(100);
    expect(long.highlights).toEqual([[at, at + 6]]);
    const start = hitInLine(re("needle"), "a", 0, `needle${"z".repeat(500)}`)!;
    expect(start.snippet.startsWith("needle") && !start.cutStart && start.cutEnd).toBe(true);
    const end = hitInLine(re("needle"), "a", 0, `${"x".repeat(500)}needle`)!;
    expect(end.snippet.endsWith("needle") && end.cutStart && !end.cutEnd).toBe(true);
    expect([...end.snippet].length).toBe(200);
    // Characters outside the BMP count as one character, two UTF-16 units.
    const wide = hitInLine(re("needle"), "a", 0, `${"😀".repeat(300)}needle`)!;
    expect([...wide.snippet].length).toBe(200);
    expect(wide.column).toEqual([600, 606]);
    // A match longer than the snippet: its first 200 characters.
    const huge = hitInLine(re("a*d"), "a", 0, `ab${"-".repeat(400)}cd`)!;
    expect([...huge.snippet].length).toBe(200);
    expect(huge.snippet.startsWith("ab") && !huge.cutStart && huge.cutEnd).toBe(true);
    expect(huge.column).toEqual([0, 404]);
    expect(hitInLine(re("foo"), "a", 0, "nothing")).toBeNull();
  });

  it("searches each document's lines (CodeMirror's breaks), one hit per line, up to the limit", () => {
    const found = searchUnsaved("todo", [
      { path: "a.txt", text: "TODO todo\r\nnone\rtodo\nlast todo" },
      { path: "b.txt", text: "nothing here" },
    ]);
    expect(found.get("a.txt")!.map((h) => [h.line, h.snippet])).toEqual([
      [1, "TODO todo"],
      [3, "todo"],
      [4, "last todo"],
    ]);
    // A document without a hit is listed too: its file's disk hits are stale.
    expect(found.get("b.txt")).toEqual([]);
    const capped = searchUnsaved(
      "x",
      [
        { path: "a", text: "x\nx\nx" },
        { path: "b", text: "x" },
      ],
      2,
    );
    expect(capped.get("a")).toHaveLength(2);
    expect(capped.get("b")).toEqual([]);
  });

  it("the hits of a file open with unsaved changes replace its disk hits", () => {
    const disk = [hit("a.txt", 1), hit("a.txt", 7), hit("b.txt", 2)];
    expect(mergeUnsaved(disk, new Map())).toBe(disk);
    const merged = mergeUnsaved(
      disk,
      new Map([
        ["a.txt", [hit("a.txt", 3)]],
        ["c.txt", []],
      ]),
    );
    expect(merged.map((h) => `${h.path}:${h.line}`)).toEqual(["b.txt:2", "a.txt:3"]);
  });
});
