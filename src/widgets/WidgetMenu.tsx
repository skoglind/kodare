import type { MenuItem } from "../ui/ContextMenu";
import { MenuButton } from "../ui/MenuButton";
import type { WidgetMenuActions } from "./headerMenu";
import { updatedText } from "./states";

/** `tab`: of a widget in a tab of its own, and stands in the row of tabs. */
export function WidgetMenu({
  title,
  actions,
  updatedAt,
  tab = false,
}: {
  title: string;
  actions: WidgetMenuActions;
  updatedAt: number | null;
  tab?: boolean;
}) {
  const { own = [], openSettings, moveUp, moveDown, hide } = actions;
  const itemsOf = (byKeyboard: boolean) => {
    const items: MenuItem[] = [...own];
    if (openSettings) items.push({ label: "Settings…", onSelect: () => openSettings(byKeyboard) });
    if (moveUp !== undefined)
      items.push({ label: "Move up", disabled: moveUp === null, onSelect: () => moveUp?.() });
    if (moveDown !== undefined)
      items.push({ label: "Move down", disabled: moveDown === null, onSelect: () => moveDown?.() });
    if (hide)
      items.push(
        tab
          ? { label: "Hide tab", onSelect: hide }
          : { label: "Remove from Widgets", icon: "remove", onSelect: hide },
      );
    return items;
  };
  if (itemsOf(false).length === 0) return null;
  const updated = updatedAt !== null ? updatedText(Date.now() - updatedAt) : null;
  return (
    <MenuButton
      kind="icon"
      className={tab ? "panel__tabs-menu" : "widget__menu"}
      aria-label={`${title} options`}
      title="Options"
      menu={`${title} options`}
      heading={updated ? `${title} · ${updated.toLowerCase()}` : title}
      items={itemsOf}
    >
      ⋯
    </MenuButton>
  );
}
