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
    text: nodes.text!,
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
    code: marks.code!,
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }],
      toDOM: () => ["s", 0],
    },
  },
});

// The parser: markdown-it as the preview uses it (no raw HTML), without linkify (an edited block keeps bare URLs as
// text, as written). `mdHtml` reads the source as other Markdown tools do (raw HTML on): a written block must not
// turn into HTML there either.
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
const mdHtml = new MarkdownIt({ html: true, linkify: false, typographer: false });

const listIsTight = (tokens: Token[], i: number) => {
  while (++i < tokens.length) if (tokens[i]!.type !== "list_item_open") return tokens[i]!.hidden;
  return false;
};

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

function makeSerializer(style: Style): MarkdownSerializer {
  const d = defaultMarkdownSerializer;
  return new MarkdownSerializer(
    {
      ...d.nodes,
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
        state.text(style.safe && !autolink ? htmlSafe(node.text!) : node.text!, !autolink);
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
  const env: { references?: Record<string, unknown> } = {};
  const tokens = md.parse(src, env);
  const references = env.references ?? {};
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
          const parsed = withTasks(blockParser.parse(own));
          if (parsed.childCount === 1) {
            const only = parsed.firstChild!;
            const attrs: Record<string, unknown> = { ...only.attrs, bid, line: b.from };
            // A setext heading keeps its underline as written.
            if (only.type === schema.nodes.heading && only.attrs.markup !== "#")
              attrs.markup = own.trimEnd().split("\n").pop()!.trim();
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
  return { doc: schema.nodes.doc.create(null, content), prefix, originals, eol, references };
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
    },
    n.content,
    n.marks,
  );

/** Whether `text`, parsed again in the document, is `node` — and is not read as HTML by Markdown tools that allow it
 * (unless the block's source already was). */
function means(text: string, node: PMNode, parsed: Parsed, htmlBefore: boolean): boolean {
  try {
    const again = withTasks(blockParser.parse(text, { references: { ...parsed.references } }));
    if (again.childCount !== 1 || !unplaced(again.firstChild!).eq(unplaced(node))) return false;
  } catch {
    return false;
  }
  return htmlBefore || mdHtml.render(text) === md.render(text);
}

/** An edited or new block as Markdown: the first candidate (closest to how blocks are written) that means the same as
 * the node; the plainest form otherwise. */
function writeBlock(node: PMNode, parsed: Parsed, own: string | null): string {
  const one = schema.nodes.doc.create(null, [node]);
  if (node.type === schema.nodes.raw) return ASWRITTEN.serialize(one).replace(/\n+$/, "");
  const htmlBefore = own !== null && mdHtml.render(own) !== md.render(own);
  for (const s of [ASWRITTEN, ASWRITTEN_SAFE, PLAIN_SAFE]) {
    const full = s.serialize(one).replace(/\n+$/, "");
    for (const candidate of [unescape(full), full])
      if (means(candidate, node, parsed, htmlBefore)) return candidate;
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
      const written = writeBlock(node, parsed, original?.own ?? null).replace(/\r?\n/g, eol);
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
