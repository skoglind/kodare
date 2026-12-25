// A decision's menu, the same in every list of them.
import { ContextMenu, rowMenuEvents, useRowMenu, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice } from "../../ui/notify";
import type { DecisionEntry } from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import { decisionTitle } from "../../state/decisions";
import { visible } from "../../text/visible";

/** Each entry shows where its service is given. */
export interface DecisionMenuServices {
  openInbox?(projectId: string, decisionId?: string): void;
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

export function useDecisionMenu(
  projectId: string,
  { openInbox, copy, notify }: DecisionMenuServices,
  open?: (id: string) => void,
) {
  const { menu, open: show, close } = useRowMenu<DecisionEntry>();
  const itemsOf = ({ id }: DecisionEntry): MenuItem[] => {
    const items: MenuItem[] = [];
    if (open) items.push({ label: "Open", onSelect: () => open(id) });
    if (openInbox)
      items.push({ label: "Open in Decision Inbox", onSelect: () => openInbox(projectId, id) });
    if (copy)
      items.push({ label: "Copy ID", onSelect: () => copyWithNotice({ copy, notify }, id, id) });
    return items;
  };
  return {
    /** For the element around the row's button. */
    rowEvents: (entry: DecisionEntry) =>
      rowMenuEvents((x, y, back) => {
        if (itemsOf(entry).length > 0) show(entry, x, y, back);
      }),
    menuElement: menu && (
      <ContextMenu
        x={menu.x}
        y={menu.y}
        heading={visible(decisionTitle(menu.item.id, menu.item))}
        label={`Actions for decision ${menu.item.id}`}
        items={itemsOf(menu.item)}
        back={menu.back}
        onClose={close}
      />
    ),
  };
}
