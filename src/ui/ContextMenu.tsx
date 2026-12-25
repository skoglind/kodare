// Keyboard focus is always on the highlighted item, so what a screen reader announces is what Enter
// runs.
import { ariaKeys } from "../state/shortcuts";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as RowMouseEvent,
} from "react";
import { BinIcon } from "./common/BinIcon";
import { isTyping, typedMatch } from "./common/rowKeys";

export interface MenuItem {
  label: string;
  onSelect(): void;
  disabled?: boolean;
  hint?: string;
  /** Present: an on/off item (`menuitemcheckbox`). */
  checked?: boolean;
  icon?: "remove";
  detail?: string;
  /** Deletes for good. */
  danger?: boolean;
}

/** What gets the focus back; a function where the row may have been made anew. */
type Back = HTMLElement | null | (() => HTMLElement | null | undefined);

/** Not when the user has put the focus somewhere else. */
function focusBack(back: Back, menu: HTMLElement | null): void {
  const active = document.activeElement;
  if (active !== null && active !== document.body && !menu?.contains(active)) return;
  const to = typeof back === "function" ? back() : back;
  if (to?.isConnected) to.focus();
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: readonly MenuItem[];
  onClose(): void;
  /** null: the opener places the focus itself, in `onClose`. */
  back: Back;
  /** The button that opens and closes it: a press there is left to the button. */
  toggle?: HTMLElement | null;
  label?: string;
  heading?: string;
  busy?: boolean;
  /** `y` is the menu's bottom edge, not its top. */
  above?: boolean;
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  back,
  toggle = null,
  label = "Context menu",
  heading,
  busy = false,
  above = false,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const [focus, setFocus] = useState(enabled[0] ?? -1);
  /** One column for the check and the icon, so that the labels start in line. */
  const marked = items.some((it) => it.checked !== undefined || it.icon);
  const typed = useRef({ text: "", at: 0 });
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const top = above ? y - r.height : y;
    setPos({
      x: Math.max(0, Math.min(x, window.innerWidth - r.width)),
      y: Math.max(0, Math.min(top, window.innerHeight - r.height)),
    });
    if (!el.contains(document.activeElement)) el.focus();
    // Again when the items change: a menu filled after it opened is taller.
  }, [x, y, items.length, above]);

  // Items that arrived after the menu opened, or a highlighted one that became unavailable.
  const firstEnabled = enabled[0] ?? -1;
  const focusGone = !enabled.includes(focus);
  useEffect(() => {
    if (focusGone) setFocus(firstEnabled);
  }, [focusGone, firstEnabled]);

  // A layout effect: one that ran later could take the focus back after a quick click has closed the menu.
  useLayoutEffect(() => {
    itemRefs.current[focus]?.focus();
  }, [focus]);

  useEffect(() => {
    // After the press, which places the focus itself.
    const close = () => {
      onClose();
      setTimeout(() => focusBack(back, null), 0);
    };
    const outside = (e: MouseEvent) => {
      const at = e.target as Node;
      if (!ref.current?.contains(at) && !toggle?.contains(at)) close();
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("blur", close);
    };
  }, [onClose, back, toggle]);

  /** The focus first: a dialog that the item opens remembers who had it. */
  const closeHere = () => {
    focusBack(back, ref.current);
    onClose();
  };

  const choose = (i: number) => {
    const item = items[i];
    if (!item || item.disabled) return;
    closeHere();
    item.onSelect();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = enabled.indexOf(focus);
    const modified = e.ctrlKey || e.altKey || e.metaKey;
    if (e.key.length === 1 && !modified && (e.key !== " " || isTyping(typed.current))) {
      const labels = enabled.map((i) => items[i]!.label);
      const to = enabled[typedMatch(typed.current, e.key, labels, at)];
      if (to !== undefined) setFocus(to);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    switch (e.key) {
      case "Escape":
      case "Tab":
        closeHere();
        break;
      case "ArrowDown":
        setFocus(enabled[(at + 1) % enabled.length] ?? -1);
        break;
      case "ArrowUp":
        setFocus(enabled[(at - 1 + enabled.length) % enabled.length] ?? -1);
        break;
      case "Home":
        setFocus(firstEnabled);
        break;
      case "End":
        setFocus(enabled[enabled.length - 1] ?? -1);
        break;
      case "Enter":
      case " ":
        choose(focus);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={ref}
      className="menu popup"
      role="menu"
      aria-label={label}
      aria-busy={busy || undefined}
      tabIndex={-1}
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {heading && (
        <div className="menu__heading" aria-hidden="true" title={heading}>
          {heading}
        </div>
      )}
      {items.map((it, i) => (
        <button
          key={it.label}
          ref={(b) => {
            itemRefs.current[i] = b;
          }}
          type="button"
          role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
          aria-checked={it.checked}
          // The comma: the second line is read after a pause, not run into the label.
          aria-label={it.detail ? `${it.label}, ${it.detail}` : undefined}
          tabIndex={i === focus ? 0 : -1}
          className={`menu__item${i === focus ? " menu__item--focus" : ""}${it.danger ? " menu__item--danger" : ""}`}
          disabled={it.disabled}
          // Announced as the item's keys, not as part of its name.
          aria-keyshortcuts={ariaKeys(it.hint)}
          onMouseEnter={() => !it.disabled && setFocus(i)}
          onClick={() => choose(i)}
        >
          <span className="menu__label">
            {marked && (
              <span className="menu__mark" aria-hidden="true">
                {it.checked && "✓"}
                {it.icon === "remove" && <BinIcon className="menu__icon" />}
              </span>
            )}
            {it.detail ? (
              <span className="menu__text">
                {it.label}
                <span className="menu__detail">{it.detail}</span>
              </span>
            ) : (
              it.label
            )}
          </span>
          {it.hint && (
            <span className="menu__hint" aria-hidden="true">
              {it.hint}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export const isMenuKey = (e: Pick<KeyboardEvent, "key" | "shiftKey">): boolean =>
  e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

/** `menu.back` is for the menu's `back`. */
export function useRowMenu<T>() {
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    item: T;
    back: HTMLElement | null;
  } | null>(null);
  const open = (item: T, x: number, y: number, back: HTMLElement | null) =>
    setMenu({ x, y, item, back });
  const close = () => setMenu(null);
  return { menu, open, close };
}

/**
 * The ways to open a row's menu: a right click, at the pointer, and the menu keys, below the row. The focus goes
 * back to the row's button.
 */
export function rowMenuEvents(show: (x: number, y: number, back: HTMLElement | null) => void) {
  const below = (row: HTMLElement) => {
    const r = row.getBoundingClientRect();
    show(r.left, r.bottom, row.querySelector("button") ?? row);
  };
  return {
    onContextMenu(e: RowMouseEvent<HTMLElement>) {
      e.preventDefault();
      // A menu key's click event has no position.
      if (e.clientX === 0 && e.clientY === 0) below(e.currentTarget);
      else show(e.clientX, e.clientY, e.currentTarget.querySelector("button") ?? e.currentTarget);
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      if (!isMenuKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      below(e.currentTarget);
    },
  };
}
