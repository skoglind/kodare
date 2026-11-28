// Markdown → sanitized HTML for the preview (REQ-DOC-07, REQ-SEC-05..08; AC-M3-20..22; D-043).
//
// Layer 1: markdown-it with raw HTML disabled — `<script>` or `<img onerror>` in the source become text.
// Layer 2: DOMPurify with a strict allowlist on the generated HTML.
// Layer 3: the app's CSP (no inline script, no event-handler attributes, no `javascript:`); the preview itself is a
// shadow root in the main page (MarkdownPreview.tsx; D-043, B-003).
// Remote images are never requested (a placeholder shows the URL); project images get a `data-src-path` the preview
// fills with a `blob:` URL; Mermaid fences become placeholders rendered later, their SVG sanitized separately.
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import type { Parser } from "@lezer/common";
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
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
}

const parsers: Record<string, () => Parser> = {
  json: () => json().language.parser,
  js: () => javascript().language.parser,
  javascript: () => javascript().language.parser,
  jsx: () => javascript({ jsx: true }).language.parser,
  ts: () => javascript({ typescript: true }).language.parser,
  typescript: () => javascript({ typescript: true }).language.parser,
  tsx: () => javascript({ typescript: true, jsx: true }).language.parser,
  rust: () => rust().language.parser,
  rs: () => rust().language.parser,
  python: () => python().language.parser,
  py: () => python().language.parser,
  sql: () => sql().language.parser,
  yaml: () => yaml().language.parser,
  yml: () => yaml().language.parser,
  toml: () => StreamLanguage.define(toml).parser,
  sh: () => StreamLanguage.define(shell).parser,
  bash: () => StreamLanguage.define(shell).parser,
  shell: () => StreamLanguage.define(shell).parser,
  zsh: () => StreamLanguage.define(shell).parser,
};

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Code highlighted with the same Lezer grammars as the editor (`tok-*` classes). */
export function highlightFence(code: string, lang: string): string {
  const make = parsers[lang.toLowerCase()];
  if (!make) return escape(code);
  let out = "";
  highlightCode(
    code,
    make().parse(code),
    classHighlighter,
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

function createParser(
  docPath: string | null,
  out: { headings: Heading[]; mermaid: string[] },
  tasks: boolean,
) {
  // linkify: GFM autolinks (`www.…`, bare URLs); their hrefs pass the same filters (F-T-M3-09-12).
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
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
      if (t.type === "heading_open") {
        const inline = tokens[i + 1]!;
        const text = inline.children?.map((c) => c.content).join("") ?? inline.content;
        const id = slug(text);
        t.attrSet("id", id);
        out.headings.push({ level: Number(t.tag.slice(1)), text, id });
      }
      if (t.type === "inline" && tokens[i - 2]?.type === "list_item_open") {
        const first = t.children?.[0];
        const m = first?.type === "text" ? /^\[([ xX])\]\s+/.exec(first.content) : null;
        if (first && m) {
          first.content = first.content.slice(m[0].length);
          const box = new state.Token("html_inline", "", 0);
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
    if (lang.toLowerCase() === "mermaid") {
      out.mermaid.push(t.content);
      return `<div class="md-mermaid" data-mermaid-index="${out.mermaid.length - 1}"${line}></div>\n`;
    }
    const cls = lang ? ` class="language-${escape(lang)}"` : "";
    return `<pre class="md-code"${line}><code${cls}>${highlightFence(t.content, lang)}</code></pre>\n`;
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
];

let hooked = false;
function hookOnce() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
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

/** Mermaid's SVG, sanitized before insertion (ADR-0006, AC-M3-22): SVG profile, no foreignObject, no scripts,
 * event handlers or javascript: links. */
export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "script", "iframe", "a"],
    FORBID_ATTR: ["href", "xlink:href"],
  });
}

/** Renders a document for the preview; `tasks`: task-list checkboxes can be clicked (an editable document). */
export function renderMarkdown(source: string, docPath: string | null, tasks = false): Rendered {
  const out = { headings: [] as Heading[], mermaid: [] as string[] };
  const html = createParser(docPath, out, tasks).render(source);
  return { html: sanitizeHtml(html), headings: out.headings, mermaid: out.mermaid };
}
