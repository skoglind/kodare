// T-CHG-10 — the Markdown source as an editor document and back (D-087).
import { describe, expect, it } from "vitest";
import { EditorState } from "prosemirror-state";
import { parseSource, schema, serializeDoc, safeHref } from "./model";
import { touchEveryBlock } from "./touch.testkit";

/** `src` with one character typed at the start of top-level block `n`'s first text block. */
function typeInto(src: string, n: number, char = "X"): string {
  const parsed = parseSource(src);
  let pos = -1;
  parsed.doc.forEach((block, offset, i) => {
    if (i !== n) return;
    parsed.doc.nodesBetween(offset, offset + block.nodeSize, (c, p) => {
      if (pos < 0 && c.isTextblock) pos = p + 1;
      return pos < 0;
    });
  });
  if (pos < 0) throw new Error(`block ${n} has no text`);
  return serializeDoc(EditorState.create({ doc: parsed.doc }).tr.insertText(char, pos).doc, parsed);
}

const roundTrip = (src: string) => serializeDoc(parseSource(src).doc, parseSource(src));

const SAMPLE = [
  "<!-- not html in the editor -->",
  "",
  "#  Title with  odd   spacing",
  "Paragraph right below, *emph* and __strong__ and ~~gone~~,",
  "wrapped over two lines.",
  "",
  "* star bullet",
  "* [ ] open task",
  "* [x] done task",
  "",
  "1) paren list",
  "2) second",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "```mermaid",
  "graph TD; A-->B",
  "```",
  "",
  "    indented code",
  "",
  "> quote",
  "",
  "***",
  "",
  "Last line without newline",
].join("\n");

describe("parse and serialize (D-087)", () => {
  it("leaves an unedited document byte for byte as it was", () => {
    expect(roundTrip(SAMPLE)).toBe(SAMPLE);
    for (const src of ["", "\n", "x", "x\n", "\n\n# H\n\n\n", "a\n# b\nc\n", "- a\n- b\n\n\n- c\n"])
      expect(roundTrip(src)).toBe(src);
  });

  it("models the common blocks and keeps the rest as raw source", () => {
    const { doc } = parseSource(SAMPLE);
    const types: string[] = [];
    doc.forEach((n) => types.push(n.type.name));
    expect(types).toEqual([
      "raw", // an HTML block (a comment): rendered as the preview renders it (T-INV-66)
      "heading",
      "paragraph",
      "bullet_list",
      "ordered_list",
      "table", // modelled since T-INV-66
      "raw", // mermaid
      "code_block",
      "blockquote",
      "horizontal_rule",
      "paragraph",
    ]);
    const tasks = doc.child(3);
    expect([0, 1, 2].map((i) => tasks.child(i).attrs.checked)).toEqual([null, false, true]);
    expect(tasks.child(1).textContent).toBe("open task");
  });

  it("an edit changes the source of the edited block only", () => {
    const parsed = parseSource(SAMPLE);
    const heading = parsed.doc.child(1);
    const doc = parsed.doc.copy(
      parsed.doc.content.replaceChild(
        1,
        heading.type.create(heading.attrs, schema.text("New title")),
      ),
    );
    expect(serializeDoc(doc, parsed)).toBe(
      SAMPLE.replace("#  Title with  odd   spacing", "# New title"),
    );
  });

  it("toggling a task changes that list only", () => {
    const parsed = parseSource("# T\n\n* [ ] a\n* b\n\nend\n");
    const list = parsed.doc.child(1);
    const item = list.child(0);
    const toggled = list.copy(
      list.content.replaceChild(0, item.type.create({ checked: true }, item.content)),
    );
    const doc = parsed.doc.copy(parsed.doc.content.replaceChild(1, toggled));
    expect(serializeDoc(doc, parsed)).toBe("# T\n\n* [x] a\n* b\n\nend\n");
  });

  it("a new block gets blank lines around it; a split paragraph becomes two", () => {
    const parsed = parseSource("one\ntwo\n# H\n");
    const p = parsed.doc.child(0);
    const h = parsed.doc.child(1);
    const a = p.type.create(p.attrs, schema.text("one"));
    const b = p.type.create(p.attrs, schema.text("two"));
    const doc = schema.nodes.doc.create(null, [a, h, b]);
    // "one" keeps its place right above the heading (as written); "two" is new at the end.
    expect(serializeDoc(doc, parsed)).toBe("one\n# H\n\ntwo\n");
    // Emptied: nothing left.
    expect(
      serializeDoc(schema.nodes.doc.create(null, [schema.nodes.paragraph.create()]), parsed),
    ).toBe("");
  });
});

describe("an edit keeps the rest of the source (M13 review, D-089)", () => {
  it("link reference definitions stay; a block that uses them stays as written (F-M13-R-01)", () => {
    const src = "# Title\n\nPara with [link][r].\n\n[r]: https://e.com\n\n## Next\n";
    const { doc } = parseSource(src);
    const types: string[] = [];
    doc.forEach((n) => types.push(n.type.name));
    expect(types).toEqual(["heading", "raw", "raw", "heading"]);
    expect(String(doc.child(1).attrs.refs)).toContain("[r]: https://e.com");
    expect(typeInto(src, 0)).toBe(src.replace("# Title", "# XTitle"));
    expect(typeInto(src, 3)).toBe(src.replace("## Next", "## XNext"));
    const changelog = "- Added a\n\n[1.0.0]: https://e.com/v1\n";
    expect(typeInto(changelog, 0)).toBe(changelog.replace("- Added", "- XAdded"));
  });

  it("text is not escaped when it means the same unescaped", () => {
    expect(typeInto("Footnote[^1] here, snake_case and 2 * 3.\n", 0)).toBe(
      "XFootnote[^1] here, snake_case and 2 * 3.\n",
    );
    // …but is when it would become a link to a definition in the document.
    const src = "Para.\n\n[r]: https://e.com\n";
    const parsed = parseSource(src);
    const p = parsed.doc.child(0);
    const doc = parsed.doc.copy(
      parsed.doc.content.replaceChild(0, p.type.create(p.attrs, schema.text("See [r]."))),
    );
    expect(serializeDoc(doc, parsed)).toBe("See \\[r\\].\n\n[r]: https://e.com\n");
  });

  it("CRLF documents keep their line ending and blank lines (F-M13-R-03)", () => {
    const src = "# A\r\n\r\nPara one\r\nline two\r\n\r\nPara three\r\n";
    expect(typeInto(src, 1)).toBe(src.replace("Para one", "XPara one"));
    expect(touchEveryBlock(src)).toEqual([]);
  });

  it("character references and HTML-like text keep their meaning (F-M13-R-04)", () => {
    expect(typeInto("Use &amp;lt;b&amp;gt; and &lt;i&gt; here\n", 0)).toBe(
      "XUse &amp;lt;b&amp;gt; and &lt;i> here\n",
    );
    // Written as HTML (shown as text here): stays as written.
    expect(typeInto("Text <b>bold</b> here\n", 0)).toBe("XText <b>bold</b> here\n");
  });

  it("an edited block keeps its line breaks, heading, emphasis, list and code style (F-M13-R-04)", () => {
    for (const [src, out] of [
      ["A line\nwrapped line\nthird\n", "XA line\nwrapped line\nthird\n"],
      ["Setext\n======\n", "XSetext\n======\n"],
      ["Sub\n---\n", "XSub\n---\n"],
      ["T *a* _b_ **c** __d__\n", "XT *a* _b_ **c** __d__\n"],
      ["    indented\n    code\n", "    Xindented\n    code\n"],
      ["~~~js\ncode\n~~~\n", "~~~js\nXcode\n~~~\n"],
      ["1) a\n2) b\n", "1) Xa\n2) b\n"],
      ["> quoted\n> lines\n", "> Xquoted\n> lines\n"],
      ["- item\n  more\n- two\n", "- Xitem\n  more\n- two\n"],
    ])
      expect(typeInto(src!, 0)).toBe(out);
  });

  it("editing any block of the sample changes that block only (F-M13-Q-01)", () => {
    expect(touchEveryBlock(SAMPLE)).toEqual([]);
    const tricky = [
      "Intro [ref] text.",
      "",
      "Another para with &amp; and <span>.",
      "",
      "[ref]: https://example.com",
      "[other]: ./a.md",
      "",
      "| t |",
      "|---|",
      "| 1 |",
      "",
      "Lazy",
      "continuation and a line that starts",
      "- like a list after a soft break",
      "",
    ].join("\n");
    expect(touchEveryBlock(tricky)).toEqual([]);
  });
});

describe("fidelity of the round trip (T-INV-66)", () => {
  const FIDELITY = [
    "---",
    "name: skill",
    "description: x",
    "---",
    "",
    "# Title <kbd>K</kbd>",
    "",
    "Press <kbd>Ctrl</kbd>+<kbd>S</kbd>, see the note[^n] and <!-- c --> more<br>text.",
    "",
    "<details>",
    "<summary>More</summary>",
    "",
    "Inside.",
    "",
    "</details>",
    "",
    "> [!NOTE]",
    "> An alert.",
    "",
    "| Left | Centre | Right |",
    "| :--- | :----: | ----: |",
    "| a    |   b    |     c |",
    "",
    "- [ ] task",
    "- [x] done",
    "",
    "[^n]: The note,",
    "    continued.",
    "",
  ].join("\n");

  it("an unedited document is byte for byte the same, and every block edits alone", () => {
    expect(roundTrip(FIDELITY)).toBe(FIDELITY);
    expect(touchEveryBlock(FIDELITY)).toEqual([]);
  });

  it("models what it can and keeps front matter, HTML blocks and footnote definitions as written", () => {
    const { doc } = parseSource(FIDELITY);
    const types: string[] = [];
    doc.forEach((n) => types.push(n.type.name));
    expect(types).toEqual([
      "raw", // front matter
      "heading",
      "paragraph",
      "raw", // <details>
      "paragraph",
      "raw", // </details>
      "blockquote",
      "table",
      "bullet_list",
      "raw", // the footnote definition
    ]);
    const inline: string[] = [];
    doc.child(2).forEach((n) => inline.push(n.isText ? "text" : n.type.name));
    expect(inline).toEqual([
      "text",
      "html_inline",
      "text",
      "html_inline",
      "text",
      "html_inline",
      "text",
      "html_inline",
      "text",
      "footnote_ref",
      "text",
      "html_inline",
      "text",
      "html_inline",
      "text",
    ]);
    expect(doc.child(7).child(0).child(1).attrs.align).toBe("center");
  });

  it("an edit next to inline HTML and a footnote keeps them as written", () => {
    expect(typeInto(FIDELITY, 2)).toBe(FIDELITY.replace("Press <kbd>", "XPress <kbd>"));
  });

  it("text typed as HTML stays text: written escaped", () => {
    const parsed = parseSource("Para\n");
    const tr = EditorState.create({ doc: parsed.doc }).tr.insertText(" <b>x</b> &copy;", 5);
    const out = serializeDoc(tr.doc, parsed);
    expect(out).toBe("Para &lt;b>x&lt;/b> &amp;copy;\n");
    expect(parseSource(out).doc.textContent).toBe("Para <b>x</b> &copy;");
  });

  it("a footnote reference is written as one; the same characters typed as text are escaped", () => {
    const src = "Text.\n\n[^a]: Note.\n";
    const parsed = parseSource(src);
    const ref = schema.nodes.footnote_ref.create({ label: "a" });
    const node = EditorState.create({ doc: parsed.doc }).tr.insert(5, ref);
    expect(serializeDoc(node.doc, parsed)).toBe("Text[^a].\n\n[^a]: Note.\n");
    const text = EditorState.create({ doc: parsed.doc }).tr.insertText("[^a]", 5);
    expect(serializeDoc(text.doc, parsed)).toBe("Text\\[^a\\].\n\n[^a]: Note.\n");
  });

  it("a table that is edited reads back as the same table", () => {
    expect(typeInto("| a | b |\n|---|:-:|\n| 1 | 2 |\n", 0)).toBe(
      "| Xa | b |\n|---|:-:|\n| 1 | 2 |\n",
    );
  });
});

describe("pasted links and images", () => {
  it("only safe hrefs", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("https://e.com")).toBe("https://e.com");
    expect(safeHref("docs/a.md")).toBe("docs/a.md");
    expect(
      schema.marks.link.spec.parseDOM![0]!.getAttrs!(
        Object.assign(document.createElement("a"), { href: "javascript:x" }) as never,
      ),
    ).toBe(false);
  });
});
