// Writing in the Markdown preview (T-CHG-10, D-087): the Markdown source as a ProseMirror document, and back.
//
// The source is cut into its top-level blocks (markdown-it's line map). Blocks the editor models (paragraphs,
// headings, lists, quotes, code, rules) are parsed into nodes; anything else (tables, Mermaid, HTML-like text, a block
// the parser cannot take) becomes an atomic `raw` node that keeps its source. Every top-level node carries a block id
// (`bid`). Serializing writes each top-level node that is still equal to the node it was parsed as with its original
// text, byte for byte; only the blocks that were edited (or are new) are serialized. So an edit changes the source
// of the edited block only.
//
// M13 review (F-M13-R-01..04, D-089): text markdown-it gives no block for (link reference definitions) is kept as a
// raw block of its own; a block that uses reference links stays raw; CRLF documents keep their line ending; an edited
// block is written in the form closest to how it was written (soft line breaks, heading, emphasis and fence style,
// minimal escaping) — each candidate is parsed again and taken only when it means the same as the edited node.
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { Schema, type Node as PMNode, type NodeSpec, type MarkSpec } from "prosemirror-model";
import {
  MarkdownParser,
  MarkdownSerializer,
  defaultMarkdownSerializer,
  schema as baseSchema,
} from "prosemirror-markdown";
import { footnotes, frontMatter } from "../extensions";

/** What the paste rules read of a DOM element (no DOM types here: the module is also used outside a page). */
type Attrs = { getAttribute(name: string): string | null };

/** The hover text of a link without a title of its own. */
const LINK_HINT = "Ctrl+click to open";

const withBid = (spec: NodeSpec): NodeSpec => ({
  ...spec,
  attrs: { ...(spec.attrs ?? {}), bid: { default: null }, line: { default: null } },
});

/** Links and images the editor accepts (pasted HTML included): http(s), mailto, anchors, relative paths. */
export function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const h = href.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) && !/^(https?:|mailto:)/i.test(h)) return null;
  return h;
}
const safeImage = (src: string | null | undefined): string | null => {
  if (!src) return null;
  const s = src.trim();
  if (/^data:image\/(png|gif|jpe?g|webp);/i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:/i.test(s)) return null;
  return s;
};

const base = baseSchema.spec;
const nodes: Record<string, NodeSpec> = {};
base.nodes.forEach((name, spec) => {
  nodes[name] = spec;
});
const marks: Record<string, MarkSpec> = {};
base.marks.forEach((name, spec) => {
  marks[name] = spec;
});

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: withBid(nodes.paragraph!),
    blockquote: withBid(nodes.blockquote!),
    horizontal_rule: withBid({
      ...nodes.horizontal_rule!,
      attrs: { markup: { default: "---" } },
    }),
    heading: withBid({
      ...nodes.heading!,
      // Inline HTML and footnote references too (T-INV-66); no line breaks.
      content: "(text | image | html_inline | footnote_ref)*",
      // `markup`: "#" (ATX) or the setext underline as written ("===", "---").
      attrs: { level: { default: 1 }, markup: { default: "#" } },
    }),
    code_block: withBid({
      ...nodes.code_block!,
      // `markup`: the fence as written ("```", "~~~"), "" for an indented block.
      attrs: { params: { default: "" }, markup: { default: "```" } },
    }),
    ordered_list: withBid({
      ...nodes.ordered_list!,
      attrs: { order: { default: 1 }, tight: { default: false }, delim: { default: "." } },
    }),
    bullet_list: withBid({
      ...nodes.bullet_list!,
      attrs: { tight: { default: false }, bullet: { default: "-" } },
    }),
    // `checked`: a task item (`[ ]` / `[x]`), null for a plain item.
    list_item: { ...nodes.list_item!, attrs: { checked: { default: null } } },
    /** A block the editor does not model: shown rendered, kept as its source. */
    raw: {
      group: "block",
      atom: true,
      selectable: true,
      // `refs`: the document's link reference definitions, for rendering a block that uses them.
      attrs: {
        source: { default: "" },
        refs: { default: "" },
        bid: { default: null },
        line: { default: null },
      },
      toDOM: () => ["div", { class: "md-raw" }],
      parseDOM: [],
    },
    // GFM tables (T-INV-66): cells hold inline content. `format` is how the table was written ("padded", "spaced",
    // "tight") and `delim` its delimiter row, so an edited table is written the way it was (`tableText`). Pasted HTML
    // tables are not read as tables (no parse rules): their rows could differ in length.
    table: withBid({
      group: "block",
      content: "table_row+",
      isolating: true,
      attrs: { format: { default: "padded" }, delim: { default: "" } },
      toDOM: () => ["table", ["tbody", 0]],
    }),
    table_row: { content: "(table_header | table_cell)+", toDOM: () => ["tr", 0] },
    table_header: {
      content: "inline*",
      isolating: true,
      attrs: { align: { default: null } },
      toDOM: (n) => ["th", n.attrs.align ? { align: n.attrs.align } : {}, 0],
    },
    table_cell: {
      content: "inline*",
      isolating: true,
      attrs: { align: { default: null } },
      toDOM: (n) => ["td", n.attrs.align ? { align: n.attrs.align } : {}, 0],
    },
    text: nodes.text!,
    /** A raw HTML tag inside a paragraph (`<kbd>`, `<br>`, …): shown and kept as written; the preview renders it. */
    html_inline: {
      inline: true,
      group: "inline",
      atom: true,
      selectable: true,
      attrs: { source: { default: "" } },
      leafText: (n) => String(n.attrs.source),
      toDOM: (n) => [
        "code",
        { class: "md-html-tag", title: "HTML as written" },
        String(n.attrs.source),
      ],
    },
    /** A footnote reference (`[^label]`), shown by its label. */
    footnote_ref: {
      inline: true,
      group: "inline",
      atom: true,
      selectable: true,
      attrs: { label: { default: "" } },
      leafText: (n) => `[^${String(n.attrs.label)}]`,
      toDOM: (n) => [
        "sup",
        { class: "footnote-ref", title: `Footnote ${String(n.attrs.label)}` },
        String(n.attrs.label),
      ],
    },
    image: {
      ...nodes.image!,
      parseDOM: [
        {
          tag: "img[src]",
          getAttrs: (dom) => {
            const src = safeImage((dom as Attrs).getAttribute("src"));
            return src === null
              ? false
              : {
                  src,
                  alt: (dom as Attrs).getAttribute("alt"),
                  title: (dom as Attrs).getAttribute("title"),
                };
          },
        },
      ],
    },
    hard_break: nodes.hard_break!,
    /** A line break inside a paragraph as written in the source (shown as a space, as the preview does). */
    soft_break: {
      inline: true,
      group: "inline",
      selectable: false,
      leafText: () => " ",
      toDOM: () => ["span", { class: "md-soft-break" }, " "],
      parseDOM: [{ tag: "span.md-soft-break" }],
    },
  },
  marks: {
    em: { ...marks.em!, attrs: { markup: { default: "*" } } },
    strong: { ...marks.strong!, attrs: { markup: { default: "**" } } },
    link: {
      ...marks.link!,
      // Links follow on Ctrl+click here (a plain click places the caret): the hover says so (F-M13-R-06).
      toDOM: (mark) => ["a", { href: mark.attrs.href, title: mark.attrs.title || LINK_HINT }, 0],
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs: (dom) => {
            const href = safeHref((dom as Attrs).getAttribute("href"));
            const title = (dom as Attrs).getAttribute("title");
            return href === null ? false : { href, title: title === LINK_HINT ? null : title };
          },
        },
      ],
    },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }],
      toDOM: () => ["s", 0],
    },
    // Last: the serializer writes the innermost mark last, and a code span cannot hold other marks
    // (`~~a `b` c~~`, T-INV-66).
    code: marks.code!,
  },
});

// The parser: markdown-it as the preview reads a document (raw HTML, front matter, footnotes: extensions.ts), without
// linkify (an edited block keeps bare URLs as text, as written). Raw HTML is read as HTML, as other Markdown tools
// do, so a written block that would turn into HTML does not mean the same and is escaped (`means`).
const md = new MarkdownIt({ html: true, linkify: false, typographer: false });
frontMatter(md);
footnotes(md, "model");

/** The footnote labels of a document, as markdown-it's `env.footnotes` (a fresh copy per parse: parsing fills it). */
const noteEnv = (labels: readonly string[]) => ({
  refs: Object.fromEntries(labels.map((l) => [`:${l}`, -1])),
});

const listIsTight = (tokens: Token[], i: number) => {
  while (++i < tokens.length) if (tokens[i]!.type !== "list_item_open") return tokens[i]!.hidden;
  return false;
};

/** A table cell's alignment from markdown-it's `style="text-align:…"`. */
const alignOf = (tok: Token): string | null =>
  /text-align:(left|center|right)/.exec(tok.attrGet("style") ?? "")?.[1] ?? null;

const blockParser = new MarkdownParser(schema, md, {
  blockquote: { block: "blockquote" },
  paragraph: { block: "paragraph" },
  list_item: { block: "list_item" },
  bullet_list: {
    block: "bullet_list",
    getAttrs: (tok, tokens, i) => ({ tight: listIsTight(tokens, i), bullet: tok.markup || "-" }),
  },
  ordered_list: {
    block: "ordered_list",
    getAttrs: (tok, tokens, i) => ({
      order: Number(tok.attrGet("start")) || 1,
      tight: listIsTight(tokens, i),
      delim: tok.markup === ")" ? ")" : ".",
    }),
  },
  heading: {
    block: "heading",
    getAttrs: (tok) => ({
      level: Number(tok.tag.slice(1)),
      markup: tok.markup === "=" || tok.markup === "-" ? tok.markup : "#",
    }),
  },
  code_block: { block: "code_block", getAttrs: () => ({ markup: "" }), noCloseToken: true },
  fence: {
    block: "code_block",
    getAttrs: (tok) => ({ params: tok.info || "", markup: tok.markup || "```" }),
    noCloseToken: true,
  },
  hr: { node: "horizontal_rule", getAttrs: (tok) => ({ markup: tok.markup || "---" }) },
  image: {
    node: "image",
    getAttrs: (tok) => ({
      src: tok.attrGet("src"),
      title: tok.attrGet("title") || null,
      alt: tok.children?.[0]?.content || null,
    }),
  },
  hardbreak: { node: "hard_break" },
  softbreak: { node: "soft_break" },
  em: { mark: "em", getAttrs: (tok) => ({ markup: tok.markup === "_" ? "_" : "*" }) },
  strong: { mark: "strong", getAttrs: (tok) => ({ markup: tok.markup === "__" ? "__" : "**" }) },
  s: { mark: "strike" },
  link: {
    mark: "link",
    getAttrs: (tok) => ({ href: tok.attrGet("href"), title: tok.attrGet("title") || null }),
  },
  code_inline: { mark: "code", noCloseToken: true },
  html_inline: { node: "html_inline", getAttrs: (tok) => ({ source: tok.content }) },
  footnote_ref: {
    node: "footnote_ref",
    getAttrs: (tok) => ({ label: String((tok.meta as { label: string }).label) }),
  },
  table: { block: "table" },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: "table_row" },
  th: { block: "table_header", getAttrs: (tok) => ({ align: alignOf(tok) }) },
  td: { block: "table_cell", getAttrs: (tok) => ({ align: alignOf(tok) }) },
});

const TASK = /^\[([ xX])\]\s/;

/** Task items: a list item whose first paragraph starts with `[ ]` / `[x]` gets `checked`, the marker leaves the text. */
function withTasks(node: PMNode): PMNode {
  if (node.isText || node.isAtom) return node;
  const children: PMNode[] = [];
  node.forEach((child) => children.push(withTasks(child)));
  let attrs = node.attrs;
  if (node.type === schema.nodes.list_item) {
    const first = children[0];
    const text = first?.type === schema.nodes.paragraph ? first.firstChild : null;
    const m = text?.isText && text.marks.length === 0 ? TASK.exec(text.text!) : null;
    if (first && text && m) {
      const rest = text.text!.slice(m[0].length);
      const inline: PMNode[] = [];
      if (rest) inline.push(schema.text(rest));
      first.forEach((c, _o, i) => i > 0 && inline.push(c));
      children[0] = schema.nodes.paragraph.create(first.attrs, inline);
      attrs = { ...attrs, checked: m[1] !== " " };
    }
  }
  return node.type.create(attrs, children, node.marks);
}

/** How an edited block is written (see `writeBlock`). */
interface Style {
  /** A soft line break as written ("\n") or joined (" "). */
  soft: "\n" | " ";
  /** `&entity;` and `<tag` in text escaped as `&amp;` / `&lt;`. */
  safe: boolean;
  /** Heading, emphasis and fence style as written; otherwise ATX, `*` / `**`, backtick fences. */
  keep: boolean;
}

const htmlSafe = (text: string) =>
  text.replace(/&(?=#?[a-zA-Z0-9]+;)/g, "&amp;").replace(/<(?=[a-zA-Z/!?])/g, "&lt;");

type Align = string | null;

/** The alignments a delimiter row (`|:--|:-:|`) gives its columns. */
function delimAligns(delim: string): Align[] {
  return delim
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => {
      const t = c.trim();
      return t.startsWith(":") && t.endsWith(":") && t.length > 1
        ? "center"
        : t.startsWith(":")
          ? "left"
          : t.endsWith(":")
            ? "right"
            : null;
    });
}

/** How a table's source is written: columns padded to one width, cells set off by spaces, or neither. */
export function tableFormat(own: string): { format: string; delim: string } {
  const lines = own.trimEnd().split(/\r?\n/);
  const delim = (lines[1] ?? "").trim();
  const widths = new Set(lines.map((l) => l.trimEnd().length));
  const format =
    widths.size === 1 && / /.test(delim)
      ? "padded"
      : /\| \S|\S \|/.test(lines[0]!)
        ? "spaced"
        : "tight";
  return { format, delim };
}

/** A table as Markdown (GFM): cells as `cell` writes them, `|` escaped; the delimiter row as written while the columns
 * and their alignment are unchanged. */
function tableText(node: PMNode, keep: boolean, cell: (c: PMNode) => string): string {
  const rows: string[][] = [];
  const aligns: Align[] = [];
  node.forEach((row, _o, r) => {
    const cells: string[] = [];
    row.forEach((c, _p, i) => {
      cells.push(cell(c).replace(/\|/g, "\\|"));
      if (r === 0) aligns[i] = (c.attrs.align as Align) ?? null;
    });
    rows.push(cells);
  });
  const columns = Math.max(...rows.map((r) => r.length));
  for (const r of rows) while (r.length < columns) r.push("");
  while (aligns.length < columns) aligns.push(null);
  const format = keep ? String(node.attrs.format) : "padded";
  const written = String(node.attrs.delim);
  const same =
    keep &&
    written !== "" &&
    JSON.stringify(delimAligns(written)) === JSON.stringify(aligns.slice(0, columns));
  // A delimiter row kept as written sets the narrowest a padded column can be.
  const kept = same ? written.trim().replace(/^\|/, "").replace(/\|$/, "").split("|") : [];
  const widths = aligns.map((_a, i) =>
    format === "padded"
      ? Math.max(3, kept[i]?.trim().length ?? 0, ...rows.map((r) => r[i]!.length))
      : 3,
  );
  const marker = (a: Align, w: number) =>
    a === "center"
      ? `:${"-".repeat(Math.max(1, w - 2))}:`
      : a === "left"
        ? `:${"-".repeat(Math.max(2, w - 1))}`
        : a === "right"
          ? `${"-".repeat(Math.max(2, w - 1))}:`
          : "-".repeat(w);
  const pad = (text: string, i: number) => {
    if (format !== "padded") return text;
    const room = widths[i]! - text.length;
    if (aligns[i] === "right") return " ".repeat(room) + text;
    if (aligns[i] === "center")
      return " ".repeat(Math.floor(room / 2)) + text + " ".repeat(Math.ceil(room / 2));
    return text + " ".repeat(room);
  };
  const line = (cells: string[]) =>
    format === "tight" ? `|${cells.join("|")}|` : `| ${cells.map(pad).join(" | ")} |`;
  const delim = same ? written : line(aligns.map((a, i) => marker(a, widths[i]!)));
  return [line(rows[0]!), delim, ...rows.slice(1).map(line)].join("\n");
}

function makeSerializer(style: Style): MarkdownSerializer {
  const d = defaultMarkdownSerializer;
  /** A table cell's inline content as Markdown, on one line. */
  const cellText = (cell: PMNode): string =>
    serializer
      .serialize(schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, cell.content)]))
      .replace(/\\?\r?\n/g, " ")
      .trim();
  const serializer: MarkdownSerializer = new MarkdownSerializer(
    {
      ...d.nodes,
      table(state, node) {
        state.text(tableText(node, style.keep, cellText), false);
        state.closeBlock(node);
      },
      html_inline(state, node) {
        state.write(String(node.attrs.source));
      },
      footnote_ref(state, node) {
        state.write(`[^${String(node.attrs.label)}]`);
      },
      raw(state, node) {
        state.write(String(node.attrs.source).replace(/(\r?\n)+$/, ""));
        state.closeBlock(node);
      },
      heading(state, node) {
        const underline = String(node.attrs.markup);
        if (style.keep && node.attrs.level <= 2 && /^(=+|-+)$/.test(underline)) {
          state.renderInline(node);
          state.write(`\n${underline}`);
        } else {
          state.write(`${state.repeat("#", node.attrs.level)} `);
          state.renderInline(node);
        }
        state.closeBlock(node);
      },
      code_block(state, node) {
        const text = node.textContent;
        if (style.keep && node.attrs.markup === "" && !node.attrs.params && text.trim() !== "") {
          state.wrapBlock("    ", null, node, () => state.text(text, false));
          return;
        }
        const longest = (text.match(/`{3,}/gm) ?? []).sort().slice(-1)[0];
        const written = String(node.attrs.markup);
        const fence =
          style.keep && written.startsWith("~") && !text.includes(written)
            ? written
            : longest
              ? `${longest}\``
              : "```";
        state.write(`${fence}${node.attrs.params || ""}\n`);
        state.text(text, false);
        state.write("\n");
        state.write(fence);
        state.closeBlock(node);
      },
      ordered_list(state, node) {
        const start = Number(node.attrs.order ?? 1);
        const width = String(start + node.childCount - 1).length;
        const delim = node.attrs.delim === ")" ? ")" : ".";
        state.renderList(node, state.repeat(" ", width + 2), (i) => {
          const n = String(start + i);
          return `${state.repeat(" ", width - n.length)}${n}${delim} `;
        });
      },
      bullet_list(state, node) {
        state.renderList(node, "  ", () => `${node.attrs.bullet || "-"} `);
      },
      list_item(state, node) {
        if (node.attrs.checked !== null) state.write(node.attrs.checked ? "[x] " : "[ ] ");
        state.renderContent(node);
      },
      soft_break(state) {
        state.write(style.soft);
      },
      text(state, node) {
        const autolink = (state as unknown as { inAutolink?: boolean }).inAutolink;
        // Code spans are literal: an escape there would show.
        const code = node.marks.some((m) => m.type === schema.marks.code);
        state.text(style.safe && !autolink && !code ? htmlSafe(node.text!) : node.text!, !autolink);
      },
    },
    {
      ...d.marks,
      em: {
        open: (_s, mark) => (style.keep ? String(mark.attrs.markup) : "*"),
        close: (_s, mark) => (style.keep ? String(mark.attrs.markup) : "*"),
        mixable: true,
        expelEnclosingWhitespace: true,
      },
      strong: {
        open: (_s, mark) => (style.keep ? String(mark.attrs.markup) : "**"),
        close: (_s, mark) => (style.keep ? String(mark.attrs.markup) : "**"),
        mixable: true,
        expelEnclosingWhitespace: true,
      },
      strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
    },
  );
  return serializer;
}

const ASWRITTEN = makeSerializer({ soft: "\n", safe: false, keep: true });
const ASWRITTEN_SAFE = makeSerializer({ soft: "\n", safe: true, keep: true });
const PLAIN_SAFE = makeSerializer({ soft: "\n", safe: true, keep: false });
const JOINED_SAFE = makeSerializer({ soft: " ", safe: true, keep: false });

/** Backslash escapes the serializer adds that are often not needed (`\[`, `\_`, `\*`, …): tried without them first. */
const unescape = (s: string) => s.replace(/\\([[\]_*~`#>+\-.!])/g, "$1");

/** Top-level block kinds the editor models. */
const MODELLED = new Set([
  "paragraph_open",
  "heading_open",
  "blockquote_open",
  "bullet_list_open",
  "ordered_list_open",
  "hr",
  "code_block",
  "fence",
  "table_open",
]);

interface Original {
  node: PMNode;
  /** The block's own text and the blank lines after it. */
  own: string;
  gap: string;
}

export interface Parsed {
  doc: PMNode;
  /** Text before the first block (blank lines). */
  prefix: string;
  originals: Map<string, Original>;
  /** The document's line ending ("\r\n" when its first line ends so). */
  eol: string;
  /** The document's link reference definitions (markdown-it's `env.references`). */
  references: Record<string, unknown>;
  /** The document's footnote labels: a block parsed alone still reads `[^label]` as a reference. */
  notes: string[];
}

/** Line start offsets of `src` (index n: where line n starts; one past the end for the line after the last). */
function lineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") starts.push(i + 1);
  if (starts[starts.length - 1] !== src.length) starts.push(src.length);
  return starts;
}

/** Link and image tokens in a token stream (inline children included). */
function linkCount(tokens: Token[]): number {
  let n = 0;
  for (const t of tokens) {
    if (t.type === "link_open" || t.type === "image") n++;
    if (t.children) n += linkCount(t.children);
  }
  return n;
}

/** The Markdown source as an editor document. */
export function parseSource(src: string): Parsed {
  const env: { references?: Record<string, unknown>; footnotes?: { refs?: object } } = {};
  const tokens = md.parse(src, env);
  const references = env.references ?? {};
  const notes = Object.keys(env.footnotes?.refs ?? {}).map((k) => k.slice(1));
  const starts = lineStarts(src);
  const lines = starts.length - 1;
  const at = (line: number) => starts[Math.min(line, starts.length - 1)]!;
  const blank = (line: number) => src.slice(at(line), at(line + 1)).trim() === "";
  const firstBreak = src.indexOf("\n");
  const eol = firstBreak > 0 && src[firstBreak - 1] === "\r" ? "\r\n" : "\n";
  // The top-level blocks, and every run of non-blank lines markdown-it gives no block for (link reference
  // definitions) as a block of its own, so it is never part of the blank lines between two blocks.
  const blocks: { token: Token | null; from: number; to: number }[] = [];
  let line = 0;
  const uncovered = (from: number, to: number) => {
    let a = from;
    let b = to;
    while (a < b && blank(a)) a++;
    while (b > a && blank(b - 1)) b--;
    if (a < b) blocks.push({ token: null, from: a, to: b });
  };
  for (const t of tokens) {
    if (t.level === 0 && t.map && t.nesting !== -1) {
      uncovered(line, t.map[0]);
      blocks.push({ token: t, from: t.map[0], to: t.map[1] });
      line = Math.max(line, t.map[1]);
    }
  }
  uncovered(line, lines);
  const definitions = blocks
    .filter((b) => b.token === null)
    .map((b) => src.slice(at(b.from), at(b.to)))
    .join("\n");
  const originals = new Map<string, Original>();
  const content: PMNode[] = [];
  blocks.forEach((b, i) => {
    const start = at(b.from);
    const ownEnd = at(b.to);
    const next = i + 1 < blocks.length ? at(blocks[i + 1]!.from) : src.length;
    const own = src.slice(start, ownEnd);
    const gap = src.slice(ownEnd, next);
    const bid = `b${i}`;
    const t = b.token;
    const mermaid =
      t?.type === "fence" && t.info.trim().split(/\s+/)[0]?.toLowerCase() === "mermaid";
    let node: PMNode | null = null;
    let refs = "";
    if (t && MODELLED.has(t.type) && !mermaid) {
      // A block with a reference link (`[text][label]`) stays as written: parsed alone it would lose the link.
      const usesReferences =
        definitions !== "" &&
        linkCount(md.parse(own, {})) !==
          linkCount(md.parse(own, { references: { ...references } }));
      if (usesReferences) refs = definitions;
      else
        try {
          const parsed = withTasks(blockParser.parse(own, { footnotes: noteEnv(notes) }));
          if (parsed.childCount === 1) {
            const only = parsed.firstChild!;
            const attrs: Record<string, unknown> = { ...only.attrs, bid, line: b.from };
            // A setext heading keeps its underline as written.
            if (only.type === schema.nodes.heading && only.attrs.markup !== "#")
              attrs.markup = own.trimEnd().split("\n").pop()!.trim();
            // A table keeps how it was written (`tableText`).
            if (only.type === schema.nodes.table) Object.assign(attrs, tableFormat(own));
            node = only.type.create(attrs, only.content, only.marks);
          }
        } catch {
          node = null; // an inline construct the editor does not model: the block stays as written
        }
    }
    node ??= schema.nodes.raw.create({ source: own, refs, bid, line: b.from });
    originals.set(bid, { node, own, gap });
    content.push(node);
  });
  if (content.length === 0) content.push(schema.nodes.paragraph.create());
  const prefix = blocks.length > 0 ? src.slice(0, at(blocks[0]!.from)) : src;
  return {
    doc: schema.nodes.doc.create(null, content),
    prefix,
    originals,
    eol,
    references,
    notes,
  };
}

/** The node as a top-level block of its own, without its place in the source or its setext underline's length (for
 * comparing). */
const unplaced = (n: PMNode) =>
  n.type.create(
    {
      ...n.attrs,
      bid: null,
      line: null,
      ...(n.type === schema.nodes.heading ? { markup: String(n.attrs.markup)[0] } : {}),
      ...(n.type === schema.nodes.table ? { format: "padded", delim: "" } : {}),
    },
    n.content,
    n.marks,
  );

/** Whether `text`, parsed again in the document, is `node`. Raw HTML is read as such (T-INV-66), so text that would
 * turn into HTML (`<b>` typed as text) does not mean the node and is written escaped. */
function means(text: string, node: PMNode, parsed: Parsed): boolean {
  try {
    const again = withTasks(
      blockParser.parse(text, {
        references: { ...parsed.references },
        footnotes: noteEnv(parsed.notes),
      }),
    );
    return again.childCount === 1 && unplaced(again.firstChild!).eq(unplaced(node));
  } catch {
    return false;
  }
}

/** An edited or new block as Markdown: the first candidate (closest to how blocks are written) that means the same as
 * the node; the plainest form otherwise. */
function writeBlock(node: PMNode, parsed: Parsed): string {
  const one = schema.nodes.doc.create(null, [node]);
  if (node.type === schema.nodes.raw) return ASWRITTEN.serialize(one).replace(/\n+$/, "");
  for (const s of [ASWRITTEN, ASWRITTEN_SAFE, PLAIN_SAFE]) {
    const full = s.serialize(one).replace(/\n+$/, "");
    for (const candidate of [unescape(full), full])
      if (means(candidate, node, parsed)) return candidate;
  }
  return JOINED_SAFE.serialize(one).replace(/\n+$/, "");
}

const endsWithBlank = (s: string) => /\n[ \t]*\r?\n$/.test(s) || s === "";

/** The editor document as Markdown: unchanged blocks as they were written, edited and new ones serialized. */
export function serializeDoc(doc: PMNode, parsed: Parsed): string {
  // Nothing written into an empty document: it stays as it was.
  if (
    doc.childCount === 1 &&
    doc.firstChild!.attrs.bid === null &&
    doc.firstChild!.content.size === 0
  )
    return parsed.originals.size === 0 ? parsed.prefix : "";
  const { eol } = parsed;
  const used = new Set<string>();
  // `kept`: the block id when the node is still the original block's kind (its separation from the next original
  // block still holds).
  const parts: { text: string; kept: string | null }[] = [];
  doc.forEach((node, _offset, index) => {
    const last = index === doc.childCount - 1;
    const bid = node.attrs.bid as string | null;
    const original = bid !== null && !used.has(bid) ? parsed.originals.get(bid) : undefined;
    if (bid !== null) used.add(bid);
    if (original && node.eq(original.node)) {
      parts.push({ text: original.own + original.gap, kept: bid });
    } else {
      const written = writeBlock(node, parsed).replace(/\r?\n/g, eol);
      parts.push({
        // The line break and blank lines that followed the original block (markdown-it may count blank lines as the
        // block's own), and the blank lines before the next block.
        text: original
          ? written + original.own.match(/(\r?\n)*$/)![0] + original.gap
          : `${written}${eol}${last ? "" : eol}`,
        kept: original && original.node.type === node.type ? bid : null,
      });
    }
  });
  let out = parsed.prefix;
  parts.forEach((part, i) => {
    let text = part.text;
    const next = parts[i + 1];
    // Two blocks never run together: a block followed by another ends with a blank line — unless both are the
    // blocks they were, in the same order, in the source (then the source's own separation stays).
    const neighbours =
      next !== undefined &&
      part.kept !== null &&
      next.kept !== null &&
      Number(next.kept.slice(1)) === Number(part.kept.slice(1)) + 1;
    if (next !== undefined && !neighbours && !endsWithBlank(text))
      text += text.endsWith("\n") ? eol : eol + eol;
    out += text;
  });
  return out;
}
