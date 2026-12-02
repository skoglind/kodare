// Zooming a page view the same way in the PDF and the image view (T-INV-67, DOC-24, DOC-25): the − / + buttons step
// by 1.25 between 25 % and 600 %; while the pages have the keyboard focus `+` (or `=`) and `-` step and `0` fits; Ctrl
// with the mouse wheel steps too. Plain keys, not Ctrl+= / Ctrl+- / Ctrl+0: those are the terminals' font keys
// everywhere (shortcuts.ts), and the window's zoom is Ctrl+Alt.
import { useEffect, useRef, type RefObject } from "react";

export const ZOOM_STEP = 1.25;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 6;

/** The scale one step from `scale` (`direction` 1: in, -1: out), rounded to whole per cent, within the limits. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const next = Math.round(scale * (direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP) * 100) / 100;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
}

/** What a key does to the zoom of a focused page view: a step in or out, back to fit, or nothing. */
export type ZoomKey = 1 | -1 | "fit" | null;

export function zoomKeyOf(e: {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): ZoomKey {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  switch (e.key) {
    case "+":
    case "=":
      return 1;
    case "-":
    case "−":
      return -1;
    case "0":
      return "fit";
    default:
      return null;
  }
}

/**
 * Ctrl+wheel over `ref`'s element zooms (`onStep`) instead of scrolling. The listener is not passive, so the page
 * does not scroll as well; `onStep` is read when the wheel turns.
 */
export function useCtrlWheelZoom(
  ref: RefObject<HTMLElement | null>,
  onStep: (direction: 1 | -1) => void,
  active = true,
): void {
  const latest = useRef(onStep);
  latest.current = onStep;
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      e.preventDefault();
      latest.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [ref, active]);
}
