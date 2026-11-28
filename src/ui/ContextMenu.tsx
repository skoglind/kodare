// A small context menu (terminal panes now, Explorer in M3). Opens at a point, keeps inside the window, closes on
// Escape, Tab, a click outside, blur or after choosing an item. Arrow keys move, Enter chooses. Keyboard focus is
// always on the highlighted item (roving tabindex), so what a screen reader announces is what Enter runs.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  onSelect(): void;
  disabled?: boolean;
  /** Shown right-aligned, e.g. "Ctrl+Shift+C". */
  hint?: string;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose(): void;
  label?: string;
}

export function ContextMenu({ x, y, items, onClose, label = "Context menu" }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const [focus, setFocus] = useState(enabled[0] ?? -1);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(0, Math.min(x, window.innerWidth - r.width)),
      y: Math.max(0, Math.min(y, window.innerHeight - r.height)),
    });
    el.focus();
  }, [x, y]);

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
      tabIndex={-1}
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) => (
        <button
          key={it.label}
          ref={(b) => {
            itemRefs.current[i] = b;
          }}
          type="button"
          role="menuitem"
          tabIndex={i === focus ? 0 : -1}
          className={`menu__item${i === focus ? " menu__item--focus" : ""}`}
          disabled={it.disabled}
          onMouseEnter={() => !it.disabled && setFocus(i)}
          onClick={() => choose(i)}
        >
          <span>{it.label}</span>
          {it.hint && <span className="menu__hint">{it.hint}</span>}
        </button>
      ))}
    </div>
  );
}
