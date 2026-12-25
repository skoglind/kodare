// Against "Trojan Source": the characters of `text/visible.ts`, named instead of replaced.
import { highlightSpecialChars } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { HIDDEN } from "../../text/visible";

/** CodeMirror marks other control characters by its own list. */
const NAMES: Record<number, string> = {
  0x00ad: "soft hyphen",
  0x061c: "Arabic letter mark",
  0x180e: "Mongolian vowel separator",
  0x200b: "zero width space",
  0x200c: "zero width non-joiner",
  0x200d: "zero width joiner",
  0x200e: "left-to-right mark",
  0x200f: "right-to-left mark",
  0x2028: "line separator",
  0x2029: "paragraph separator",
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

/** A fresh expression each time: `g` keeps state. */
export const hiddenChars = (): RegExp => new RegExp(HIDDEN, "gu");

export const codeOf = (code: number): string =>
  `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;

function describeHidden(code: number): string {
  const name = code >= 0xe0000 ? "tag character" : NAMES[code];
  return name ? `Hidden character: ${name} (${codeOf(code)})` : `Hidden character ${codeOf(code)}`;
}

export function specialCharsExtension(): Extension {
  return highlightSpecialChars({
    addSpecialChars: new RegExp(HIDDEN, "u"),
    render: (code, description, placeholder) => {
      const label =
        code in NAMES || code >= 0xe0000
          ? describeHidden(code)
          : (description ?? describeHidden(code));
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
const ANY = new RegExp(HIDDEN, "u");

/**
 * `html` is sanitized already. The characters themselves are gone, so nothing is reordered; `title`
 * / `alt` get `visible()`'s \uFFFD.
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
