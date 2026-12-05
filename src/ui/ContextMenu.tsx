// A small context menu (terminal panes now, Explorer in M3). Opens at a point, keeps inside the window, closes on
// Escape, Tab, a click outside, blur or after choosing an item. Arrow keys move, Enter chooses. Keyboard focus is
// always on the highlighted item (roving tabindex), so what a screen reader announces is what Enter runs. A menu may
// carry a first line naming what it is for (`heading`, not an item) and may be filled after it opened (`busy` while
// it waits; the first enabled item takes the focus when the items arrive, T-INV-42). An item may be an on/off one
// (`checked`: a menuitemcheckbox with a ✓, T-INV-48's Inbox window options), carry an icon before its label and a
// second, dimmed line saying what it does (`detail`: the Workspace's + Add widget, TASK-000109).
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  onSelect(): void;
  disabled?: boolean;
  /** Shown right-aligned, e.g. "Ctrl+Shift+C". */
  hint?: string;
  /** An on/off item (`menuitemcheckbox`, a ✓ when on); absent for a plain item. */
  checked?: boolean;
  /** An icon before the label (decorative: the label says what the item does). */
  icon?: "remove";
  /** A second, dimmed line under the label: what the item does or shows (part of its accessible name). */
  detail?: string;
}

/** The menu's icons: small strokes in the text colour (no emoji, which ignore the theme). */
function MenuIcon({ icon }: { icon: NonNullable<MenuItem["icon"]> }) {
  switch (icon) {
    case "remove":
      // A bin.
      return (
        <svg className="menu__icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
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
          // The second line is read after a pause, not run into the label.
          aria-label={it.detail ? `${it.label}, ${it.detail}` : undefined}
          tabIndex={i === focus ? 0 : -1}
          className={`menu__item${i === focus ? " menu__item--focus" : ""}`}
          disabled={it.disabled}
          // The hint is announced as the item's keys, not as part of its name.
          aria-keyshortcuts={it.hint?.replace(/\bCtrl\b/g, "Control")}
          onMouseEnter={() => !it.disabled && setFocus(i)}
          onClick={() => choose(i)}
        >
          <span className="menu__label">
            {it.checked !== undefined && (
              <span className="menu__check" aria-hidden="true">
                {it.checked ? "✓" : ""}
              </span>
            )}
            {it.icon && <MenuIcon icon={it.icon} />}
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
