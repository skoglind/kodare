// The body stays mounted while folded (hidden), so what it reads keeps the line current.
import { Children, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../common/Button";
import { useFocusCatch } from "../useFocusCatch";

export function Step({
  n,
  id,
  title,
  state,
  done,
  children,
}: {
  /** Its place in the card (1…). */
  n: number;
  /** The heading's id: Settings links land on it. */
  id: string;
  title: string;
  state: ReactNode;
  /** Nothing to do: folded to the one line. */
  done: boolean;
  /** Nothing: no Details. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const box = useRef<HTMLElement>(null);
  useFocusCatch(box, () => document.getElementById(id));
  const has = Children.toArray(children).length > 0;
  return (
    <section
      ref={box}
      className={`settings__step${done ? " settings__step--done" : ""}`}
      aria-labelledby={id}
    >
      <div className="settings__step-head">
        <span className="settings__step-mark" aria-hidden="true">
          {done ? "✓" : n}
        </span>
        <span className="settings__step-line">
          <h5 id={id} className="settings__step-title">
            {title}
          </h5>
          <span className="settings__step-state" role="status">
            {state}
          </span>
        </span>
        {done && has && (
          <Button aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
            Details
          </Button>
        )}
      </div>
      {has && (
        <div id={bodyId} className="settings__step-body" hidden={done && !open}>
          {children}
        </div>
      )}
    </section>
  );
}
