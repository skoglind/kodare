// The left panel's tab row (Files, Workspace and the optional tabs; REQ-WS-01, TASK-000109, DEC-000051). It stays on
// one line: the tabs that do not fit are left out of the row (the selected one always stays) and listed in the ⌄ menu
// at its end, which also turns the optional tabs (Tasks, Decisions, Activity, Jira, Changelog) on and off — so the
// tabs are chosen where they are, not in Settings. Arrow keys move between the tabs in the row.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { useElementSize } from "./useElementSize";
import type { LeftTab } from "../state/projects";
import type { WidgetId } from "../ipc/types";

/** An optional tab in the ⌄ menu: its settings entry, its name, whether it is on, and why it does not show yet. */
export interface TabChoice {
  id: WidgetId;
  label: string;
  shown: boolean;
  /** On, but not shown until this is so (e.g. "Shown once the AI workspace has tasks/"); null: nothing missing. */
  waiting: string | null;
}

export interface LeftTabRowProps {
  projectId: string;
  tabs: readonly (readonly [LeftTab, string])[];
  selected: LeftTab;
  onSelect(tab: LeftTab): void;
  /** A badge after a tab's name (open decisions, tasks waiting). */
  badge(tab: LeftTab): ReactNode;
  /** The optional tabs to choose from; empty (or no `onChoose`): the menu lists only the tabs that do not fit. */
  choices: readonly TabChoice[];
  onChoose?(id: WidgetId, shown: boolean): void;
  /** The row is on screen (an inactive project's is not laid out: nothing is measured then). */
  active: boolean;
}

/** The space between two tabs (the `.panel__tabs` gap). */
const GAP = 2;
/** The width kept for the ⌄ button alone, and with a "+N" count. */
const MORE_PLAIN = 26;
const MORE_RESERVE = 44;

/**
 * Which tabs fit in `room` pixels, in their order, given each one's width: the first ones that fit, and the selected
 * one always. The first `pinned` tabs (Files and Workspace) are never left out to make room for it: optional ones are
 * left out from the end instead. Exported for its tests.
 */
export function fittingTabs<T>(
  tabs: readonly T[],
  widths: ReadonlyMap<T, number>,
  room: number,
  selected: T,
  pinned = 2,
): Set<T> {
  const width = (t: T) => (widths.get(t) ?? 0) + GAP;
  const fit = new Set<T>();
  let used = 0;
  for (const t of tabs) {
    if (used + width(t) > room) break;
    fit.add(t);
    used += width(t);
  }
  if (fit.has(selected) || !tabs.includes(selected)) return fit;
  // Make room for the selected tab: leave out the last fitting optional tabs until it fits.
  used += width(selected);
  const optional = [...fit].filter((t) => tabs.indexOf(t) >= pinned);
  while (used > room && optional.length > 0) {
    const last = optional.pop()!;
    fit.delete(last);
    used -= width(last);
  }
  fit.add(selected);
  return fit;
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
}: LeftTabRowProps) {
  const [rowRef, size] = useElementSize<HTMLElement>(active);
  const buttons = useRef(new Map<LeftTab, HTMLButtonElement>());
  const more = useRef<HTMLButtonElement>(null);
  const [inRow, setInRow] = useState<ReadonlySet<LeftTab> | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  const key = tabs.map(([t, label]) => `${t}:${label}`).join("|");

  // Measured after every layout change: a tab left out of the row is still laid out (out of the flow, invisible),
  // so its width is known when there is room for it again.
  useLayoutEffect(() => {
    if (!active || size.width === 0) return;
    const row = buttons.current.get(tabs[0]![0])?.parentElement;
    // Not laid out (an inactive project, a test without layout): every tab stays in the row.
    if (!row || row.clientWidth === 0) return;
    const style = getComputedStyle(row);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const widths = new Map<LeftTab, number>();
    for (const [t] of tabs) widths.set(t, buttons.current.get(t)?.offsetWidth ?? 0);
    const ids = tabs.map(([t]) => t);
    // Room for ⌄ alone; when tabs are left out it shows "+N" too, so it is measured again with that reserve (fixed,
    // so the row does not flicker as N changes).
    const free = row.clientWidth - padding - GAP;
    let fit = fittingTabs(ids, widths, free - MORE_PLAIN, selected);
    if (fit.size < ids.length) fit = fittingTabs(ids, widths, free - MORE_RESERVE, selected);
    setInRow((now) =>
      now && now.size === fit.size && [...fit].every((t) => now.has(t)) ? now : fit,
    );
    // `key` stands for `tabs` (a new array each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, selected, size.width, active]);

  const shownInRow = (t: LeftTab) => inRow === null || inRow.has(t);
  const visibleTabs = tabs.filter(([t]) => shownInRow(t));
  const outOfRow = tabs.filter(([t]) => !shownInRow(t));
  const items: MenuItem[] = [
    ...outOfRow.map(([t, label]) => ({ label: `Open ${label}`, onSelect: () => onSelect(t) })),
    ...(onChoose
      ? choices.map((c) => ({
          label: c.label,
          checked: c.shown,
          detail: c.shown && c.waiting ? c.waiting : undefined,
          onSelect: () => onChoose(c.id, !c.shown),
        }))
      : []),
  ];

  return (
    <header
      ref={rowRef}
      className="panel__header panel__tabs panel__tabs--row"
      role="tablist"
      aria-label="Explorer"
    >
      {tabs.map(([tab, label]) => {
        const out = !shownInRow(tab);
        const index = visibleTabs.findIndex(([t]) => t === tab);
        return (
          <button
            key={tab}
            ref={(b) => {
              if (b) buttons.current.set(tab, b);
              else buttons.current.delete(tab);
            }}
            type="button"
            role="tab"
            id={`left-tab-${projectId}-${tab}`}
            className={`panel__tab${out ? " panel__tab--out" : ""}`}
            aria-selected={selected === tab}
            aria-controls={`left-panel-${projectId}-${tab}`}
            // Out of the row: not reached with Tab or the arrows (the ⌄ menu opens it), nor read as a tab.
            aria-hidden={out || undefined}
            tabIndex={!out && selected === tab ? 0 : -1}
            onClick={() => onSelect(tab)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              const by = e.key === "ArrowRight" ? 1 : -1;
              const next = visibleTabs[(index + by + visibleTabs.length) % visibleTabs.length]![0];
              onSelect(next);
              document.getElementById(`left-tab-${projectId}-${next}`)?.focus();
            }}
          >
            {label}
            {badge(tab)}
          </button>
        );
      })}
      {items.length > 0 && (
        <button
          ref={more}
          type="button"
          className="panel__tabs-more"
          aria-label={outOfRow.length > 0 ? `Tabs (${outOfRow.length} more)` : "Tabs"}
          title={
            outOfRow.length > 0 ? `${outOfRow.length} more, and which tabs show` : "Which tabs show"
          }
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            // `detail` is 0 for Enter / Space (no pointer click).
            setMenu(menu ? null : { x: r.left, y: r.bottom, keyboard: e.detail === 0 });
          }}
        >
          {outOfRow.length > 0 && <span className="panel__tabs-count">+{outOfRow.length}</span>}⌄
        </button>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Tabs"
          heading="Tabs"
          items={items}
          onClose={() => {
            setMenu(null);
            if (menu.keyboard) more.current?.focus();
          }}
        />
      )}
    </header>
  );
}
