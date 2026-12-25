import { useEffect, useMemo, useState, type DependencyList } from "react";
import type { Rendered } from "./render";

export function useRendered(compute: () => Rendered, deps: DependencyList): Rendered {
  const [grammars, setGrammars] = useState(0);
  // The caller names what `compute` depends on; `grammars` re-renders after a lazy grammar arrived.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rendered = useMemo(compute, [...deps, grammars]);
  useEffect(() => {
    if (!rendered.pending) return;
    let live = true;
    void rendered.pending.then(() => live && setGrammars((n) => n + 1));
    return () => {
      live = false;
    };
  }, [rendered]);
  return rendered;
}

/**
 * `html` must be sanitized (render.ts). A click on a link never navigates, and WebKit's own menu on
 * a link or image ("Open Link", downloads: past `open_url`) is suppressed.
 */
export function mountHtml(
  host: HTMLElement,
  opts: { css: string; className: string; html: string; onClick(e: Event, root: ShadowRoot): void },
) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const boxes = () => [...root.querySelectorAll<HTMLElement>("input[data-task-line]")];
  const ticked = boxes().indexOf(root.activeElement as HTMLElement);
  const style = document.createElement("style");
  style.textContent = opts.css;
  const body = document.createElement("article");
  body.className = opts.className;
  body.innerHTML = opts.html;
  root.replaceChildren(style, body);
  // A ticked box writes the text anew: the same box keeps the keyboard.
  if (ticked >= 0) boxes()[ticked]?.focus({ preventScroll: true });
  const onClick = (e: Event) => {
    if ((e.target as Element | null)?.closest?.("a")) e.preventDefault();
    opts.onClick(e, root);
  };
  const onContextMenu = (e: Event) => {
    if ((e.target as Element | null)?.closest?.("a, img")) e.preventDefault();
  };
  root.addEventListener("click", onClick);
  root.addEventListener("contextmenu", onContextMenu);
  return {
    body,
    dispose() {
      root.removeEventListener("click", onClick);
      root.removeEventListener("contextmenu", onContextMenu);
    },
  };
}
