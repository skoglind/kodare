// A radio group with one tab stop: the arrow keys, Home and End move the choice and the focus.
import { useRef, type KeyboardEvent } from "react";

interface ChoiceOption<T> {
  value: T;
  label: string;
  count: number;
}

export interface ChoiceClasses {
  group: string;
  choice: string;
  chosen?: string;
  count: string;
}

const WIDGET_CLASSES: ChoiceClasses = {
  group: "activity__filter",
  choice: "activity__choice",
  count: "activity__count",
};

export function SegmentedChoice<T>({
  options,
  shown,
  choose,
  classes = WIDGET_CLASSES,
}: {
  options: readonly ChoiceOption<T>[];
  shown: T;
  choose(value: T): void;
  /** Another look than the widgets'. */
  classes?: ChoiceClasses;
}) {
  const at = Math.max(
    0,
    options.findIndex((o) => o.value === shown),
  );
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const to: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: options.length - 1,
    };
    const next = to[e.key];
    if (next === undefined || options.length === 0) return;
    e.preventDefault();
    const i = (next + options.length) % options.length;
    choose(options[i]!.value);
    buttons.current[i]?.focus();
  };
  return (
    <div className={classes.group} role="radiogroup" aria-label="Show" onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <button
          key={`${i}:${o.label}`}
          ref={(b) => {
            buttons.current[i] = b;
          }}
          type="button"
          role="radio"
          className={`${classes.choice}${o.value === shown && classes.chosen ? ` ${classes.chosen}` : ""}`}
          aria-checked={o.value === shown}
          tabIndex={i === at ? 0 : -1}
          onClick={() => choose(o.value)}
        >
          {o.label} <span className={classes.count}>{o.count}</span>
        </button>
      ))}
    </div>
  );
}
