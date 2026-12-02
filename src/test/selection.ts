// T-INV-13 — test helpers for selectable text: select an element's text as a mouse drag would, and click with the
// mouse (`detail` 1; fireEvent's default 0 is a keyboard activation).
import { fireEvent } from "@testing-library/react";

/** Selects the text of `el` (or of a part of it); returns the selection. */
export function selectText(el: Node): Selection {
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

/** Clears the page's selection. */
export function clearSelection(): void {
  window.getSelection()?.removeAllRanges();
}

/** A click made with the mouse. */
export function mouseClick(el: Element): void {
  fireEvent.click(el, { detail: 1 });
}
