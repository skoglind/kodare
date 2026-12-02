// One choice among a few, each with its count, as a segmented control (the Activity widget's sources, the Jira
// widget's statuses; D-094; the decision history's Open / Answered / All, WB-46). It is a radio group with one tab
// stop: the arrow keys, Home and End move the choice and the focus (WA-30, WB-17, T-INV-46).
import { useRef, type KeyboardEvent } from "react";

export interface ChoiceOption<T> {
  value: T;
  label: string;
  count: number;
}

/** The class names of the group, a choice, the chosen one (besides aria-checked) and the count. */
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
  label,
  options,
  shown,
  choose,
  classes = WIDGET_CLASSES,
}: {
  /** The group's accessible name. */
  label: string;
  options: readonly ChoiceOption<T>[];
  shown: T;
  choose(value: T): void;
  /** Another look than the widgets' (the decision history's). */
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
    <div className={classes.group} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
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
