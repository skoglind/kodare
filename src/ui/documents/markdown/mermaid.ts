// Mermaid diagrams in the preview (ADR-0006, AC-M3-20, -22): Mermaid is loaded only when a document has a `mermaid`
// fence; strict security, no HTML labels; every SVG goes through `sanitizeSvg` before insertion. A diagram that fails
// shows its source and the error.
//
// Theme (T-THEME-d, TH-04): Mermaid draws with fixed colours, `dark` or (light) `default`, chosen when it is
// initialised. A switch of the window's theme initialises it again and redraws, live, every diagram still on the page
// (the previews' containers are remembered with what they drew); a preview that is not mounted draws in the new theme
// when it is shown. One diagram set is drawn at a time, so a redraw never interleaves with a draw in the old theme.
import type { Theme } from "../../../ipc/types";
import { themeStore } from "../../appearance";
import { sanitizeSvg } from "./render";

type Mermaid = (typeof import("mermaid"))["default"];
let loading: Promise<Mermaid> | null = null;
let counter = 0;
/** Diagrams drawn per document. */
export const MAX_DIAGRAMS = 30;

/** Mermaid's theme for the window's theme. */
export const mermaidThemeOf = (theme: Theme): "dark" | "default" =>
  theme === "light" ? "default" : "dark";

/** The theme Mermaid was last initialised with. */
let configuredFor: Theme | null = null;

function configure(mermaid: Mermaid, theme: Theme): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    theme: mermaidThemeOf(theme),
  });
  configuredFor = theme;
}

function load(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: mermaid }) => {
    configure(mermaid, themeStore.getState().theme);
    return mermaid;
  });
  return loading;
}

/** What each preview container drew last, for the redraw on a theme switch (dropped once it left the page). */
const drawn = new Map<ParentNode, { sources: string[]; first: number }>();
/** The draws, in order. */
let queue: Promise<void> = Promise.resolve();
let following = false;

const gone = (container: ParentNode) => container instanceof Node && !container.isConnected;

/** From the first draw on: a theme switch redraws every remembered diagram still on the page. */
function follow(): void {
  if (following) return;
  following = true;
  themeStore.subscribe((now, before) => {
    if (now.theme === before.theme) return;
    for (const [container, { sources, first }] of drawn) {
      if (gone(container)) drawn.delete(container);
      else void renderDiagrams(container, sources, first);
    }
  });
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
  const skip = (j: number): number => skipQuoted(css, j);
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

/** Index after the string or comment at `j` in `css` (`j` when there is none). */
function skipQuoted(css: string, j: number): number {
  const c = css[j];
  if (c === '"' || c === "'") {
    let k = j + 1;
    while (k < css.length && css[k] !== c) k += css[k] === "\\" ? 2 : 1;
    return k + 1;
  }
  if (c === "/" && css[j + 1] === "*") {
    const end = css.indexOf("*/", j + 2);
    return end < 0 ? css.length : end + 2;
  }
  return j;
}

/** `sel` reaches only the diagram and what is inside it: it starts with `#id` and has no sibling combinator at its
 * top level (`#id ~ *` would style Kodare's elements next to the diagram). */
function insideDiagram(sel: string, id: string): boolean {
  const s = sel.trim();
  const head = `#${id}`;
  // The id ends there (`#kodare-mermaid-10`, `#…-1\30` or `#…-1é` name other elements).
  if (!s.startsWith(head) || !/^($|[\s.:[>])/.test(s.slice(head.length))) return false;
  let depth = 0;
  for (let i = head.length; i < s.length; i++) {
    const after = skipQuoted(s, i);
    if (after !== i) {
      i = after - 1;
      continue;
    }
    const c = s[i];
    if (c === "\\") i++;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && (c === "~" || c === "+")) return false;
  }
  return true;
}

/**
 * The rules of `css` (no at-rules left, `withoutAtRules`) whose selectors all stay inside the diagram `#id` (BL-06).
 * Mermaid nests its styles and a diagram's `themeCSS` under the diagram's id, but in the editable preview the SVG is
 * in Kodare's own page: a rule that got out (`body { … }`, `#id ~ *`) would restyle the app. Such a rule is dropped.
 */
export function scopedToDiagram(css: string, id: string): string {
  let out = "";
  let i = 0;
  const n = css.length;
  while (i < n) {
    // A selector list up to its `{`.
    let j = i;
    while (j < n && css[j] !== "{" && css[j] !== "}") {
      const k = skipQuoted(css, j);
      j = k !== j ? k : j + 1;
    }
    if (j >= n) break;
    if (css[j] === "}") {
      i = j + 1; // a stray brace
      continue;
    }
    const selectors = css.slice(i, j);
    // Its block, nested braces included. A nested rule (CSS nesting: `#id { & ~ * { … } }`) is dropped with it:
    // Mermaid writes flat rules.
    let depth = 0;
    let nested = false;
    let k = j;
    while (k < n) {
      const q = skipQuoted(css, k);
      if (q !== k) {
        k = q;
        continue;
      }
      if (css[k] === "{") nested ||= ++depth > 1;
      else if (css[k] === "}" && --depth === 0) break;
      k++;
    }
    const block = css.slice(j, k + 1);
    const list = selectors.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!nested && list !== "" && splitTopLevel(list).every((sel) => insideDiagram(sel, id))) {
      out += list + block;
    }
    i = k + 1;
  }
  return out;
}

/** `list` split at its top-level commas (not inside `:is(a, b)` or a string). */
function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const after = skipQuoted(list, i);
    if (after !== i) {
      i = after - 1;
      continue;
    }
    const c = list[i];
    if (c === "\\") i++;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  return parts;
}

/** A sanitized diagram whose `<style>` elements hold no at-rules (F-M13-S-02) and only rules that stay inside the
 * diagram `id` (BL-06). */
function safeSvg(svg: string, id: string): string {
  const holder = document.createElement("div");
  holder.innerHTML = sanitizeSvg(svg);
  for (const style of holder.querySelectorAll("style"))
    style.textContent = scopedToDiagram(withoutAtRules(style.textContent ?? ""), id);
  return holder.innerHTML;
}

/**
 * Fills the `.md-mermaid` placeholders inside `container` with diagrams for `sources`. `first` is the document-wide
 * number of `sources[0]`: a raw block of the editable preview renders alone, and the cap counts the whole document
 * (F-M13-S-01). The container is remembered and drawn again on a theme switch while it is on the page (T-THEME-d).
 */
export function renderDiagrams(container: ParentNode, sources: string[], first = 0): Promise<void> {
  if (sources.length === 0) return Promise.resolve();
  for (const c of drawn.keys()) if (gone(c)) drawn.delete(c);
  drawn.set(container, { sources, first });
  follow();
  const run = queue.then(() => draw(container, sources, first));
  queue = run.catch(() => undefined);
  return run;
}

async function draw(container: ParentNode, sources: string[], first: number): Promise<void> {
  let mermaid: Mermaid | null = null;
  let loadError: unknown = null;
  try {
    mermaid = await load();
    // The theme switched since Mermaid was initialised (also while no diagram was on the page).
    const theme = themeStore.getState().theme;
    if (configuredFor !== theme) configure(mermaid, theme);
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
      const id = `kodare-mermaid-${++counter}`;
      const { svg } = await mermaid.render(id, source);
      el.innerHTML = safeSvg(svg, id);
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
