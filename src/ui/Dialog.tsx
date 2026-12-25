import { useFocusCatch } from "./useFocusCatch";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { dialogToneClass, type DialogTone } from "./common/dialogTone";

/** App shortcuts that would act behind a modal dialog wait. */
let openDialogs = 0;
export const modalOpen = (): boolean => openDialogs > 0;
export function useCountsAsModal(): void {
  // A layout effect: no gap for a keydown.
  useLayoutEffect(() => {
    openDialogs++;
    return () => {
      openDialogs--;
    };
  }, []);
}
/** The newest last: only it keeps the focus. */
const stack: RefObject<HTMLDivElement | null>[] = [];

/**
 * A focus given while the closing dialog is still in the page is taken back by it, and then falls
 * to the page body: shortcuts such as Ctrl+S stop working.
 */
export function focusAfterDialog(target: () => HTMLElement | null | undefined): void {
  setTimeout(() => {
    const el = target();
    if (el?.isConnected) el.focus();
  }, 0);
}

/** By dialog: what had the focus when it opened, then what had it when that one's dialog did. */
const openers = new WeakMap<Element, readonly HTMLElement[]>();

/** Also inside a shadow root (a link in a rendered text). */
function focused(): HTMLElement | null {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return at instanceof HTMLElement && at !== document.body ? at : null;
}

/** WebKit on macOS gives a clicked button no focus. */
let clicked: HTMLElement | null = null;
// Without a page: the state's own tests, which reach this file by way of a type or a rule beside a view.
if (typeof document !== "undefined") {
  const onClick = (e: MouseEvent) =>
    (clicked = e.target instanceof Element ? e.target.closest("button") : null);
  document.addEventListener("click", onClick, true);
  document.addEventListener("focusin", () => (clicked = null), true);
}

function openersNow(): readonly HTMLElement[] {
  const at = focused() ?? clicked;
  if (at === null) return [];
  const under = document.activeElement?.closest('[aria-modal="true"]');
  return [at, ...((under && openers.get(under)) ?? [])];
}

/** Only a focus nobody has placed: a caller's own timer (`focusAfterDialog`) comes first. */
function giveBack(to: readonly HTMLElement[]): void {
  const place = () => {
    for (const el of to) {
      if (focused() !== null) return;
      if (el.isConnected) el.focus();
    }
  };
  setTimeout(() => setTimeout(place, 0), 0);
}

interface DialogProps {
  role: "dialog" | "alertdialog";
  labelId: string;
  label?: string;
  describedBy?: string;
  onEscape(): void;
  tone?: DialogTone;
  className?: string;
  children: ReactNode;
}

/** A roving group's other members (tabindex -1) are not stops. */
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
]
  .map((s) => (s.startsWith("[tabindex]") ? s : `${s}:not([tabindex="-1"])`))
  .join(", ");

export function Dialog({
  role,
  labelId,
  label,
  describedBy,
  onEscape,
  tone = "info",
  className,
  children,
}: DialogProps) {
  // While rendering: an `autoFocus` inside takes the focus before any effect.
  const [back] = useState(openersNow);
  useCountsAsModal();
  // Focus that leaves the newest dialog comes back to it.
  const box = useRef<HTMLDivElement>(null);
  useFocusCatch(box, () => document.getElementById(labelId) ?? box.current);
  useLayoutEffect(() => {
    openers.set(box.current!, back);
    return () => giveBack(back);
  }, [back]);
  useEffect(() => {
    stack.push(box);
    // Back to where the focus was, not to the first button: a question whose safe answer is not
    // first keeps it focused.
    const now = document.activeElement;
    let lastInside: HTMLElement | null =
      now instanceof HTMLElement && box.current?.contains(now) ? now : null;
    let pressed = false;
    const onPress = (e: PointerEvent) => void (pressed = e.type === "pointerdown");
    const onFocusIn = (e: FocusEvent) => {
      const el = box.current;
      if (stack[stack.length - 1] !== box || !el) return;
      if (
        e.target === el &&
        !pressed &&
        lastInside &&
        lastInside !== el &&
        el.contains(lastInside)
      ) {
        // Orca gives a new alertdialog itself the focus, where Enter would do nothing.
        lastInside.focus();
        return;
      }
      if (e.target instanceof Node && el.contains(e.target)) {
        if (e.target instanceof HTMLElement) lastInside = e.target;
        return;
      }
      // A dialog that is opening takes its focus before it is on the stack.
      const other = e.target instanceof Element && e.target.closest('[aria-modal="true"]');
      if (other && !stack.some((d) => d.current === other)) return;
      const back = lastInside?.isConnected && el.contains(lastInside) ? lastInside : null;
      (back ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    };
    document.addEventListener("focusin", onFocusIn);
    const presses = ["pointerdown", "pointerup", "pointercancel"] as const;
    for (const p of presses) document.addEventListener(p, onPress, true);
    return () => {
      for (const p of presses) document.removeEventListener(p, onPress, true);
      document.removeEventListener("focusin", onFocusIn);
      stack.splice(stack.indexOf(box), 1);
    };
  }, []);
  return (
    <div
      className="dialog__backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault();
      }}
    >
      <div
        ref={box}
        tabIndex={-1}
        className={`dialog selectable ${dialogToneClass(tone)}${className ? ` ${className}` : ""}`}
        role={role}
        aria-modal="true"
        aria-label={label}
        aria-labelledby={label === undefined ? labelId : undefined}
        aria-describedby={describedBy}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onEscape();
            return;
          }
          if (e.key !== "Tab") return;
          const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
          const first = items[0];
          const last = items[items.length - 1];
          if (!first || !last) return;
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
