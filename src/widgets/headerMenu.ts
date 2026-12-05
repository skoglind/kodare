// A widget header's menu (T-INV-52, WB-33, D-196: a menu, not drag and drop): "Settings for this widget" opens
// Settings › Project at the widget's subgroup (only a widget with settings of its own, TASK-000109), "Move up" /
// "Move down" swap it with its neighbour in the Workspace tab and "Remove from Workspace" ("Hide tab" for a tab of its
// own) turns it off — the last three write the project's `workspace.widgets` (its `.kodare/settings.json`). The
// Workspace's + Add widget and the tab row's ⌄ turn them on again (TASK-000109, DEC-000051).
import type { WidgetId, WidgetSetting } from "../ipc/types";
import type { ViewId } from "../state/documents";
import { openSettingsAt } from "./SettingsButton";
import { WIDGETS_WITH_SETTINGS } from "./registry";

export interface WidgetMenuActions {
  /** Opens Settings at this widget's subgroup; `keyboard`: the focus goes to its heading. */
  openSettings?(keyboard: boolean): void;
  /** Absent: not offered (a widget in a tab of its own); null: offered, but not possible here (the first one). */
  moveUp?: (() => void) | null;
  moveDown?: (() => void) | null;
  hide?(): void;
}

/** `list` with the entries `a` and `b` swapped (the others keep their places, also hidden ones). */
export function swapWidgets(
  list: readonly WidgetSetting[],
  a: WidgetId,
  b: WidgetId,
): WidgetSetting[] {
  const ea = list.find((w) => w.id === a);
  const eb = list.find((w) => w.id === b);
  if (!ea || !eb) return [...list];
  return list.map((w) => (w.id === a ? eb : w.id === b ? ea : w));
}

/** `list` with `id` hidden (added, hidden, to a list written before it had the entry). */
export const hideWidget = (list: readonly WidgetSetting[], id: WidgetId): WidgetSetting[] =>
  list.some((w) => w.id === id)
    ? list.map((w) => (w.id === id ? { ...w, visible: false } : w))
    : [...list, { id, visible: false }];

/** `list` with `id` shown, moved to the end (where + Add widget put it; added to a list written before it had the
 * entry). The other entries keep their places. */
export const showWidget = (list: readonly WidgetSetting[], id: WidgetId): WidgetSetting[] => [
  ...list.filter((w) => w.id !== id),
  { id, visible: true },
];

/** `list` with tab `id` shown or hidden in place (a tab's entry; the tabs keep their order). */
export const setTabShown = (
  list: readonly WidgetSetting[],
  id: WidgetId,
  visible: boolean,
): WidgetSetting[] =>
  list.some((w) => w.id === id)
    ? list.map((w) => (w.id === id ? { ...w, visible } : w))
    : [...list, { id, visible }];

/**
 * The menu's actions for widget `id` of project `projectId`. `configured`: the project's whole list as it sees it;
 * `neighbours`: the widgets shown before and after it in the Workspace tab (null at an end), absent for a widget in a
 * tab of its own (no Move); `settingId`: the list entry it stands for (the Tasks tab: `tasksTab`).
 */
export function widgetMenuActions({
  projectId,
  id,
  settingId = id,
  configured,
  neighbours,
  openView,
  writeWidgets,
}: {
  projectId: string;
  id: WidgetId;
  settingId?: WidgetId;
  configured: readonly WidgetSetting[];
  neighbours?: { before: WidgetId | null; after: WidgetId | null };
  openView?: (view: ViewId) => void;
  writeWidgets?: (widgets: readonly WidgetSetting[]) => void;
}): WidgetMenuActions {
  const actions: WidgetMenuActions = {};
  if (openView && WIDGETS_WITH_SETTINGS.includes(id))
    actions.openSettings = (keyboard) =>
      openSettingsAt(
        openView,
        projectId,
        {
          label: "Settings for this widget",
          tab: "project",
          section: `settings-widget-${id}`,
        },
        keyboard,
      );
  if (writeWidgets) {
    if (neighbours) {
      const { before, after } = neighbours;
      actions.moveUp =
        before !== null ? () => writeWidgets(swapWidgets(configured, id, before)) : null;
      actions.moveDown =
        after !== null ? () => writeWidgets(swapWidgets(configured, id, after)) : null;
    }
    actions.hide = () => writeWidgets(hideWidget(configured, settingId));
  }
  return actions;
}
