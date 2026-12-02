// A modal dialog: backdrop, labelled container, Escape, and Tab kept inside (F-T-M3-07-08).
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

/** How many modal dialogs are open: app shortcuts that would act behind one wait (F-M3-A-10, F-M3-T-06). */
let openDialogs = 0;
export const modalOpen = (): boolean => openDialogs > 0;
/** Open dialogs, the newest last: only the newest keeps the focus. */
const stack: RefObject<HTMLDivElement | null>[] = [];

/**
 * Focuses `target()` once the dialog closing now is gone. A focus given while it is still in the page is taken back
 * by it (below), and when it then leaves, the focus falls to the page body: shortcuts such as Ctrl+S stop working.
 */
export function focusAfterDialog(target: () => HTMLElement | null | undefined): void {
  setTimeout(() => {
    const el = target();
    if (el?.isConnected) el.focus();
  }, 0);
}

export interface DialogProps {
  role: "dialog" | "alertdialog";
  labelId: string;
  /** The accessible name when it is not the element `labelId` names. */
  label?: string;
  /** The element holding the question's text (aria-describedby). */
  describedBy?: string;
  onEscape(): void;
  className?: string;
  children: ReactNode;
}

/** What Tab reaches inside a dialog: links and selects too (UX-11, T-INV-46: the website link in About). A roving
 * group's other members (tabindex -1) are not stops. */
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
  className,
  children,
}: DialogProps) {
  // Counted as soon as it is in the page (a layout effect: no gap for a keydown, F-T-M4-01-05).
  useLayoutEffect(() => {
    openDialogs++;
    return () => {
      openDialogs--;
    };
  }, []);
  // The page behind is out of reach: focus that leaves the newest dialog (Tab from the page after a click outside,
  // a program focusing something) comes back to it (F-T-M4-06-02).
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stack.push(box);
    // Where the focus was in the dialog last (its `autoFocus` answer at first): the focus comes back there, not to the
    // first button, so a question whose safe answer is not first keeps it focused (UX-21).
    const now = document.activeElement;
    let lastInside: HTMLElement | null =
      now instanceof HTMLElement && box.current?.contains(now) ? now : null;
    const onFocusIn = (e: FocusEvent) => {
      const el = box.current;
      if (stack[stack.length - 1] !== box || !el) return;
      if (e.target instanceof Node && el.contains(e.target)) {
        if (e.target instanceof HTMLElement) lastInside = e.target;
        return;
      }
      const back = lastInside?.isConnected && el.contains(lastInside) ? lastInside : null;
      (back ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      stack.splice(stack.indexOf(box), 1);
    };
  }, []);
  return (
    <div
      className="dialog__backdrop"
      // A click beside the dialog does not take the focus out of it.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault();
      }}
    >
      <div
        ref={box}
        tabIndex={-1}
        // Every dialog has the card look (T-UI-01); a caller's `dialog-card--<tone>` picks another tone than info.
        className={`dialog selectable${className?.includes("dialog-card") ? "" : " dialog-card dialog-card--info"}${className ? ` ${className}` : ""}`}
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
