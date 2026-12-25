import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

interface RowWindowOptions {
  /**
   * Keep the last window while the scroller has no height (hidden), instead of rendering
   * everything.
   */
  keepWhenHidden?: boolean;
  /** `[first, last)` while no height has been measured; default: all rows. */
  unmeasured?: [number, number];
}

/** `--row-height` in theme.css. */
export const ROW_HEIGHT = 22;

/** What PageUp and PageDown move: less one row for context. */
export const rowsOfPage = (el: HTMLElement | null): number =>
  Math.max(1, Math.floor((el?.clientHeight ?? 0) / ROW_HEIGHT) - 1);

/** Of a list whose rows are all `ROW_HEIGHT` high, also when only those in view are drawn. */
export function scrollRowIntoView(el: HTMLElement, at: number): void {
  const top = at * ROW_HEIGHT;
  if (top < el.scrollTop) el.scrollTop = top;
  else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight)
    el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
}

/**
 * The rows in view plus `overscan` each side. Call `measure` after changing `scrollTop` and from
 * `onScroll`; a resize measures by itself.
 */
export function useRowWindow(
  ref: RefObject<HTMLElement | null>,
  rowHeight: number,
  count: number,
  overscan: number,
  { keepWhenHidden = false, unmeasured }: RowWindowOptions = {},
) {
  const [view, setView] = useState({ top: 0, height: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setView((v) =>
      keepWhenHidden && el.clientHeight === 0 && v.height > 0
        ? v
        : { top: el.scrollTop, height: el.clientHeight },
    );
  }, [ref, keepWhenHidden]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, measure]);

  const [first, last] =
    view.height > 0
      ? [
          Math.max(0, Math.floor(view.top / rowHeight) - overscan),
          Math.min(count, Math.ceil((view.top + view.height) / rowHeight) + overscan),
        ]
      : (unmeasured ?? [0, count]);
  return { first, last, view, measure };
}
