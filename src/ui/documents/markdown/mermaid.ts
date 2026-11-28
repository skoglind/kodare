// Mermaid diagrams in the preview (ADR-0006, AC-M3-20, -22): Mermaid is loaded only when a document has a `mermaid`
// fence; strict security, no HTML labels; every SVG goes through `sanitizeSvg` before insertion. A diagram that fails
// shows its source and the error.
import { sanitizeSvg } from "./render";

type Mermaid = (typeof import("mermaid"))["default"];
let loading: Promise<Mermaid> | null = null;
let counter = 0;
/** Diagrams drawn per document. */
export const MAX_DIAGRAMS = 30;

function load(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      theme: "dark",
    });
    return mermaid;
  });
  return loading;
}

/**
 * `css` without its at-rules (`@keyframes`, `@import`, `@font-face`, `@media`, …), blocks and statements alike.
 * Mermaid scopes its rules under the diagram's id but leaves keyframe names global, and a diagram's `themeCSS` can add
 * its own; in the main page (the editable preview) a `@keyframes tab-busy` would replace Kodare's (F-M13-S-02).
 */
export function withoutAtRules(css: string): string {
  let out = "";
  let i = 0;
  const n = css.length;
  // Skips a string or comment starting at `j`; returns the index after it (or `j` when there is none).
  const skip = (j: number): number => {
    const c = css[j];
    if (c === '"' || c === "'") {
      let k = j + 1;
      while (k < n && css[k] !== c) k += css[k] === "\\" ? 2 : 1;
      return k + 1;
    }
    if (c === "/" && css[j + 1] === "*") {
      const end = css.indexOf("*/", j + 2);
      return end < 0 ? n : end + 2;
    }
    return j;
  };
  while (i < n) {
    const after = skip(i);
    if (after !== i) {
      out += css.slice(i, after);
      i = after;
      continue;
    }
    if (css[i] !== "@") {
      out += css[i];
      i++;
      continue;
    }
    // An at-rule: up to its `;`, or its `{ … }` block with nested braces.
    let depth = 0;
    let j = i + 1;
    while (j < n) {
      const k = skip(j);
      if (k !== j) {
        j = k;
        continue;
      }
      const c = css[j];
      if (c === ";" && depth === 0) {
        j++;
        break;
      }
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth <= 0) {
          j++;
          break;
        }
      }
      j++;
    }
    i = j;
  }
  return out;
}

/** A sanitized diagram whose `<style>` elements hold no at-rules (F-M13-S-02). */
function safeSvg(svg: string): string {
  const holder = document.createElement("div");
  holder.innerHTML = sanitizeSvg(svg);
  for (const style of holder.querySelectorAll("style"))
    style.textContent = withoutAtRules(style.textContent ?? "");
  return holder.innerHTML;
}

/**
 * Fills the `.md-mermaid` placeholders inside `container` with diagrams for `sources`. `first` is the document-wide
 * number of `sources[0]`: a raw block of the editable preview renders alone, and the cap counts the whole document
 * (F-M13-S-01).
 */
export async function renderDiagrams(
  container: ParentNode,
  sources: string[],
  first = 0,
): Promise<void> {
  if (sources.length === 0) return;
  let mermaid: Mermaid | null = null;
  let loadError: unknown = null;
  try {
    mermaid = await load();
  } catch (e) {
    loading = null;
    loadError = e;
  }
  for (const el of container.querySelectorAll<HTMLElement>(".md-mermaid[data-mermaid-index]")) {
    const index = Number(el.dataset.mermaidIndex);
    const source = sources[index];
    if (source === undefined || !el.isConnected) continue;
    // A document with very many diagrams draws the first ones only (F-M3-S-02).
    if (first + index >= MAX_DIAGRAMS) {
      const note = document.createElement("p");
      note.className = "md-mermaid-error";
      note.textContent = `Not drawn: only the first ${MAX_DIAGRAMS} diagrams of a document are drawn.`;
      el.replaceChildren(note);
      continue;
    }
    try {
      if (!mermaid) throw loadError;
      const { svg } = await mermaid.render(`kodare-mermaid-${++counter}`, source);
      el.innerHTML = safeSvg(svg);
    } catch (e) {
      el.replaceChildren();
      const pre = document.createElement("pre");
      pre.className = "md-code md-mermaid-error";
      pre.textContent = source;
      const note = document.createElement("p");
      note.className = "md-mermaid-error";
      note.textContent = `The diagram could not be drawn: ${e instanceof Error ? e.message : String(e)}`;
      el.append(note, pre);
    }
  }
}
