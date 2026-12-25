import { describe, expect, it } from "vitest";
import { parseCss } from "./css";
import { copyValue, sizeHint, visibleRows, type Tree, type TreeState } from "./model";
import { parseStructured, type ParseResult } from "./parse";

const ok = (r: ParseResult): Tree => {
  if (!r.ok) throw new Error(`parse failed: line ${r.line}: ${r.message}`);
  return r.tree;
};
const ids = (tree: Tree, state: TreeState, filter = "") =>
  visibleRows(tree, state, filter).map((r) => r.path);
const closed: TreeState = { all: false, flip: [], top: 0 };
const open: TreeState = { all: true, flip: [], top: 0 };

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

describe("CSS", () => {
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
});

describe("filters, numbers, comments and positions", () => {
  it("numbers as written in YAML; large TOML integers", () => {
    const y = ok(parseStructured("x.yaml", "big: 12345678901234567890\nf: 1.0\nh: 0x1F\n"));
    expect(y.root.children!.map((c) => c.value)).toEqual(["12345678901234567890", "1.0", "0x1F"]);
    const t = ok(parseStructured("x.toml", "x = 9007199254740993\n"));
    expect(t.root.children![0]).toMatchObject({ type: "number", value: "9007199254740993" });
  });

  it("a .json file with comments still shows its tree; a broken one names the strict error", () => {
    const tree = ok(parseStructured("tsconfig.json", '{\n  // c\n  "compilerOptions": {},\n}\n'));
    expect(tree.root.children!.map((c) => c.key)).toEqual(["compilerOptions"]);
    expect(parseStructured("x.json", '{\n  "a" 1\n}')).toMatchObject({ ok: false, line: 2 });
  });
});
