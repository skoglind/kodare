// A drag that selects text inside a clickable row ends with a click on it: that click is ignored,
// so the selection stays.
import type { MouseEvent } from "react";

function selectionInside(el: Node): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.toString() === "") return false;
  for (let i = 0; i < selection.rangeCount; i++)
    if (selection.getRangeAt(i).intersectsNode(el)) return true;
  return false;
}

export function selectableRow<E extends HTMLElement = HTMLElement>(
  onClick: (e: MouseEvent<E>) => void,
): { "data-selectable-row": ""; onClick(e: MouseEvent<E>): void } {
  return {
    "data-selectable-row": "",
    onClick: (e) => {
      // `detail` is 0 for Enter / Space: the keyboard always activates the row.
      if (e.detail !== 0 && selectionInside(e.currentTarget)) return;
      onClick(e);
    },
  };
}

/** A row that opens a document: a click shows it as a preview; a double click or Enter keeps it. */
export function previewRow<E extends HTMLElement = HTMLElement>(open: (keep: boolean) => void) {
  return {
    ...selectableRow<E>((e) => open(e.detail === 0)),
    onDoubleClick: () => open(true),
  };
}
