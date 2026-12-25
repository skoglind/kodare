// Mermaid draws in a sealed frame (`mermaidFrame.ts`); every SVG goes through `sanitizeSvg` before insertion. It draws with
// fixed colours, so a theme switch redraws. One diagram set is drawn at a time, so a redraw never interleaves with a draw in
// the old theme.
import { errorText } from "../../../ipc/errors";
import type { Theme } from "../../../ipc/types";
import { themeStore } from "../../appearance";
import { drawInFrame, type MermaidTheme } from "./mermaidFrame";
import { sanitizeSvg } from "./render";

const MAX_DIAGRAMS = 30;

const mermaidThemeOf = (theme: Theme): MermaidTheme => (theme === "light" ? "default" : "dark");

/** For the redraw on a theme switch; dropped once it left the page. */
const drawn = new Map<ParentNode, { sources: string[]; first: number }>();
/** The draws, in order. */
let queue: Promise<void> = Promise.resolve();
let following = false;

const gone = (container: ParentNode) => container instanceof Node && !container.isConnected;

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

function appClasses(): Set<string> {
  const names = new Set<string>();
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if ("selectorText" in rule) {
        for (const m of String(rule.selectorText).matchAll(/\.(-?[_a-zA-Z][\w-]*)/g))
          names.add(m[1]!);
      }
      if ("cssRules" in rule) walk(rule.cssRules as CSSRuleList);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules);
    } catch {
      // A sheet from another origin cannot be read; the app has none.
    }
  }
  return names;
}

/** It has no class that the app's own style sheets select. */
function safeSvg(svg: string): string {
  const holder = document.createElement("div");
  holder.innerHTML = sanitizeSvg(svg);
  const app = appClasses();
  for (const el of holder.querySelectorAll("[class]")) {
    const kept = [...el.classList].filter((c) => !app.has(c));
    if (kept.length > 0) el.setAttribute("class", kept.join(" "));
    else el.removeAttribute("class");
  }
  return holder.innerHTML;
}

/** The first word that is not a comment or front matter, such as "flowchart" or "sequenceDiagram". */
const kindOf = (source: string): string =>
  /^(?:---\n[\s\S]*?\n---\n|\s+|%%.*\n)*([\w-]+)/.exec(source)?.[1] ?? "";

/** Its own size: squeezed to the page's width its text cannot be read. Its name is its title, else its kind. */
function asPicture(svg: SVGSVGElement, source: string): void {
  const [, , width, height] = (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (width && height) {
    svg.style.maxWidth = "none";
    svg.setAttribute("width", String(Math.ceil(width)));
    svg.setAttribute("height", String(Math.ceil(height)));
  }
  const title = svg.querySelector("title")?.textContent?.trim();
  svg.setAttribute("role", "img");
  svg.removeAttribute("aria-roledescription");
  svg.setAttribute("aria-label", title || `Diagram: ${kindOf(source)}`);
}

/** `first` is the document-wide number of `sources[0]`: the cap counts the whole document. */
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
  // A preview's shadow root stays while its text is drawn anew.
  const owner = container instanceof Node ? container.getRootNode() : container;
  for (const el of container.querySelectorAll<HTMLElement>(".md-mermaid[data-mermaid-index]")) {
    const index = Number(el.dataset.mermaidIndex);
    const source = sources[index];
    if (source === undefined || !el.isConnected) continue;
    if (first + index >= MAX_DIAGRAMS) {
      const note = document.createElement("p");
      note.className = "md-mermaid-error";
      note.textContent = `Not drawn: only the first ${MAX_DIAGRAMS} diagrams are`;
      el.replaceChildren(note);
      continue;
    }
    try {
      const theme = mermaidThemeOf(themeStore.getState().theme);
      el.innerHTML = safeSvg(await drawInFrame(owner, theme, source));
      const drawing = el.querySelector("svg");
      if (drawing) asPicture(drawing, source);
    } catch (e) {
      el.replaceChildren();
      const pre = document.createElement("pre");
      pre.className = "md-code md-mermaid-error";
      pre.textContent = source;
      const note = document.createElement("p");
      note.className = "md-mermaid-error";
      note.textContent = `Could not draw the diagram: ${errorText(e)}`;
      el.append(note, pre);
    }
  }
}
