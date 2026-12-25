import type { KeyboardEvent } from "react";

/** An input method composing text owns every key. `holdTab` keeps the focus in a modal field. */
export function listFieldKeys(
  e: KeyboardEvent,
  list: {
    index: number;
    move(to: number): void;
    onChoose(): void;
    onClose(): void;
    holdTab?: boolean;
  },
): void {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
  const { index, move } = list;
  const handled = (() => {
    switch (e.key) {
      case "ArrowDown":
        move(index + 1);
        return true;
      case "ArrowUp":
        move(index - 1);
        return true;
      case "PageDown":
        move(index + 10);
        return true;
      case "PageUp":
        move(index - 10);
        return true;
      case "Enter":
        if (index >= 0) list.onChoose();
        return true;
      case "Escape":
        list.onClose();
        return true;
      case "Tab":
        return list.holdTab === true;
      default:
        return false;
    }
  })();
  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}
