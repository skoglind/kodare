// Selectable text in clickable rows (T-INV-13; WA-35, WB-37, UX-13). Text inside a `.selectable` surface can be
// selected and copied (base.css); buttons there stay unselectable, except the rows that open something, which opt
// back in with `data-selectable-row`. A drag that selects text inside such a row ends with a click on it: that click
// is ignored, so the selection stays (and focus return, `focusReturn.ts`, leaves it alone too).
import type { MouseEvent } from "react";

/** Whether the page holds a non-empty text selection that touches `el`. */
export function selectionInside(el: Node): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.toString() === "") return false;
  for (let i = 0; i < selection.rangeCount; i++)
    if (selection.getRangeAt(i).intersectsNode(el)) return true;
  return false;
}

/** Props for a clickable row whose text can be selected: the marker, and `onClick` that skips a selecting drag. */
export function selectableRow<E extends HTMLElement = HTMLElement>(
  onClick: (e: MouseEvent<E>) => void,
): { "data-selectable-row": ""; onClick(e: MouseEvent<E>): void } {
  return {
    "data-selectable-row": "",
    onClick: (e) => {
      // detail is 0 for Enter / Space: the keyboard always activates the row.
      if (e.detail !== 0 && selectionInside(e.currentTarget)) return;
      onClick(e);
    },
  };
}
