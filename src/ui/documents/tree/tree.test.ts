import { describe, expect, it } from "vitest";
import { colorsIn, parseCss } from "./css";
import {
  containerIds,
  copyValue,
  defaultTreeState,
  setOpen,
  sizeHint,
  toggled,
  visibleRows,
  type Tree,
  type TreeState,
} from "./model";
import { hasTree } from "../../../state/documents";
import { restorableTreeState } from "../../../state/restore";
import { parseStructured, treeFormatOf, type ParseResult } from "./parse";

const ok = (r: ParseResult): Tree => {
  if (!r.ok) throw new Error(`parse failed: line ${r.line}: ${r.message}`);
  return r.tree;
};
const ids = (tree: Tree, state: TreeState, filter = "") =>
  visibleRows(tree, state, filter).map((r) => r.path);
const closed: TreeState = { all: false, flip: [], top: 0 };
const open: TreeState = { all: true, flip: [], top: 0 };

describe("tree formats (REQ-DOC-19, -21)", () => {
  it("chooses the format by extension", () => {
    expect(
      [
        "a.json",
        "b.JSONC",
        "c.geojson",
        "d.jsonl",
        "e.ndjson",
        "f.yml",
        "g.yaml",
        "h.toml",
        "i.css",
        "j.ipynb",
        "k.txt",
      ].map(treeFormatOf),
    ).toEqual([
      "json",
      "jsonc",
      "json",
      "jsonl",
      "jsonl",
      "yaml",
      "yaml",
      "toml",
      "css",
      null,
      null,
    ]);
    // The documents model offers the Tree mode for the same names.
    for (const n of [
      "a.json",
      "b.jsonc",
      "c.geojson",
      "x.webmanifest",
      "d.jsonl",
      "e.ndjson",
      "f.yml",
      "g.yaml",
      "h.toml",
      "i.css",
      "j.ipynb",
      "k.txt",
      "l.json.bak",
    ])
      expect(hasTree(n)).toBe(treeFormatOf(n) !== null);
  });
});

describe("JSON", () => {
  const src =
    '{\n  "a": {\n    "b": [1, 2, {"c": true}]\n  },\n  "odd key": null,\n  "big": 12345678901234567890\n}\n';

  it("gives keys, typed values, sizes and lines", () => {
    const tree = ok(parseStructured("x.json", src));
    const rows = visibleRows(tree, open, "");
    expect(
      rows.map((r) => [
        r.path,
        r.node.type,
        r.node.value ?? sizeHint(r.node),
        r.node.line,
        r.level,
      ]),
    ).toEqual([
      ["a", "object", "{1}", 2, 1],
      ["a.b", "array", "[3]", 3, 2],
      ["a.b[0]", "number", "1", 3, 3],
      ["a.b[1]", "number", "2", 3, 3],
      ["a.b[2]", "object", "{1}", 3, 3],
      ["a.b[2].c", "boolean", "true", 3, 4],
      ['["odd key"]', "null", "null", 5, 1],
      ["big", "number", "12345678901234567890", 6, 1],
    ]);
  });

  it("collapses and expands per node and all at once", () => {
    const tree = ok(parseStructured("x.json", src));
    // Opens fully expanded (D-064), data and CSS alike.
    expect(ids(tree, defaultTreeState("data"))).toEqual(ids(tree, open));
    expect(defaultTreeState("css").all).toBe(true);
    expect(ids(tree, closed)).toEqual(["a", '["odd key"]', "big"]);
    const one = toggled(closed, "a");
    expect(ids(tree, one)).toEqual(["a", "a.b", '["odd key"]', "big"]);
    expect(ids(tree, setOpen(open, "a.b", false))).toEqual(["a", "a.b", '["odd key"]', "big"]);
    expect(containerIds(tree)).toEqual(["a", "a.b", "a.b[2]"]);
  });

  it("filters by key or value, keeping parents (and a match's subtree as it is)", () => {
    const tree = ok(parseStructured("x.json", src));
    const rows = visibleRows(tree, closed, "C");
    expect(rows.map((r) => [r.path, r.match, r.expanded])).toEqual([
      ["a", false, true],
      ["a.b", false, true],
      ["a.b[2]", false, true],
      ["a.b[2].c", true, false],
    ]);
    expect(ids(tree, closed, "null")).toEqual(['["odd key"]']);
    expect(ids(tree, closed, "zzz")).toEqual([]);
  });

  it("copies a value as text and a container as JSON with the numbers as written", () => {
    const tree = ok(parseStructured("x.json", src));
    const rows = visibleRows(tree, open, "");
    const by = (id: string) => rows.find((r) => r.path === id)!.node;
    expect(copyValue(by("big"), "data", src)).toBe("12345678901234567890");
    expect(copyValue(by("a.b"), "data", src)).toBe('[\n  1,\n  2,\n  {\n    "c": true\n  }\n]');
  });

  it("names the line of an error", () => {
    expect(parseStructured("x.json", '{\n  "a": 1,\n  "b" 2\n}')).toMatchObject({
      ok: false,
      line: 3,
    });
    expect(parseStructured("x.json", '{\n  "a": [1,\n')).toMatchObject({ ok: false, line: 3 });
    expect(parseStructured("x.json", "")).toMatchObject({ ok: false, line: 1 });
    // Trailing commas and comments: JSONC (also read so in a .json file that is not strict JSON, F-T-M4-11-05).
    expect(parseStructured("x.json", '{"a": 1,}')).toMatchObject({ ok: true });
    expect(
      ok(parseStructured("x.jsonc", '// c\n{"a": 1, /* x */ "b": [2,],}')).root.children!.map(
        (c) => c.key,
      ),
    ).toEqual(["a", "b"]);
  });

  it("decodes escapes and shows a scalar document as one row", () => {
    const tree = ok(parseStructured("x.json", '"a\\n\\u00e5"'));
    expect(tree.root.children!.map((c) => c.value)).toEqual(["a\nå"]);
    expect(parseStructured("x.json", "[".repeat(2000))).toMatchObject({
      ok: false,
      message: "nested too deeply",
    });
  });
});

describe("JSON Lines", () => {
  it("is one node per line, numbered by the line; an error names its line", () => {
    const tree = ok(parseStructured("x.jsonl", '{"a":1}\n\n[2]\n'));
    expect(visibleRows(tree, closed, "").map((r) => [r.path, r.node.line])).toEqual([
      ["[0]", 1],
      ["[1]", 3],
    ]);
    expect(parseStructured("x.ndjson", '{"a":1}\n{"a":\n')).toMatchObject({ ok: false, line: 2 });
  });
});

describe("YAML", () => {
  it("gives the tree with lines; several documents become a list", () => {
    const tree = ok(
      parseStructured("x.yaml", "a: 1\nb:\n  - x\n  - y: true\nc: ~\nd: &k 'q'\ne: *k\n"),
    );
    expect(
      visibleRows(tree, open, "").map((r) => [r.path, r.node.type, r.node.value, r.node.line]),
    ).toEqual([
      ["a", "number", "1", 1],
      ["b", "array", undefined, 3],
      ["b[0]", "string", "x", 3],
      ["b[1]", "object", undefined, 4],
      ["b[1].y", "boolean", "true", 4],
      ["c", "null", "null", 5],
      ["d", "string", "q", 6],
      ["e", "alias", "*k", 7],
    ]);
    const multi = ok(parseStructured("x.yml", "a: 1\n---\nb: 2\n"));
    expect(ids(multi, open)).toEqual(["[0]", "[0].a", "[1]", "[1].b"]);
  });

  it("names the line of an error", () => {
    expect(parseStructured("x.yaml", "a: 1\nb: [1, 2\nc: 3\n")).toMatchObject({ ok: false });
    expect(parseStructured("x.yaml", "a:\n  - 1\n  b: 2\n")).toMatchObject({ ok: false, line: 3 });
    expect(parseStructured("x.yaml", "x: 1\n- y\n")).toMatchObject({ ok: false, line: 2 });
  });
});

describe("TOML", () => {
  it("gives tables, arrays and dates; an error names its line", () => {
    const tree = ok(
      parseStructured("x.toml", 'title = "t"\n[owner]\ndob = 1979-05-27T07:32:00Z\n[[p]]\nn = 1\n'),
    );
    expect(visibleRows(tree, open, "").map((r) => [r.path, r.node.type, r.node.value])).toEqual([
      ["title", "string", "t"],
      ["owner", "object", undefined],
      ["owner.dob", "date", "1979-05-27T07:32:00.000Z"],
      ["p", "array", undefined],
      ["p[0]", "object", undefined],
      ["p[0].n", "number", "1"],
    ]);
    expect(parseStructured("x.toml", "a = 1\nb =\n")).toMatchObject({ ok: false, line: 2 });
  });
});

describe("CSS (AC-M4-19)", () => {
  const css = `/* top */
@import url("a.css");
:root { --brand: #3366ff; }
a, b > c { color: red !important; margin: 0 }
@media (max-width: 600px) {
  .x { background: rgb(0 0 0 / 50%) url("red.png"); }
  .x { border: 1px solid var(--red) }
}
@font-face { font-family: "Q;R"; src: url(data:font/woff2;base64,AAA) }
.nested { &:hover { color: blue } }
.broken { color: ; width: 10px
`;
  it("holds rules in at-rules, with selectors, declarations, lines and marks", () => {
    const tree = parseCss(css);
    const rows = visibleRows(tree, open, "");
    expect(rows.map((r) => [r.path, r.node.type, r.node.value, r.node.line, r.level])).toEqual([
      ['@import url("a.css")', "atrule", undefined, 2, 1],
      [":root", "rule", undefined, 3, 1],
      [":root > --brand", "decl", "#3366ff", 3, 2],
      ["a, b > c", "rule", undefined, 4, 1],
      ["a, b > c > color", "decl", "red", 4, 2],
      ["a, b > c > margin", "decl", "0", 4, 2],
      ["@media (max-width: 600px)", "atrule", undefined, 5, 1],
      ["@media (max-width: 600px) > .x", "rule", undefined, 6, 2],
      [
        "@media (max-width: 600px) > .x > background",
        "decl",
        'rgb(0 0 0 / 50%) url("red.png")',
        6,
        3,
      ],
      ["@media (max-width: 600px) > .x #2", "rule", undefined, 7, 2],
      ["@media (max-width: 600px) > .x #2 > border", "decl", "1px solid var(--red)", 7, 3],
      ["@font-face", "atrule", undefined, 9, 1],
      ["@font-face > font-family", "decl", '"Q;R"', 9, 2],
      ["@font-face > src", "decl", "url(data:font/woff2;base64,AAA)", 9, 2],
      [".nested", "rule", undefined, 10, 1],
      [".nested > &:hover", "rule", undefined, 10, 2],
      [".nested > &:hover > color", "decl", "blue", 10, 2 + 1],
      [".broken", "rule", undefined, 11, 1],
      [".broken > color", "decl", "", 11, 2],
      [".broken > width", "decl", "10px", 11, 2],
    ]);
    const color = rows.find((r) => r.path === "a, b > c > color")!.node;
    expect(color.important).toBe(true);
    expect(color.colors).toEqual(["red"]);
    expect(copyValue(rows.find((r) => r.path === ":root")!.node, "css", css)).toBe(
      ":root { --brand: #3366ff; }",
    );
  });

  it("filters by selector or property", () => {
    const tree = parseCss(css);
    expect(ids(tree, closed, "background")).toEqual([
      "@media (max-width: 600px)",
      "@media (max-width: 600px) > .x",
      "@media (max-width: 600px) > .x > background",
    ]);
    expect(ids(tree, closed, ".nested")).toEqual([".nested"]);
  });

  it("finds colours, not names inside other words", () => {
    expect(colorsIn("1px solid red")).toEqual(["red"]);
    expect(colorsIn("linear-gradient(#fff, hsl(0 0% 0%)) url(red.png)")).toEqual([
      "#fff",
      "hsl(0 0% 0%)",
    ]);
    expect(colorsIn("var(--red) red-500 tan")).toEqual(["tan"]);
    expect(colorsIn("10px")).toEqual([]);
  });
});

describe("saved tree state", () => {
  it("keeps a valid state and drops a malformed one", () => {
    expect(restorableTreeState({ all: true, flip: ["a", 3], top: 4.7 })).toEqual({
      all: true,
      flip: ["a"],
      top: 4,
    });
    expect(restorableTreeState({ all: "yes", flip: [] })).toBeNull();
    expect(restorableTreeState(null)).toBeNull();
    expect(restorableTreeState({ all: false, flip: [], top: -1 })).toEqual({
      all: false,
      flip: [],
      top: 0,
    });
  });
});

describe("review fixes (F-T-M4-11)", () => {
  it("-02: a parent shown open by the filter is marked forced", () => {
    const tree = ok(parseStructured("x.json", '{"deps": {"react": 1}, "x": 2}'));
    const rows = visibleRows(tree, closed, "react");
    expect(rows.map((r) => [r.path, r.forced, r.match])).toEqual([
      ["deps", true, false],
      ["deps.react", false, true],
    ]);
  });

  it("-03: a byte order mark changes no line; JSON Lines accepts it", () => {
    const bom = String.fromCharCode(0xfeff);
    expect(parseStructured("x.json", bom + '{\n"a": 1\n"b": 2}')).toMatchObject({
      ok: false,
      line: 3,
    });
    expect(ok(parseStructured("x.jsonl", bom + '{"a":1}\n')).root.children).toHaveLength(1);
  });

  it("-04: numbers as written in YAML; large TOML integers", () => {
    const y = ok(parseStructured("x.yaml", "big: 12345678901234567890\nf: 1.0\nh: 0x1F\n"));
    expect(y.root.children!.map((c) => c.value)).toEqual(["12345678901234567890", "1.0", "0x1F"]);
    const t = ok(parseStructured("x.toml", "x = 9007199254740993\n"));
    expect(t.root.children![0]).toMatchObject({ type: "number", value: "9007199254740993" });
  });

  it("-05: a .json file with comments still shows its tree; a broken one names the strict error", () => {
    const tree = ok(parseStructured("tsconfig.json", '{\n  // c\n  "compilerOptions": {},\n}\n'));
    expect(tree.root.children!.map((c) => c.key)).toEqual(["compilerOptions"]);
    expect(parseStructured("x.json", '{\n  "a" 1\n}')).toMatchObject({ ok: false, line: 2 });
  });

  it("-06: an unquoted url() with /* is one token", () => {
    const tree = parseCss(".a{background:url(http://x/*a.png);color:red} .b{color:blue}");
    expect(visibleRows(tree, open, "").map((r) => [r.path, r.node.value])).toEqual([
      [".a", undefined],
      [".a > background", "url(http://x/*a.png)"],
      [".a > color", "red"],
      [".b", undefined],
      [".b > color", "blue"],
    ]);
  });

  it("-07: a selector with '>' and a nested rule are different rows", () => {
    const tree = parseCss(".a > .b { x: 1 }\n.a { .b { y: 2 } }\n");
    const rows = visibleRows(tree, open, "");
    const same = rows.filter((r) => r.path === ".a > .b");
    expect(same).toHaveLength(2);
    expect(same[0]!.id).not.toBe(same[1]!.id);
    // Collapsing one leaves the other open.
    const one = visibleRows(tree, toggled(open, same[0]!.id), "");
    expect(one.filter((r) => r.path === ".a > .b").map((r) => r.expanded)).toEqual([false, true]);
  });

  it("-10: rows know their position among their siblings", () => {
    const tree = ok(parseStructured("x.json", '{"a": [1, 2, 3]}'));
    expect(visibleRows(tree, open, "").map((r) => [r.path, r.pos, r.size])).toEqual([
      ["a", 1, 1],
      ["a[0]", 1, 3],
      ["a[1]", 2, 3],
      ["a[2]", 3, 3],
    ]);
  });
});
