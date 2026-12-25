// In place of the system's <select>, which follows neither theme: ARIA's select-only combobox.
// Escape and Tab close without choosing, since a choice can act at once. Name it with `labelledBy`
// or `label`, not with a <label>: a click on that is a click on the button and would open the list
// again.
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";
import { useFieldNotes } from "./fieldNotes";
import { useFloating } from "./useFloating";
import { isTyping, typedMatch } from "./rowKeys";

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** In the open list only. */
  detail?: string;
}

export interface DropdownGroup<T extends string> {
  group: string;
  options: readonly DropdownOption<T>[];
}

type DropdownItem<T extends string> = DropdownOption<T> | DropdownGroup<T>;

interface DropdownProps<T extends string> {
  value: T;
  options: readonly DropdownItem<T>[];
  onChange(value: NoInfer<T>): void;
  id?: string;
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  disabled?: boolean;
  /** At work since the last choice: it does not open, but keeps the focus (as `Button`). */
  busy?: boolean;
  title?: string;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  id,
  labelledBy,
  label,
  describedBy,
  disabled = false,
  busy = false,
  title,
  className,
  ref,
}: DropdownProps<T>) {
  const base = useId();
  const notes = useFieldNotes(describedBy);
  const listId = `${base}-list`;
  const optionId = (i: number) => `${base}-option-${i}`;
  const flat = options.flatMap((o) => ("group" in o ? o.options : [o]));
  const labels = flat.map((o) => o.label);
  const chosen = flat.findIndex((o) => o.value === value);

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => button.current!);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const at = Math.min(active, flat.length - 1);
  const closed = disabled || busy;
  const shown = open && !closed && flat.length > 0;

  const show = (i: number) => {
    setActive(Math.max(0, i));
    setOpen(true);
  };
  const close = useCallback(() => {
    setOpen(false);
    typed.current.text = "";
  }, []);
  const choose = (i: number) => {
    close();
    const option = flat[i];
    if (option && option.value !== value) onChange(option.value);
  };

  // A list that was open when the control was disabled must not come back with it.
  useEffect(() => {
    if (closed) close();
  }, [closed, close]);

  const place = useFloating(shown, button, list, close, flat.length);

  useLayoutEffect(() => {
    if (shown)
      document.getElementById(`${base}-option-${at}`)?.scrollIntoView?.({ block: "nearest" });
  }, [shown, at, base, place]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (busy || e.ctrlKey || e.metaKey || (e.altKey && e.key !== "ArrowDown")) return;
    const move = (to: number) => setActive(Math.max(0, Math.min(flat.length - 1, to)));
    if (e.key.length === 1 && (e.key !== " " || isTyping(typed.current))) {
      const i = typedMatch(typed.current, e.key, labels, shown ? at : chosen);
      if (shown) {
        if (i >= 0) setActive(i);
      } else show(i >= 0 ? i : chosen);
    } else if (!shown) {
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) show(chosen);
      else if (e.key === "Home") show(0);
      else if (e.key === "End") show(flat.length - 1);
      else return;
    } else if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(flat.length - 1);
    else if (e.key === "Enter" || e.key === " ") choose(at);
    else if (e.key === "Escape") close();
    else {
      if (e.key === "Tab") close();
      return;
    }
    // Also keeps a dialog's Escape and a form's Enter from acting on a key the list used.
    e.preventDefault();
    e.stopPropagation();
  };

  let index = 0;
  const row = (o: DropdownOption<T>) => {
    const i = index++;
    return (
      <div
        key={o.value}
        id={optionId(i)}
        role="option"
        aria-selected={o.value === value}
        className={`dropdown__option${i === at ? " dropdown__option--active" : ""}`}
        onMouseMove={() => setActive(i)}
        onClick={() => choose(i)}
      >
        <span className="dropdown__check" aria-hidden="true">
          {o.value === value ? "✓" : ""}
        </span>
        {o.label}
        {o.detail && ` — ${o.detail}`}
      </div>
    );
  };

  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={shown ? optionId(at) : undefined}
        aria-labelledby={labelledBy}
        aria-label={label}
        {...notes}
        disabled={disabled}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        title={title}
        className={`button dropdown${className ? ` ${className}` : ""}`}
        onClick={() => {
          // WebKit on macOS does not focus a clicked button.
          button.current?.focus();
          if (shown) close();
          else if (!busy) show(chosen);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          // A button clicks on Space's release, which would reopen the list.
          if (e.key === " ") e.preventDefault();
        }}
        onBlur={close}
      >
        <span className="dropdown__value">{flat[chosen]?.label}</span>
      </button>
      {shown && (
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-labelledby={labelledBy}
          aria-label={label}
          className="dropdown__list"
          style={place}
          // The focus stays on the button.
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((o, g) =>
            "group" in o ? (
              <div key={o.group} role="group" aria-labelledby={`${base}-group-${g}`}>
                <div id={`${base}-group-${g}`} role="presentation" className="dropdown__group">
                  {o.group}
                </div>
                {o.options.map(row)}
              </div>
            ) : (
              row(o)
            ),
          )}
        </div>
      )}
    </>
  );
}
