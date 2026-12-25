// A field of the statusbar with a box that opens above it. Escape, a press outside, leaving with Tab and a second
// click close it.
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useFloating } from "./common/useFloating";
import { selectableRow } from "./selection";

interface StatusBoxProps {
  /** The key in `statusbarFit.ts`. */
  fit: string;
  className?: string;
  /** The tooltip and the accessible description. */
  title: string;
  /** The box's accessible name. */
  label: string;
  /** The box is placed again when it changes. */
  content?: unknown;
  /** Each time it opens. */
  onOpen?(): void;
  box(close: () => void): ReactNode;
  children: ReactNode;
}

export function StatusBox({
  fit,
  className,
  title,
  label,
  content,
  onOpen,
  box,
  children,
}: StatusBoxProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useCallback(() => setOpen(false), []);
  const place = useFloating(open, button, panel, close, content);
  const opened = useRef(onOpen);
  opened.current = onOpen;
  useEffect(() => {
    if (open) opened.current?.();
  }, [open]);
  const keys = {
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !open) return;
      e.preventDefault();
      e.stopPropagation();
      close();
      button.current?.focus();
    },
    onBlur: (e: FocusEvent) => {
      const to = e.relatedTarget;
      if (to && !panel.current?.contains(to) && !button.current?.contains(to)) close();
    },
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`statusbar__field statusbar__button${className ? ` ${className}` : ""}`}
        data-fit={fit}
        title={title}
        aria-describedby={`${id}-details`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        // Open, it keeps the focus for Escape (`focusReturn.ts`).
        data-keeps-focus={open || undefined}
        {...keys}
        {...selectableRow(() => {
          // WebKit on macOS does not focus a clicked button.
          button.current?.focus();
          setOpen(!open);
        })}
      >
        {children}
      </button>
      {/* Hidden, but still the description: read on focus, not again in the bar's text. */}
      <span id={`${id}-details`} hidden>
        {title}
      </span>
      {open && (
        <div
          ref={panel}
          id={`${id}-panel`}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          className="status-box popup"
          style={place}
          {...keys}
        >
          {box(close)}
        </div>
      )}
    </>
  );
}
