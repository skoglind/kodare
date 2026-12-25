// A row of tabs over one place, where moving to a tab shows it. Projects and open documents, which are moved and closed
// too, have rows of their own.
import type { ReactNode, Ref } from "react";
import { tabRowKey } from "./rowKeys";

export interface Tab<T extends string> {
  id: T;
  label: ReactNode;
  title?: string;
}

interface TabListProps<T extends string> {
  /** Says what the row is of. */
  label: string;
  tabs: readonly Tab<T>[];
  selected: T;
  onSelect(tab: T): void;
  tabId(tab: T): string;
  panelId(tab: T): string;
  tabClass: string;
  className: string;
  hidden?: boolean;
  /** The view begins at the chosen tab. */
  startsView?: boolean;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
}

export function TabList<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
  tabId,
  panelId,
  tabClass,
  className,
  hidden,
  startsView = false,
  ref,
  children,
}: TabListProps<T>) {
  return (
    <header ref={ref} className={className} role="tablist" aria-label={label} hidden={hidden}>
      {tabs.map((tab, i) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={tabId(tab.id)}
          className={tabClass}
          aria-selected={selected === tab.id}
          aria-controls={panelId(tab.id)}
          title={tab.title}
          tabIndex={selected === tab.id ? 0 : -1}
          data-view-place={startsView && selected === tab.id ? "start" : undefined}
          onClick={() => onSelect(tab.id)}
          onKeyDown={(e) => {
            const to = tabRowKey(e, i, tabs.length);
            if (to === null) return;
            e.preventDefault();
            const next = tabs[to]!.id;
            onSelect(next);
            document.getElementById(tabId(next))?.focus();
          }}
        >
          {tab.label}
        </button>
      ))}
      {children}
    </header>
  );
}
