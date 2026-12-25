import { useCallback, useEffect, useRef } from "react";

/** px */
const DRAG_THRESHOLD = 4;

interface PointerDragHandlers<S> {
  onStart: (source: S) => void;
  onMove: (source: S, e: PointerEvent) => void;
  /** `onEnd` follows, so what the target needs is still in place. */
  onDrop: (source: S, e: PointerEvent) => void;
  /** Any end: drop, Escape, lost release, cancel, blur, unmount. */
  onEnd: (source: S) => void;
}

/** Call `begin` from `pointerdown`; test `suppressClick` in `click`. */
export function usePointerDrag<S>(handlers: PointerDragHandlers<S>) {
  const h = useRef(handlers);
  h.current = handlers;
  const drag = useRef<{ source: S; x: number; y: number; moving: boolean } | null>(null);
  const suppressClick = useRef(false);

  const begin = useCallback((source: S, e: { clientX: number; clientY: number }) => {
    drag.current = { source, x: e.clientX, y: e.clientY, moving: false };
  }, []);

  useEffect(() => {
    const swallowClick = () => {
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
    };
    const end = () => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      h.current.onEnd(d.source);
    };
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      // The release was lost (window switch, compositor grab).
      if (e.buttons === 0) return end();
      if (!d.moving) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
        d.moving = true;
        h.current.onStart(d.source);
      }
      h.current.onMove(d.source, e);
    };
    const onUp = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      try {
        if (!d.moving) return;
        // If no click follows the drop, the flag must not swallow the next real one.
        swallowClick();
        h.current.onDrop(d.source, e);
      } finally {
        end();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current?.moving) {
        e.preventDefault();
        swallowClick();
        end();
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
      window.removeEventListener("keydown", onKey);
      end();
    };
  }, []);

  return { begin, suppressClick };
}
