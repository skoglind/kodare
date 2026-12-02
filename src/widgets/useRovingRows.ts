// A widget's list as one tab stop (T-INV-46, WA-36; the pattern of the Git, Activity, Tasks and Decisions lists): the
// row last focused is the list's tab stop, the others are out of the tab order. Up / Down move between the rows,
// Home / End to the first and last; Left / Right move between the controls of one row (the row's button, then its
// status or "Mark as read" button), which are out of the tab order too. Hovering moves nothing: only the focus does.
import { useRef, useState, type KeyboardEvent } from "react";

/** A row's controls, in their order (a disabled one is skipped). */
const CONTROL = "[data-roving]:not([disabled])";

export interface RovingRows {
  /** The row that is the tab stop. */
  at: number;
  /** Spread on row `i`'s main control (its button). */
  row(i: number): {
    ref(el: HTMLElement | null): void;
    tabIndex: 0 | -1;
    "data-roving": true;
    onFocus(): void;
    onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  };
  /** Spread on another control of row `i` (reached with Left / Right). */
  side(i: number): {
    tabIndex: -1;
    "data-roving": true;
    onFocus(): void;
    onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  };
}

/** `count` rows, whose controls each sit inside one element per row (an `li`). */
export function useRovingRows(count: number): RovingRows {
  const [current, setCurrent] = useState(0);
  const at = Math.max(0, Math.min(current, count - 1));
  const rows = useRef<(HTMLElement | null)[]>([]);

  const focusRow = (i: number) => {
    setCurrent(i);
    rows.current[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>, i: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || count === 0) return;
    const to: Record<string, number> = {
      ArrowDown: Math.min(count - 1, i + 1),
      ArrowUp: Math.max(0, i - 1),
      Home: 0,
      End: count - 1,
    };
    const next = to[e.key];
    if (next !== undefined) {
      e.preventDefault();
      focusRow(next);
      return;
    }
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const main = rows.current[i];
    const box = main?.closest("li") ?? main?.parentElement;
    if (!box) return;
    const controls = [...box.querySelectorAll<HTMLElement>(CONTROL)];
    const here = controls.indexOf(e.currentTarget);
    const there = controls[here + (e.key === "ArrowRight" ? 1 : -1)];
    if (here < 0 || !there) return;
    e.preventDefault();
    there.focus();
  };
  return {
    at,
    row: (i) => ({
      ref: (el) => {
        rows.current[i] = el;
      },
      tabIndex: i === at ? 0 : -1,
      "data-roving": true,
      onFocus: () => setCurrent(i),
      onKeyDown: (e) => onKeyDown(e, i),
    }),
    side: (i) => ({
      tabIndex: -1,
      "data-roving": true,
      onFocus: () => setCurrent(i),
      onKeyDown: (e) => onKeyDown(e, i),
    }),
  };
}
