import { describe, expect, it } from "vitest";
import type { SearchHit } from "../ipc/types";
import { runnable, searchItems, snippetParts } from "./search";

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
