import { useFieldNotes } from "./fieldNotes";
import { useRef, type KeyboardEvent } from "react";

interface Choice<T> {
  value: T;
  label: string;
  /** Added to the chosen button's class, for its colour. */
  tone?: string;
  /** A theme token, shown as a dot before the label. */
  swatch?: `--${string}`;
}

/**
 * One button per value, one tab stop. The arrows, Home and End only move the focus: a choice takes
 * effect at once, so moving must not choose.
 */
export function ChoiceRow<T extends string>({
  label,
  options,
  value,
  busy = false,
  describedBy,
  choose,
}: {
  label: string;
  options: readonly Choice<T>[];
  value: T;
  /** Presses are ignored; the buttons keep the focus. */
  busy?: boolean;
  describedBy?: string;
  choose(value: T): void;
}) {
  const notes = useFieldNotes(describedBy);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const onKeyDown = (e: KeyboardEvent<HTMLFieldSetElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const at = buttons.current.findIndex((b) => b === document.activeElement);
    if (at < 0) return;
    const last = options.length - 1;
    const to: Record<string, number> = {
      ArrowRight: at === last ? 0 : at + 1,
      ArrowDown: at === last ? 0 : at + 1,
      ArrowLeft: at === 0 ? last : at - 1,
      ArrowUp: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    };
    const next = to[e.key];
    if (next === undefined) return;
    e.preventDefault();
    buttons.current[next]?.focus();
  };
  return (
    <fieldset
      className="choice-row"
      aria-label={label}
      aria-describedby={notes["aria-describedby"]}
      onKeyDown={onKeyDown}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(b) => {
            buttons.current[i] = b;
          }}
          type="button"
          className={`choice-row__choice${o.tone ? ` choice-row__choice--${o.tone}` : ""}`}
          aria-pressed={o.value === value}
          aria-disabled={busy || undefined}
          tabIndex={i === chosen ? 0 : -1}
          onClick={() => {
            if (!busy) choose(o.value);
          }}
        >
          {o.swatch && (
            <span className="choice-row__swatch" style={{ background: `var(${o.swatch})` }} />
          )}
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}
