// Three layers: raw HTML reduced to a fixed subset (htmlSubset.ts), DOMPurify with a strict
// allowlist, the app's CSP. Remote images are never requested; Mermaid's SVG is sanitized
// separately.
import { classHighlighter, highlightCode, tagHighlighter, tags } from "@lezer/highlight";
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";
import { grammarArriving, grammarNow } from "../grammars";
import { languageOfFence } from "../../../state/languages";
import { hiddenChars, markHiddenInHtml } from "../specialChars";
import { escapeHtml } from "./escapeHtml";
import { alerts, footnotes, frontMatter } from "./extensions";
import { ALIGN, htmlSubset } from "./htmlSubset";
import { visible } from "../../../text/visible";
import { classifyImage, DATA_IMAGE } from "../../../state/links";

export interface Heading {
  level: number;
  text: string;
  id: string;
}

export interface Rendered {
  html: string;
  headings: Heading[];
  /** By `data-mermaid-index`. */
  mermaid: string[];
  /**
   * Set when a fence's grammar is still loading: rendering again once it resolves highlights it.
   */
  pending?: Promise<void>;
}

/** `classHighlighter` gives none for markup and built-ins. */
const extraClasses = tagHighlighter([
  { tag: tags.tagName, class: "tok-tagName" },
  { tag: tags.attributeName, class: "tok-attributeName" },
  { tag: tags.attributeValue, class: "tok-attributeValue" },
  { tag: tags.standard(tags.variableName), class: "tok-standard" },
]);

/** A grammar that has not arrived yet gives plain text, and its loading is handed to `pending`. */
export function highlightFence(
  code: string,
  lang: string,
  pending?: (loading: Promise<unknown>) => void,
): string {
  const key = languageOfFence(lang);
  if (!key) return escapeHtml(code);
  const grammar = grammarNow(key);
  if (!grammar) {
    // Not reported once its chunk has failed: rendering again would not change anything.
    const arriving = grammarArriving(key);
    if (arriving) pending?.(arriving);
    return escapeHtml(code);
  }
  let out = "";
  highlightCode(
    code,
    grammar.language.parser.parse(code),
    [classHighlighter, extraClasses],
    (text, classes) => {
      out += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text);
    },
    () => (out += "\n"),
  );
  return out;
}

/**
 * As GitHub: repeats get `-1`, `-2`, never an id already given (`a`, `a`, `a-1` → `a`, `a-1`,
 * `a-1-1`).
 */
function slugger() {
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

interface RenderOptions {
  /** The checkboxes can be clicked. */
  tasks?: boolean;
  /**
   * False for text written by others (pull requests, Jira, decisions): it never reaches Mermaid.
   */
  diagrams?: boolean;
  /** Default: as `diagrams`; text written by others shows all raw HTML as text. */
  html?: boolean;
}

function createParser(
  docPath: string | null,
  out: { headings: Heading[]; mermaid: string[]; loading: Promise<unknown>[] },
  { tasks, diagrams, html }: Required<RenderOptions>,
) {
  const md = new MarkdownIt({ html, linkify: true, typographer: false });
  // linkify-it 6 turned both off: without them a bare `www.example.com` stays text, and
  // `https://user@host` links `https://user` only.
  md.linkify.set({ fuzzyLink: true, urlAuth: true });
  frontMatter(md);
  footnotes(md);
  alerts(md);
  const slug = slugger();

  // `data-line` (0-based) is for the preview's scroll position.
  md.core.ruler.push("kodare", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.map && t.block && (t.nesting === 1 || t.type === "hr" || t.type === "code_block")) {
        t.attrSet("data-line", String(t.map[0]));
      }
      // markdown-it writes `style`, which the sanitizer drops.
      if (t.type === "th_open" || t.type === "td_open") {
        const align = /text-align:(\w+)/.exec(String(t.attrGet("style") ?? ""))?.[1];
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
          // The item's source line says which marker to toggle.
          const where =
            tasks && itemLine !== undefined ? ` data-task-line="${itemLine}"` : " disabled";
          // A list item does not name the box in it.
          const name = t
            .children!.filter((c) => c.type !== "html_inline")
            .map((c) => (c.type === "softbreak" || c.type === "hardbreak" ? " " : c.content))
            .join("");
          box.content = `<input type="checkbox" aria-label="${escapeHtml(visible(name))}"${where}${m[1] === " " ? "" : " checked"}> `;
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
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
    return `<pre class="md-code"${line}><code${cls}>${highlightFence(t.content, lang, (p) => out.loading.push(p))}</code></pre>\n`;
  };

  // A block without any allowed tag shows as a paragraph of text; comments show nothing.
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
    const alt = escapeHtml(t.content);
    const src = classifyImage(docPath, String(t.attrGet("src") ?? ""));
    switch (src.kind) {
      case "remote":
        return `<span class="md-remote-image" title="${escapeHtml(src.url)}">Remote image not loaded: ${escapeHtml(src.url)}</span>`;
      case "data":
        return `<img src="${escapeHtml(src.url)}" alt="${alt}">`;
      case "file":
        return `<img data-src-path="${escapeHtml(src.path)}" alt="${alt}">`;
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

/** DOMPurify's hooks are global. */
let hooked = false;
function hookOnce() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    // Only data:image/…; project images get their blob: URL later, remote ones never.
    if (node.nodeName === "IMG" && data.attrName === "src" && !DATA_IMAGE.test(data.attrValue)) {
      data.keepAttr = false;
    }
    // Only http(s), mailto, anchors and relative paths.
    if (
      data.attrName === "href" &&
      /^[a-z][a-z0-9+.-]*:/i.test(data.attrValue.trim()) &&
      !/^(https?:|mailto:)/i.test(data.attrValue.trim())
    ) {
      data.keepAttr = false;
    }
    if (data.attrName === "align" && !ALIGN.test(data.attrValue)) data.keepAttr = false;
    // Inputs only as the task-list checkboxes.
    if (node.nodeName === "INPUT" && data.attrName === "type" && data.attrValue !== "checkbox")
      data.keepAttr = false;
  });
}

export function sanitizeHtml(html: string): string {
  hookOnce();
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // DOMPurify would drop ids such as "cookie" or "images" that name document properties. The
    // preview's ids stay in its shadow root and never reach `document` or `window`.
    SANITIZE_DOM: false,
  });
}

/**
 * No foreignObject, scripts, event handlers or javascript: links. No style sheets either: they could restyle the app, and
 * Mermaid writes none for a drawing in one theme.
 */
export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "script", "iframe", "a", "style"],
    FORBID_ATTR: ["href", "xlink:href"],
  });
}

export function renderMarkdown(
  source: string,
  docPath: string | null,
  { tasks = false, diagrams = true, html = diagrams }: RenderOptions = {},
): Rendered {
  const out = {
    headings: [] as Heading[],
    mermaid: [] as string[],
    loading: [] as Promise<unknown>[],
  };
  const rendered = createParser(docPath, out, { tasks, diagrams, html }).render(source);
  return {
    // After sanitizing.
    html: markHiddenInHtml(sanitizeHtml(rendered)),
    headings: out.headings.map((h) => ({ ...h, text: h.text.replace(hiddenChars(), "\uFFFD") })),
    mermaid: out.mermaid,
    ...(out.loading.length > 0 && { pending: settled(out.loading) }),
  };
}

/** A grammar that failed to load leaves its fences plain. */
export const settled = (loading: Promise<unknown>[]): Promise<void> =>
  Promise.allSettled(loading).then(() => undefined);
