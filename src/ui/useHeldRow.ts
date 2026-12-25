import { useLayoutEffect, useRef, type FocusEvent } from "react";

/**
 * A list's row with the focus that moves to another group is made anew, and one that leaves is
 * removed: either way the focus falls to the page. It goes to the row in its new place, else to the
 * next one, the one before, or `none`. `focusRow`: false when that row does not show.
 */
export function useHeldRow(
  order: readonly string[],
  focusRow: (id: string) => boolean,
  none?: () => void,
): { hold(id: string): void; release(e: FocusEvent<HTMLElement>): void } {
  const held = useRef<string | null>(null);
  const before = useRef(order);
  useLayoutEffect(() => {
    const was = before.current;
    before.current = order;
    const id = held.current;
    const at = document.activeElement;
    if (id === null || (at !== null && at !== document.body)) return;
    held.current = null;
    if (![id, ...neighbours(was, id)].some((r) => order.includes(r) && focusRow(r))) none?.();
  });
  return {
    hold: (id) => {
      held.current = id;
    },
    // The window losing the focus blurs too, but the row keeps its place.
    release: (e) => {
      if (document.activeElement !== e.currentTarget) held.current = null;
    },
  };
}

/** The ones after it, then the ones before it, nearest first. */
export function neighbours(order: readonly string[], id: string): string[] {
  const at = order.indexOf(id);
  return at < 0 ? [] : [...order.slice(at + 1), ...order.slice(0, at).reverse()];
}
