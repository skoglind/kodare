import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

/** One arrow key's step, and with Shift (T-INV-46, UX-12). */
export const KEY_STEP = 16;
export const KEY_STEP_LARGE = 64;

export interface SplitterProps {
  /** "vertical" separates columns (drag left/right); "horizontal" separates rows (drag up/down). */
  orientation: "vertical" | "horizontal";
  label: string;
  /** Called once when a drag starts. */
  onDragStart(): void;
  /** Pointer movement since the drag started, in CSS pixels. */
  onDrag(dx: number, dy: number): void;
  className?: string;
  /** Enter or a double click: the boundary back at its default place (a collapsed panel shown again). */
  onReset?(): void;
  /** Where the boundary is, in percent of the area it divides (aria-valuenow of a focusable separator). */
  valueNow?: number;
}

/**
 * A drag handle that reports movement relative to where the drag started. Callers compute sizes from the layout
 * captured in onDragStart, so the result never depends on intermediate updates (see src/state/layout.ts).
 *
 * Moves are tracked on `window` for the whole gesture, so the gesture survives re-renders that restyle the handle
 * (e.g. a panel collapsing mid-drag turns its splitter into an edge handle). Callers must keep one Splitter
 * instance per boundary; unmounting ends the gesture.
 *
 * From the keyboard (T-INV-46, UX-12, D-271) it is one tab stop: the arrow keys across it move it by KEY_STEP px
 * (Shift: KEY_STEP_LARGE), each press a drag of its own — so a side panel moved below its minimum collapses and an
 * edge handle's arrow opens its panel, as with the pointer; Enter (and a double click) puts it back at its default.
 */
export function Splitter({
  orientation,
  label,
  onDragStart,
  onDrag,
  className,
  onReset,
  valueNow,
}: SplitterProps) {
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

  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "Enter" && onReset) {
      e.preventDefault();
      onReset();
      return;
    }
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const by: Record<string, number> =
      orientation === "vertical"
        ? { ArrowLeft: -step, ArrowRight: step }
        : { ArrowUp: -step, ArrowDown: step };
    const d = by[e.key];
    if (d === undefined) return;
    e.preventDefault();
    // Not during a pointer drag: its start is the layout both would be measured from.
    if (end.current) return;
    onDragStart();
    if (orientation === "vertical") onDragRef.current(d, 0);
    else onDragRef.current(0, d);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={valueNow === undefined ? undefined : Math.round(valueNow)}
      aria-valuemin={valueNow === undefined ? undefined : 0}
      aria-valuemax={valueNow === undefined ? undefined : 100}
      className={`splitter splitter--${orientation}${className ? ` ${className}` : ""}`}
      onPointerDown={down}
      onKeyDown={key}
      onDoubleClick={onReset}
    />
  );
}
