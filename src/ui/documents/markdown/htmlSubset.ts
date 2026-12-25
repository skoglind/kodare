// The first of three layers: an allowed tag is written anew with only its allowed attributes, never
// copied from the source, and everything else stays text. DOMPurify (render.ts) and the app's CSP
// stand behind it.
import { escapeHtml } from "./escapeHtml";
import { classifyImage } from "../../../state/links";

const HTML_SUBSET: Readonly<Record<string, readonly string[]>> = {
  br: [],
  details: ["open"],
  summary: [],
  kbd: [],
  sub: [],
  sup: [],
  img: ["src", "alt", "align"],
  p: ["align"],
  div: ["align"],
  h1: ["align"],
  h2: ["align"],
  h3: ["align"],
  h4: ["align"],
  h5: ["align"],
  h6: ["align"],
};

const VOID = new Set(["br", "img"]);
export const ALIGN = /^(left|center|right|justify)$/i;

// CommonMark's tag syntax, as markdown-it finds raw HTML. Sticky: each is tried at one position.
const OPEN =
  /<([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^"'=<>`\s]+|'[^']*'|"[^"]*"))?)*)\s*(\/?)>/y;
const CLOSE = /<\/([A-Za-z][A-Za-z0-9-]*)\s*>/y;
/**
 * `<!-->` and `<!--->` are comments too (CommonMark 0.31). An unterminated comment is not one: it
 * shows as text.
 */
const COMMENT = /<!--(?:>|->|[\s\S]*?-->)/y;
const ATTR = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:([^"'=<>`\s]+)|'([^']*)'|"([^"]*)"))?/g;

/** Character references stay (`&nbsp;`, `&#169;`), anything else that HTML reads is escaped. */
const escapeText = (s: string) =>
  s
    .replace(/&(?!(?:[A-Za-z][A-Za-z0-9]{0,31}|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** The common references only; others stay as written. */
function decode(s: string): string {
  return s.replace(/&(#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z]+);/g, (m, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref] ?? m;
    const code =
      ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      ? String.fromCodePoint(code)
      : "�";
  });
}

function attrsOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    // The first one counts, as in HTML.
    if (!out.has(name)) out.set(name, decode(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return out;
}

/** Null when the tag is not allowed. */
function openTag(name: string, attrText: string, docPath: string | null): string | null {
  const allowed = HTML_SUBSET[name];
  if (!allowed) return null;
  const attrs = attrsOf(attrText);
  let out = "";
  for (const a of allowed) {
    const value = attrs.get(a);
    if (value === undefined || a === "src" || a === "alt") continue;
    if (a === "align" && ALIGN.test(value.trim())) out += ` align="${value.trim().toLowerCase()}"`;
    if (a === "open") out += " open";
  }
  if (name !== "img") return `<${name}${out}>`;
  // A file in the project only, filled in later through the backend; a remote one is never
  // requested.
  const alt = attrs.get("alt") ?? "";
  const src = classifyImage(docPath, attrs.get("src") ?? "");
  if (src.kind === "file")
    return `<img data-src-path="${escapeHtml(src.path)}" alt="${escapeHtml(alt)}"${out}>`;
  if (src.kind === "remote")
    return `<span class="md-remote-image" title="${escapeHtml(src.url)}">Remote image not loaded: ${escapeHtml(src.url)}</span>`;
  return `<span class="md-blocked-image">[image: ${escapeHtml(alt)}]</span>`;
}

interface Subset {
  html: string;
  /** 0: the source shows as text, or was only comments. */
  tags: number;
}

export function htmlSubset(src: string, docPath: string | null): Subset {
  let html = "";
  let tags = 0;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      html += escapeText(src.slice(i));
      break;
    }
    html += escapeText(src.slice(i, lt));
    let m: RegExpExecArray | null;
    COMMENT.lastIndex = OPEN.lastIndex = CLOSE.lastIndex = lt;
    if ((m = COMMENT.exec(src))) {
      i = lt + m[0].length;
      continue;
    }
    if ((m = OPEN.exec(src))) {
      const tag = openTag(m[1]!.toLowerCase(), m[2] ?? "", docPath);
      if (tag === null) html += escapeText(m[0]);
      else {
        html += tag;
        tags++;
      }
      i = lt + m[0].length;
      continue;
    }
    if ((m = CLOSE.exec(src))) {
      const name = m[1]!.toLowerCase();
      if (HTML_SUBSET[name] && !VOID.has(name)) {
        html += `</${name}>`;
        tags++;
      } else html += escapeText(m[0]);
      i = lt + m[0].length;
      continue;
    }
    html += "&lt;";
    i = lt + 1;
  }
  return { html, tags };
}
