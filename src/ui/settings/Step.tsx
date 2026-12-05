// One step of Settings › This project › Kodare in this project (TASK-000111, DEC-000051): its number, title and state
// on one line; below it what the step needs now. A done step is that one line, its details behind "Details". The body
// stays mounted while folded (hidden), so what it reads keeps the line current.
import { Children, useId, useState, type ReactNode } from "react";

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
  /** The heading's id: the step's section is named by it (and Settings links land on it). */
  id: string;
  title: string;
  /** The state in a few words (role status). */
  state: ReactNode;
  /** Nothing to do: folded to the one line. */
  done: boolean;
  /** What the step shows below its line; nothing: no Details. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const has = Children.toArray(children).length > 0;
  return (
    <section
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
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((o) => !o)}
          >
            Details
          </button>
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
