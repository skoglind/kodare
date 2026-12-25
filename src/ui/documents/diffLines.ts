// Which lines of a diff the user chose, and what they are called: `path:line`.
import type { DiffRow } from "./DiffView";

function lineOf(pre: Element, node: Node, offset: number, end: boolean): Element | null {
  if (node === pre) return pre.children[end ? offset - 1 : offset] ?? null;
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest("[data-line]") ?? null;
}

/** The first and the last line the selection has text of; null without one in `pre`. */
export function selectedLines(pre: Element): [number, number] | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!pre.contains(range.commonAncestorContainer)) return null;
  const first = lineOf(pre, range.startContainer, range.startOffset, false);
  const last = lineOf(pre, range.endContainer, range.endOffset, true);
  if (!first || !last) return null;
  const at = (el: Element) => Number((el as HTMLElement).dataset.line);
  const inLast = document.createRange();
  inLast.setStart(last, 0);
  if (last.contains(range.endContainer)) inLast.setEnd(range.endContainer, range.endOffset);
  else inLast.setEnd(last, last.childNodes.length);
  // A drag that ends before a line's first character: only its number, which is not chosen, is in it.
  const numbers = last.firstElementChild?.textContent?.length ?? 0;
  const none = first !== last && inLast.toString().length <= numbers;
  return [at(first), at(last) - (none ? 1 : 0)];
}

/** `3` or `3-7` in the file as it is now, or as it was when nothing is left of it. */
export function lineNumbers(rows: readonly DiffRow[], from: number, to: number): string | null {
  const chosen = rows.slice(from, to + 1);
  const gone = rows.every((r) => r.new === null);
  const numbers = chosen.map((r) => (gone ? r.old : r.new)).filter((n) => n !== null);
  // Only removed lines, or a hunk's header: the place.
  const first = numbers[0] ?? chosen.find((r) => r.target !== null)?.target;
  if (first === undefined || first === null) return null;
  const last = numbers.at(-1) ?? first;
  return first === last ? `${first}` : `${first}-${last}`;
}
