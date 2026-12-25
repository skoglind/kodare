import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

const CONTROL = "[data-roving]:not([disabled])";

/** The row that Up, Down, Home or End without modifiers leads to from `at`; null: another key, or no rows. */
export function rowForKey(e: KeyboardEvent, at: number, count: number): number | null {
  if (count === 0 || modified(e)) return null;
  switch (e.key) {
    case "ArrowDown":
      return Math.min(count - 1, at + 1);
    case "ArrowUp":
      return Math.max(0, at - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

const modified = (e: KeyboardEvent) => e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;

export interface RovingRows {
  at: number;
  row(i: number): {
    ref(el: HTMLElement | null): void;
    tabIndex: 0 | -1;
    "data-roving": true;
    onFocus(e: FocusEvent<HTMLElement>): void;
    onBlur(e: FocusEvent<HTMLElement>): void;
    onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  };
  side(i: number): {
    tabIndex: -1;
    "data-roving": true;
    onFocus(e: FocusEvent<HTMLElement>): void;
    onBlur(e: FocusEvent<HTMLElement>): void;
    onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  };
}

export function useRovingRows(count: number): RovingRows {
  const [current, setCurrent] = useState(0);
  const at = Math.max(0, Math.min(current, count - 1));
  const rows = useRef<(HTMLElement | null)[]>([]);
  /** The row's control that has the focus. */
  const held = useRef<HTMLElement | null>(null);
  // The lists change by themselves: a row that goes leaves the keyboard to the one now in its place, and one
  // that moves keeps it.
  // After every render: no list of dependencies tells which row is where. It settles at once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = held.current;
    if (!el) return;
    if (el.isConnected) {
      const i = rows.current.indexOf(el);
      if (i >= 0 && i !== current) setCurrent(i);
      return;
    }
    held.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) rows.current[at]?.focus();
  });
  const focusEvents = (i: number) => ({
    onFocus(e: FocusEvent<HTMLElement>) {
      held.current = e.currentTarget;
      setCurrent(i);
    },
    // It stays the page's active element when the whole window loses the focus.
    onBlur(e: FocusEvent<HTMLElement>) {
      if (document.activeElement !== e.currentTarget) held.current = null;
    },
  });

  const focusRow = (i: number) => {
    setCurrent(i);
    rows.current[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>, i: number) => {
    const next = rowForKey(e, i, count);
    if (next !== null) {
      e.preventDefault();
      focusRow(next);
      return;
    }
    if (modified(e) || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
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
      ...focusEvents(i),
      onKeyDown: (e) => onKeyDown(e, i),
    }),
    side: (i) => ({
      tabIndex: -1,
      "data-roving": true,
      ...focusEvents(i),
      onKeyDown: (e) => onKeyDown(e, i),
    }),
  };
}
