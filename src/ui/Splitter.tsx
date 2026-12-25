import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

interface SplitterProps {
  /** "vertical" separates columns, "horizontal" rows. */
  orientation: "vertical" | "horizontal";
  label: string;
  onDragStart(): void;
  /** Since the drag started, in CSS pixels. */
  onDrag(dx: number, dy: number): void;
  className?: string;
  onReset?(): void;
  /** In percent of the area it divides. */
  valueNow?: number;
}

/**
 * Callers compute sizes from the layout captured in onDragStart and keep one Splitter per boundary:
 * the gesture is tracked on `window` and survives re-renders that restyle the handle, not an
 * unmount.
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
      // The release was missed (e.g. lost focus).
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
