// A small context menu (terminal panes now, Explorer in M3). Opens at a point, keeps inside the window, closes on
// Escape, Tab, a click outside, blur or after choosing an item. Arrow keys move, Enter chooses. Keyboard focus is
// always on the highlighted item (roving tabindex), so what a screen reader announces is what Enter runs. A menu may
// carry a first line naming what it is for (`heading`, not an item) and may be filled after it opened (`busy` while
// it waits; the first enabled item takes the focus when the items arrive, T-INV-42). An item may be an on/off one
// (`checked`: a menuitemcheckbox with a ✓, T-INV-48's Inbox window options).
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  onSelect(): void;
  disabled?: boolean;
  /** Shown right-aligned, e.g. "Ctrl+Shift+C". */
  hint?: string;
  /** An on/off item (`menuitemcheckbox`, a ✓ when on); absent for a plain item. */
  checked?: boolean;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose(): void;
  label?: string;
  /** A first line naming what the menu is for (the label says it to screen readers). */
  heading?: string;
  /** The items are still being fetched (`aria-busy`). */
  busy?: boolean;
  /** `y` is the menu's bottom edge (a menu opened upwards from the bottom bar, T-INV-57); else its top edge. */
  above?: boolean;
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  label = "Context menu",
  heading,
  busy = false,
  above = false,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const [focus, setFocus] = useState(enabled[0] ?? -1);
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
    // Again when the items change (a menu filled after it opened is taller).
  }, [x, y, items.length, above]);

  // Items that arrived after the menu opened (or a highlighted one that became unavailable): the first enabled one.
  const firstEnabled = enabled[0] ?? -1;
  const focusGone = !enabled.includes(focus);
  useEffect(() => {
    if (focusGone) setFocus(firstEnabled);
  }, [focusGone, firstEnabled]);

  useEffect(() => {
    itemRefs.current[focus]?.focus();
  }, [focus]);

  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const choose = (i: number) => {
    const item = items[i];
    if (!item || item.disabled) return;
    onClose();
    item.onSelect();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = enabled.indexOf(focus);
    switch (e.key) {
      case "Escape":
      case "Tab":
        onClose();
        break;
      case "ArrowDown":
        setFocus(enabled[(at + 1) % enabled.length] ?? -1);
        break;
      case "ArrowUp":
        setFocus(enabled[(at - 1 + enabled.length) % enabled.length] ?? -1);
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
      className="menu"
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
          tabIndex={i === focus ? 0 : -1}
          className={`menu__item${i === focus ? " menu__item--focus" : ""}`}
          disabled={it.disabled}
          // The hint is announced as the item's keys, not as part of its name.
          aria-keyshortcuts={it.hint?.replace(/\bCtrl\b/g, "Control")}
          onMouseEnter={() => !it.disabled && setFocus(i)}
          onClick={() => choose(i)}
        >
          <span>
            {it.checked !== undefined && (
              <span className="menu__check" aria-hidden="true">
                {it.checked ? "✓" : ""}
              </span>
            )}
            {it.label}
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
