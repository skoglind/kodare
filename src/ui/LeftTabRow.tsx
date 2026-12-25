import { useLayoutEffect, useState, type ReactNode } from "react";
import type { MenuItem } from "./ContextMenu";
import { MenuButton } from "./MenuButton";
import { TabList } from "./common/TabList";
import { LeftTabIcon } from "./LeftTabIcon";
import { useElementSize } from "./useElementSize";
import type { LeftTab } from "../state/projects";
import { LEFT_TAB } from "../widgets/leftTabs";

export interface TabChoice {
  tab: LeftTab;
  shown: boolean;
  /** What must happen before the tab shows; null: nothing missing. */
  waiting: string | null;
}

interface LeftTabRowProps {
  projectId: string;
  tabs: readonly LeftTab[];
  selected: LeftTab;
  onSelect(tab: LeftTab): void;
  badge(tab: LeftTab): ReactNode;
  choices: readonly TabChoice[];
  onChoose?(choice: TabChoice, shown: boolean): void;
  active: boolean;
  /** Of the selected tab. */
  menu?: ReactNode;
}

const ICONS = "panel__tabs--icons";

/** Laid out with every tab's words, before it is painted: the answer depends on the width alone. */
function wordsFit(header: HTMLElement): boolean {
  const icons = header.classList.contains(ICONS);
  header.classList.remove(ICONS);
  const style = getComputedStyle(header);
  const px = (value: string) => parseFloat(value) || 0;
  const items = [...header.children] as HTMLElement[];
  const words =
    items.reduce((sum, item) => sum + item.offsetWidth, 0) + px(style.columnGap) * items.length;
  const fits = words <= header.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
  if (icons) header.classList.add(ICONS);
  return fits;
}

export function LeftTabRow({
  projectId,
  tabs,
  selected,
  onSelect,
  badge,
  choices,
  onChoose,
  active,
  menu,
}: LeftTabRowProps) {
  const [rowRef, size] = useElementSize<HTMLElement>(active);
  const [icons, setIcons] = useState(false);
  const tabId = (tab: LeftTab) => `left-tab-${projectId}-${tab}`;
  const firstId = tabId(tabs[0]!);
  const key = tabs.join("|");

  // The badges render from their own sources, so the row watches its content.
  useLayoutEffect(() => {
    if (!active || size.width === 0) return;
    const header = document.getElementById(firstId)?.parentElement;
    if (!header) return;
    const measure = () => {
      // Not laid out (an inactive project): as it was.
      if (header.clientWidth > 0) setIcons(!wordsFit(header));
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(header, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [key, firstId, size.width, active]);

  const items: MenuItem[] = onChoose
    ? choices.map((c) => ({
        label: LEFT_TAB[c.tab].label,
        checked: c.shown,
        detail: c.shown && c.waiting ? c.waiting : undefined,
        onSelect: () => onChoose(c, !c.shown),
      }))
    : [];

  return (
    <TabList
      ref={rowRef}
      className={`panel__header panel__tabs panel__tabs--row${icons ? ` ${ICONS}` : ""}`}
      label="Explorer"
      tabClass="panel__tab"
      tabs={tabs.map((tab) => ({
        id: tab,
        title: icons ? LEFT_TAB[tab].label : undefined,
        label: (
          <>
            <LeftTabIcon tab={tab} />
            <span className="panel__tab-label">{LEFT_TAB[tab].label}</span>
            {badge(tab)}
          </>
        ),
      }))}
      selected={selected}
      onSelect={onSelect}
      tabId={tabId}
      panelId={(tab) => `left-panel-${projectId}-${tab}`}
    >
      {menu}
      {items.length > 0 && (
        <MenuButton
          kind="plain"
          className="panel__tabs-more"
          aria-label="Tabs"
          title="Which tabs show"
          menu="Tabs"
          heading="Tabs"
          items={items}
        >
          ⌄
        </MenuButton>
      )}
    </TabList>
  );
}
