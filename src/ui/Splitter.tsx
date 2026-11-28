import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

export interface SplitterProps {
  /** "vertical" separates columns (drag left/right); "horizontal" separates rows (drag up/down). */
  orientation: "vertical" | "horizontal";
  label: string;
  /** Called once when a drag starts. */
  onDragStart(): void;
  /** Pointer movement since the drag started, in CSS pixels. */
  onDrag(dx: number, dy: number): void;
  className?: string;
}

/**
 * A drag handle that reports movement relative to where the drag started. Callers compute sizes from the layout
 * captured in onDragStart, so the result never depends on intermediate updates (see src/state/layout.ts).
 *
 * Moves are tracked on `window` for the whole gesture, so the gesture survives re-renders that restyle the handle
 * (e.g. a panel collapsing mid-drag turns its splitter into an edge handle). Callers must keep one Splitter
 * instance per boundary; unmounting ends the gesture.
 */
export function Splitter({ orientation, label, onDragStart, onDrag, className }: SplitterProps) {
  const onDragRef = useRef(onDrag);
  onDragRef.current = onDrag;
  const end = useRef<(() => void) | null>(null);

  useEffect(() => () => end.current?.(), []);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    end.current?.();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      // A move without the primary button means the release was missed (e.g. lost focus): end the gesture.
      if ((ev.buttons & 1) === 0) return stop();
      onDragRef.current(ev.clientX - x0, ev.clientY - y0);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      document.body.classList.remove("is-dragging", `is-dragging--${orientation}`);
      end.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    document.body.classList.add("is-dragging", `is-dragging--${orientation}`);
    end.current = stop;
    onDragStart();
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      className={`splitter splitter--${orientation}${className ? ` ${className}` : ""}`}
      onPointerDown={down}
    />
  );
}
