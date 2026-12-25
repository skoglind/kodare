// Only for a text the user may act on; what says nothing new is left out of the interface.
import { useCallback, useId, useRef, useState } from "react";
import { Button } from "./Button";
import { announce } from "../announce";
import { useFloating } from "./useFloating";

export function Info({ label, text }: { label: string; text: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const place = useFloating(open, button, box, close, text);
  return (
    <>
      <Button
        kind="icon"
        ref={button}
        className="info"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        // Closed by a click, the focus goes back to the terminal (`focusReturn.ts`); open, it stays
        // for Escape.
        data-keeps-focus={open || undefined}
        onClick={() => {
          // WebKit on macOS does not focus a clicked button.
          button.current?.focus();
          setOpen(!open);
          if (!open) announce(text);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !open) return;
          // A dialog around it stays open.
          e.preventDefault();
          e.stopPropagation();
          close();
        }}
        onBlur={close}
      >
        <span className="info__mark" aria-hidden="true">
          i
        </span>
      </Button>
      {open && (
        // A span: it may stand in a paragraph.
        <span
          ref={box}
          id={id}
          className="info__box popup"
          style={place}
          data-keeps-focus
          // The focus stays on the button.
          onMouseDown={(e) => e.preventDefault()}
        >
          <span className="info__text">{text}</span>
        </span>
      )}
    </>
  );
}

/** The (i) stays on the line of the last word. */
export function TextWithInfo({ text, label, info }: { text: string; label: string; info: string }) {
  // From the last place a line can break at: a space, or a / or - in a name.
  const last = text.search(/[^\s/-]*$/);
  return (
    <>
      {text.slice(0, last)}
      <span className="info__word">
        {text.slice(last)}
        <Info label={label} text={info} />
      </span>
    </>
  );
}
