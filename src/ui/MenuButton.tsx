import { useState, type ReactNode, type Ref } from "react";
import { Button, type ButtonKind } from "./common/Button";
import { ContextMenu, type MenuItem } from "./ContextMenu";

interface MenuButtonProps {
  /** A function: asked while the menu is open, with whether the keyboard opened it. */
  items: readonly MenuItem[] | ((byKeyboard: boolean) => readonly MenuItem[]);
  /** The menu's name. */
  menu: string;
  heading?: string;
  /** "plain": without the look of a button, for a row of tabs. */
  kind?: ButtonKind | "plain";
  above?: boolean;
  onOpen?(): void;
  className?: string;
  title?: string;
  "aria-label"?: string;
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}

/** A button and its menu: a second press closes it, and the focus comes back to the button. */
export function MenuButton({
  items,
  menu,
  heading,
  kind = "normal",
  above = false,
  onOpen,
  children,
  ...button
}: MenuButtonProps) {
  const [open, setOpen] = useState<{
    x: number;
    y: number;
    byKeyboard: boolean;
    from: HTMLElement;
  } | null>(null);
  const shared = {
    ...button,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open !== null,
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      if (open) return setOpen(null);
      onOpen?.();
      const from = e.currentTarget;
      const r = from.getBoundingClientRect();
      // `detail` is 0 for Enter and Space.
      setOpen({ x: r.left, y: above ? r.top : r.bottom, byKeyboard: e.detail === 0, from });
    },
    children,
  };
  return (
    <>
      {kind === "plain" ? <button type="button" {...shared} /> : <Button kind={kind} {...shared} />}
      {open && (
        <ContextMenu
          x={open.x}
          y={open.y}
          above={above}
          label={menu}
          heading={heading}
          items={typeof items === "function" ? items(open.byKeyboard) : items}
          back={open.from}
          toggle={open.from}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
