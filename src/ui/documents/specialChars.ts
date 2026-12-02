// Bidirectional controls and invisible characters made visible (SEC-16, DOC-05; "Trojan Source"): code a repository
// or a pull request supplies could otherwise reorder or hide text on screen. The editor marks them with CodeMirror's
// special-character widget (the character stays in the text, only its display is replaced); rendered Markdown (the
// preview, pull requests, Jira, decisions) shows a small "U+202E" badge in its place, after sanitizing; the editable
// preview keeps the character but isolates it and shows the same badge (WysiwygPreview.tsx).
//
// Zero-width (non-)joiners are part of Persian and Indic writing and of emoji sequences: they are marked only before an
// ASCII character or at the end of a line, where they are never needed and could hide a difference in a name. (A
// look-ahead only: older WebKitGTK builds have no look-behind, and a pattern they cannot compile would stop the editor.)
import { highlightSpecialChars } from "@codemirror/view";
import type { Extension } from "@codemirror/state";

/** Names of the characters marked here (CodeMirror marks other control characters by its own list). */
const NAMES: Record<number, string> = {
  0x061c: "Arabic letter mark",
  0x200b: "zero width space",
  0x200c: "zero width non-joiner",
  0x200d: "zero width joiner",
  0x200e: "left-to-right mark",
  0x200f: "right-to-left mark",
  0x202a: "left-to-right embedding",
  0x202b: "right-to-left embedding",
  0x202c: "pop directional formatting",
  0x202d: "left-to-right override",
  0x202e: "right-to-left override",
  0x2060: "word joiner",
  0x2061: "function application",
  0x2062: "invisible times",
  0x2063: "invisible separator",
  0x2064: "invisible plus",
  0x2066: "left-to-right isolate",
  0x2067: "right-to-left isolate",
  0x2068: "first strong isolate",
  0x2069: "pop directional isolate",
  0xfeff: "zero width no-break space",
};

const ALWAYS = "[\\u061c\\u200b\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff]";
const JOINERS = "[\\u200c\\u200d](?![^\\u0000-\\u007f])";
const SOURCE = `${ALWAYS}|${JOINERS}`;

/** One of the characters shown as hidden (a fresh expression: `g` keeps state). */
export const hiddenChars = (): RegExp => new RegExp(SOURCE, "gu");

/** "U+202E" for a code point. */
export const codeOf = (code: number): string =>
  `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;

/** What a marked character is, for its tooltip and screen readers: "Hidden character: right-to-left override
 * (U+202E)". */
export function describeHidden(code: number): string {
  const name = NAMES[code];
  return name ? `Hidden character: ${name} (${codeOf(code)})` : `Hidden character ${codeOf(code)}`;
}

/** The editor's marking: CodeMirror's control characters plus the bidirectional and invisible ones above, each a red
 * placeholder (`.cm-specialChar`) with its name. */
export function specialCharsExtension(): Extension {
  return highlightSpecialChars({
    addSpecialChars: new RegExp(SOURCE, "u"),
    render: (code, description, placeholder) => {
      const label = code in NAMES ? describeHidden(code) : (description ?? describeHidden(code));
      const span = document.createElement("span");
      span.className = "cm-specialChar";
      span.textContent = placeholder;
      span.title = label;
      span.setAttribute("aria-label", label);
      return span;
    },
  });
}

/** Quick test before the DOM work (most texts have none). */
const ANY = new RegExp(SOURCE, "u");

/**
 * Sanitized HTML with every hidden character in its text replaced by a badge (`<span class="md-hidden-char">`, its
 * code as text and its name as title), and removed from `title` / `alt` attributes (the \uFFFD of `visible()`). The
 * characters themselves are gone, so nothing is reordered. HTML without any is returned as it is.
 */
export function markHiddenInHtml(html: string): string {
  if (!ANY.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  const root = template.content;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  for (const text of texts) {
    const value = text.data;
    const re = hiddenChars();
    let last = 0;
    let parts: (string | HTMLElement)[] | null = null;
    for (let m = re.exec(value); m; m = re.exec(value)) {
      parts ??= [];
      if (m.index > last) parts.push(value.slice(last, m.index));
      const code = m[0].codePointAt(0)!;
      const badge = document.createElement("span");
      badge.className = "md-hidden-char";
      badge.title = describeHidden(code);
      badge.textContent = codeOf(code);
      parts.push(badge);
      last = m.index + m[0].length;
    }
    if (!parts) continue;
    if (last < value.length) parts.push(value.slice(last));
    text.replaceWith(...parts);
  }
  for (const el of root.querySelectorAll("[title], [alt]")) {
    for (const attr of ["title", "alt"]) {
      const v = el.getAttribute(attr);
      if (v !== null && ANY.test(v) && !el.classList.contains("md-hidden-char"))
        el.setAttribute(attr, v.replace(hiddenChars(), "\uFFFD"));
    }
  }
  return template.innerHTML;
}

/** The hidden characters of `text`: their offsets and codes (the editable preview's decorations). */
export function findHidden(text: string): { at: number; code: number; length: number }[] {
  const found: { at: number; code: number; length: number }[] = [];
  const re = hiddenChars();
  for (let m = re.exec(text); m; m = re.exec(text))
    found.push({ at: m.index, code: m[0].codePointAt(0)!, length: m[0].length });
  return found;
}
