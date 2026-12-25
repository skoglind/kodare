import type { WidgetId, WidgetSetting } from "../ipc/types";
import { openSettingsAt } from "./SettingsButton";
import type { MenuItem } from "../ui/ContextMenu";
import type { WidgetOpeners } from "./WidgetContent";
import { WIDGETS_WITH_SETTINGS, type WidgetDefinition } from "./registry";

export interface WidgetMenuActions {
  own?: readonly MenuItem[];
  openSettings?(keyboard: boolean): void;
  /** Absent: not offered; null: offered, but not possible here. */
  moveUp?: (() => void) | null;
  moveDown?: (() => void) | null;
  hide?(): void;
}

function swapWidgets(list: readonly WidgetSetting[], a: WidgetId, b: WidgetId): WidgetSetting[] {
  const ea = list.find((w) => w.id === a);
  const eb = list.find((w) => w.id === b);
  if (!ea || !eb) return [...list];
  return list.map((w) => (w.id === a ? eb : w.id === b ? ea : w));
}

export const showWidget = (list: readonly WidgetSetting[], id: WidgetId): WidgetSetting[] => [
  ...list.filter((w) => w.id !== id),
  { id, visible: true },
];

/** A list written before the widget existed has no entry for it. */
export const setTabShown = (
  list: readonly WidgetSetting[],
  id: WidgetId,
  visible: boolean,
): WidgetSetting[] =>
  list.some((w) => w.id === id)
    ? list.map((w) => (w.id === id ? { ...w, visible } : w))
    : [...list, { id, visible }];

/** Of the project's whole list, as it is when the change is written. */
export type WidgetsChange = (now: readonly WidgetSetting[]) => WidgetSetting[];

/**
 * `neighbours`: the widgets shown before and after it
 * (null at an end), absent for a widget in a tab of its own.
 */
export function widgetMenuActions({
  projectId,
  definition,
  neighbours,
  openers,
  writeWidgets,
}: {
  projectId: string;
  definition: Pick<WidgetDefinition, "id" | "menu">;
  neighbours?: { before: WidgetId | null; after: WidgetId | null };
  openers: WidgetOpeners;
  writeWidgets?: (change: WidgetsChange) => void;
}): WidgetMenuActions {
  const { id } = definition;
  const { openView } = openers;
  const actions: WidgetMenuActions = {};
  if (definition.menu) actions.own = definition.menu({ projectId, ...openers });
  if (openView && WIDGETS_WITH_SETTINGS.includes(id))
    actions.openSettings = (keyboard) =>
      openSettingsAt(
        openView,
        projectId,
        { tab: "project", section: `settings-widget-${id}` },
        keyboard,
      );
  if (writeWidgets) {
    if (neighbours) {
      const { before, after } = neighbours;
      actions.moveUp =
        before !== null ? () => writeWidgets((now) => swapWidgets(now, id, before)) : null;
      actions.moveDown =
        after !== null ? () => writeWidgets((now) => swapWidgets(now, id, after)) : null;
    }
    actions.hide = () => writeWidgets((now) => setTabShown(now, id, false));
  }
  return actions;
}
