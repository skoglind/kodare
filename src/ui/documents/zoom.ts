// Plain keys: Ctrl+= / Ctrl+- / Ctrl+0 are the terminals' font keys everywhere, and the window's
// zoom is Ctrl+Alt.
import { useEffect, useRef, type RefObject } from "react";
import { ZOOM_MAX, ZOOM_MIN } from "../../state/viewState";

const ZOOM_STEP = 1.25;

/** `direction` 1: in, -1: out; whole per cent, within the limits. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const next = Math.round(scale * (direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP) * 100) / 100;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
}

type ZoomKey = 1 | -1 | "fit" | null;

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

/** Not passive, so the page does not scroll as well. */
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
