// Markdown → sanitized HTML for the preview (REQ-DOC-07, REQ-SEC-05..08; AC-M3-20..22; D-043).
//
// Layer 1: markdown-it; raw HTML is reduced to a fixed subset (htmlSubset.ts, DEC-000015 `md_html`): an allowed tag
// is written anew with its allowed attributes only, anything else — `<script>`, `<img onerror>` — becomes text.
// Layer 2: DOMPurify with a strict allowlist on the generated HTML.
// Layer 3: the app's CSP (no inline script, no event-handler attributes, no `javascript:`); the preview itself is a
// shadow root in the main page (MarkdownPreview.tsx; D-043, B-003). HTML that lands in the main page itself (the
// editable preview's raw blocks) uses a stricter profile: no ids, DOM-clobbering checks on, own classes only (BL-06).
// Remote images are never requested (a placeholder shows the URL); project images get a `data-src-path` the preview
// fills with a `blob:` URL; Mermaid fences become placeholders rendered later, their SVG sanitized separately. Front
// matter, footnotes and GitHub alerts: extensions.ts (T-INV-66).
import { classHighlighter, highlightCode, tagHighlighter, tags } from "@lezer/highlight";
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { grammarArriving, grammarNow } from "../grammars";
import { languageOfFence } from "../languages";
import { hiddenChars, markHiddenInHtml } from "../specialChars";
import { alerts, footnotes, frontMatter } from "./extensions";
import { ALIGN, htmlSubset } from "./htmlSubset";
import { classifyImage } from "./links";

export interface Heading {
  level: number;
  text: string;
  id: string;
}

export interface Rendered {
  /** Sanitized HTML for the preview body. */
  html: string;
  headings: Heading[];
  /** Sources of the `mermaid` fences, by `data-mermaid-index`. */
  mermaid: string[];
  /** Set when a fence's grammar is still loading (T-INV-62): those fences are plain until it resolves; rendering
   * again then highlights them. */
  pending?: Promise<void>;
}

/** Classes `classHighlighter` does not give: markup (HTML / XML fences) and built-ins. */
const extraClasses = tagHighlighter([
  { tag: tags.tagName, class: "tok-tagName" },
  { tag: tags.attributeName, class: "tok-attributeName" },
  { tag: tags.attributeValue, class: "tok-attributeValue" },
  { tag: tags.standard(tags.variableName), class: "tok-standard" },
]);

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Code highlighted with the same grammars as the editor (`tok-*` classes; grammars.ts). A grammar loaded on first use
 * that has not arrived yet gives plain text, and its loading is handed to `pending`.
 */
export function highlightFence(
  code: string,
  lang: string,
  pending?: (loading: Promise<unknown>) => void,
): string {
  const key = languageOfFence(lang);
  if (!key) return escape(code);
  const grammar = grammarNow(key);
  if (!grammar) {
    // Not reported once its chunk has failed: rendering again would not change anything.
    const arriving = grammarArriving(key);
    if (arriving) pending?.(arriving);
    return escape(code);
  }
  let out = "";
  highlightCode(
    code,
    grammar.language.parser.parse(code),
    [classHighlighter, extraClasses],
    (text, classes) => {
      out += classes ? `<span class="${classes}">${escape(text)}</span>` : escape(text);
    },
    () => (out += "\n"),
  );
  return out;
}

/** GitHub-like heading ids: lower case, spaces to `-`, punctuation dropped; repeats get `-1`, `-2`, never an id
 * already given (`a`, `a`, `a-1` → `a`, `a-1`, `a-1-1`; F-T-M3-09-08). */
export function slugger() {
  const used = new Set<string>();
  const next = new Map<string, number>();
  return (text: string) => {
    const base =
      text
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s+/g, "-") || "section";
    let id = base;
    let n = next.get(base) ?? 0;
    while (used.has(id)) id = `${base}-${++n}`;
    next.set(base, n);
    used.add(id);
    return id;
  };
}

/** How a text is rendered. */
export interface RenderOptions {
  /** Task-list checkboxes can be clicked (an editable document). */
  tasks?: boolean;
  /** `mermaid` fences become diagrams (default); false shows them as code: text written by others (pull requests,
   * Jira, decision text) never reaches Mermaid (SEC-02, as F-M11-S-04). */
  diagrams?: boolean;
  /** The HTML lands in Kodare's own document, not a shadow root (the editable preview): the main-document sanitize
   * profile (BL-06, `sanitizeForPage`); footnotes are labelled, and every definition is shown (extensions.ts). */
  page?: boolean;
  /** Footnote definitions are shown (default). False for a block rendered with the document's definitions appended
   * (the editable preview's raw blocks that use them): those show as blocks of their own. */
  notes?: boolean;
  /** Raw HTML is read and reduced to the allowed subset (htmlSubset.ts). Default: as `diagrams` — text written by
   * others (pull requests, Jira, decisions) shows all raw HTML as text, as before DEC-000015. */
  html?: boolean;
}

function createParser(
  docPath: string | null,
  out: { headings: Heading[]; mermaid: string[]; loading: Promise<unknown>[] },
  { tasks, diagrams, page, notes, html }: Required<RenderOptions>,
) {
  // linkify: GFM autolinks (`www.…`, bare URLs); their hrefs pass the same filters (F-T-M3-09-12). Raw HTML is read
  // as HTML and reduced to the allowed subset by the rules below (DEC-000015 `md_html`).
  const md = new MarkdownIt({ html, linkify: true, typographer: false });
  frontMatter(md);
  footnotes(md, page ? "page" : "read", notes);
  alerts(md);
  const slug = slugger();

  // Headings get ids for the outline; task-list items get a disabled checkbox; blocks carry their source line
  // (`data-line`, 0-based) for the preview's scroll position (F-T-M3-13-02).
  md.core.ruler.push("kodare", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.map && t.block && (t.nesting === 1 || t.type === "hr" || t.type === "code_block")) {
        t.attrSet("data-line", String(t.map[0]));
      }
      // Table column alignment as `align` (markdown-it writes `style`, which the sanitizer drops).
      if (t.type === "th_open" || t.type === "td_open") {
        const align = /text-align:(\w+)/.exec(t.attrGet("style") ?? "")?.[1];
        t.attrs = (t.attrs ?? []).filter(([name]) => name !== "style");
        if (align) t.attrSet("align", align);
      }
      if (t.type === "heading_open") {
        const inline = tokens[i + 1]!;
        // Raw HTML tags are not part of the heading's text (as on GitHub).
        const text =
          inline.children
            ?.filter((c) => c.type !== "html_inline")
            .map((c) => c.content)
            .join("") ?? inline.content;
        const id = slug(text);
        t.attrSet("id", id);
        out.headings.push({ level: Number(t.tag.slice(1)), text, id });
      }
      if (t.type === "inline" && tokens[i - 2]?.type === "list_item_open") {
        const first = t.children?.[0];
        const m = first?.type === "text" ? /^\[([ xX])\]\s+/.exec(first.content) : null;
        if (first && m) {
          first.content = first.content.slice(m[0].length);
          // Its own token: raw HTML goes through the subset filter, which allows no inputs.
          const box = new state.Token("task_box", "", 0);
          const itemLine = tokens[i - 2]!.map?.[0];
          // Clickable when the document can be changed (`tasks`): the item's source line says which marker to toggle.
          const where =
            tasks && itemLine !== undefined ? ` data-task-line="${itemLine}"` : " disabled";
          box.content = `<input type="checkbox"${where}${m[1] === " " ? "" : " checked"}> `;
          t.children!.unshift(box);
          tokens[i - 2]!.attrJoin("class", "task-list-item");
        }
      }
    }
  });

  md.renderer.rules.fence = (tokens: Token[], idx: number) => {
    const t = tokens[idx]!;
    const lang = t.info.trim().split(/\s+/)[0] ?? "";
    const line = t.map ? ` data-line="${t.map[0]}"` : "";
    if (diagrams && lang.toLowerCase() === "mermaid") {
      out.mermaid.push(t.content);
      return `<div class="md-mermaid" data-mermaid-index="${out.mermaid.length - 1}"${line}></div>\n`;
    }
    const cls = lang ? ` class="language-${escape(lang)}"` : "";
    return `<pre class="md-code"${line}><code${cls}>${highlightFence(t.content, lang, (p) => out.loading.push(p))}</code></pre>\n`;
  };

  // Raw HTML (DEC-000015 `md_html`): the allowed subset; a block without any allowed tag shows as a paragraph of
  // text, as before; comments show nothing.
  md.renderer.rules.html_block = (tokens: Token[], idx: number) => {
    const t = tokens[idx]!;
    const { html, tags } = htmlSubset(t.content, docPath);
    if (tags > 0) return html;
    if (html.trim() === "") return "";
    return `<p${t.map ? ` data-line="${t.map[0]}"` : ""}>${html.trim()}</p>\n`;
  };
  md.renderer.rules.task_box = (tokens: Token[], idx: number) => tokens[idx]!.content;
  md.renderer.rules.html_inline = (tokens: Token[], idx: number) =>
    htmlSubset(tokens[idx]!.content, docPath).html;

  // Front matter (DOC-18): a labelled, highlighted block, not a rule and a heading.
  md.renderer.rules.front_matter = (tokens: Token[], idx: number) => {
    const t = tokens[idx]!;
    const code = highlightFence(t.content.replace(/\n$/, ""), t.info, (p) => out.loading.push(p));
    return (
      `<div class="md-front-matter" data-line="0"><p class="md-front-matter-label">Front matter</p>` +
      `<pre class="md-code"><code class="language-${t.info}">${code}</code></pre></div>\n`
    );
  };

  md.renderer.rules.image = (tokens: Token[], idx: number) => {
    const t = tokens[idx]!;
    const alt = escape(t.content);
    const src = classifyImage(docPath, t.attrGet("src") ?? "");
    switch (src.kind) {
      case "remote":
        return `<span class="md-remote-image" title="${escape(src.url)}">Remote image not loaded: ${escape(src.url)}</span>`;
      case "data":
        return `<img src="${escape(src.url)}" alt="${alt}">`;
      case "file":
        return `<img data-src-path="${escape(src.path)}" alt="${alt}">`;
      case "blocked":
        return `<span class="md-blocked-image">[image: ${alt}]</span>`;
    }
  };
  return md;
}

const ALLOWED_TAGS = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "a",
  "em",
  "strong",
  "code",
  "pre",
  "blockquote",
  "hr",
  "br",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "span",
  "div",
  "img",
  "input",
  "del",
  "s",
  "sup",
  "sub",
  // The raw-HTML subset (htmlSubset.ts) and footnotes.
  "details",
  "summary",
  "kbd",
  "section",
];
const ALLOWED_ATTR = [
  "href",
  "title",
  "alt",
  "id",
  "class",
  "type",
  "checked",
  "disabled",
  "data-src-path",
  "data-mermaid-index",
  "data-line",
  "data-task-line",
  "src",
  "align",
  "start",
  "open",
];

/** Classes the preview itself gives (the markdown-it rules above, the editor's `tok-*` highlighting): the only ones
 * the main-document profile keeps (BL-06). */
const PAGE_CLASS =
  /^(md-code|md-mermaid|md-remote-image|md-blocked-image|task-list-item|tok-[A-Za-z0-9]+|language-[A-Za-z0-9_+#.-]+|md-front-matter|md-front-matter-label|md-alert|md-alert-(note|tip|important|warning|caution)|md-alert-title|footnotes|footnote-item|footnote-ref|footnote-label)$/;

/** Set while `sanitizeForPage` runs (DOMPurify's hooks are global; sanitizing is synchronous). */
let pageProfile = false;
let hooked = false;
function hookOnce() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    // In Kodare's own page a document cannot borrow the app's classes (BL-06).
    if (pageProfile && data.attrName === "class") {
      data.attrValue = data.attrValue
        .split(/\s+/)
        .filter((c) => PAGE_CLASS.test(c))
        .join(" ");
      if (data.attrValue === "") data.keepAttr = false;
    }
    // Images only from data:image/… (project images get their blob: URL later, remote ones never).
    if (
      node.nodeName === "IMG" &&
      data.attrName === "src" &&
      !/^data:image\/(png|gif|jpe?g|webp);/i.test(data.attrValue)
    ) {
      data.keepAttr = false;
    }
    // Links only to http(s), mailto, anchors and relative paths.
    if (
      data.attrName === "href" &&
      /^[a-z][a-z0-9+.-]*:/i.test(data.attrValue.trim()) &&
      !/^(https?:|mailto:)/i.test(data.attrValue.trim())
    ) {
      data.keepAttr = false;
    }
    // Alignment only as a direction (htmlSubset.ts already writes nothing else).
    if (data.attrName === "align" && !ALIGN.test(data.attrValue)) data.keepAttr = false;
    // Inputs only as the task-list checkboxes.
    if (node.nodeName === "INPUT" && data.attrName === "type" && data.attrValue !== "checkbox")
      data.keepAttr = false;
  });
}

/** Strict HTML sanitizing for the preview body. */
export function sanitizeHtml(html: string): string {
  hookOnce();
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // DOMPurify would drop ids such as "cookie" or "images" that name document properties (DOM clobbering). The
    // preview lives in a shadow root, whose ids never reach `document` or `window`, so heading ids stay
    // (F-T-M3-09-04).
    SANITIZE_DOM: false,
  });
}

/**
 * The profile for HTML that lands in Kodare's own document (the editable preview's raw blocks; BL-06, gap M3-08):
 * no `id` or `name` at all, DOMPurify's DOM-clobbering checks on (`SANITIZE_DOM`, and `SANITIZE_NAMED_PROPS` as a
 * second line), and classes only from the preview's own set (`PAGE_CLASS`), so a document can shadow neither
 * `document` / `window` properties nor the app's elements and styles.
 */
export function sanitizeForPage(html: string): string {
  hookOnce();
  pageProfile = true;
  try {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS,
      ALLOWED_ATTR: ALLOWED_ATTR.filter((a) => a !== "id"),
      ALLOW_DATA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      SANITIZE_DOM: true,
      SANITIZE_NAMED_PROPS: true,
    });
  } finally {
    pageProfile = false;
  }
}

/** Mermaid's SVG, sanitized before insertion (ADR-0006, AC-M3-22): SVG profile, no foreignObject, no scripts,
 * event handlers or javascript: links. */
export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "script", "iframe", "a"],
    FORBID_ATTR: ["href", "xlink:href"],
  });
}

/** Renders a document for the preview. */
export function renderMarkdown(
  source: string,
  docPath: string | null,
  {
    tasks = false,
    diagrams = true,
    page = false,
    notes = true,
    html = diagrams,
  }: RenderOptions = {},
): Rendered {
  const out = {
    headings: [] as Heading[],
    mermaid: [] as string[],
    loading: [] as Promise<unknown>[],
  };
  const rendered = createParser(docPath, out, { tasks, diagrams, page, notes, html }).render(
    source,
  );
  return {
    // Bidirectional and invisible characters become visible badges after sanitizing (SEC-16, specialChars.ts).
    html: markHiddenInHtml(page ? sanitizeForPage(rendered) : sanitizeHtml(rendered)),
    headings: out.headings.map((h) => ({ ...h, text: h.text.replace(hiddenChars(), "\uFFFD") })),
    mermaid: out.mermaid,
    ...(out.loading.length > 0 && { pending: settled(out.loading) }),
  };
}

/** Resolves once every promise has settled (a grammar that failed to load leaves its fences plain). */
export const settled = (loading: Promise<unknown>[]): Promise<void> =>
  Promise.allSettled(loading).then(() => undefined);
