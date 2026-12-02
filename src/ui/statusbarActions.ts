// What the statusbar's fields open (T-INV-51, D-196; WA-14, WB-30): the Git field the Workspace tab with the Git
// widget expanded, the Claude field the Agents widget (or the Claude widget when Agents is not shown), the usage field
// Settings › Global › Claude usage, "Claude: asking in …" that project. The left panel is shown when hidden and the
// widget scrolled into view. Activated with the keyboard, the focus moves there too (the widget's header, the
// settings section's heading); a pointer click leaves it to focus return, which gives it back to the terminal
// (T-UX-01).
import type { WidgetId, WidgetSetting } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import { DEFAULT_WIDGETS } from "../state/settingsStore";
import { shownWidgets } from "../widgets/registry";
import type { WorkspaceServices } from "../widgets/WorkspaceHost";
import { requestSettingsTab } from "./settings/fieldDrafts";
import type { StatusBarActions } from "./StatusBar";

export interface StatusBarActionDeps {
  store: ProjectStoreApi;
  /** The widgets and their settings; null (shell tests): every widget counts as shown. */
  workspace: WorkspaceServices | null;
  /** Opens the Settings view in the project's Documents; without it the usage field is text. */
  openSettings?(projectId: string): void;
  /** Runs `fn` once the page shows the change (default: the next macrotask, after React's update). */
  defer?(fn: () => void): void;
  /** The page (tests may pass their own). */
  doc?: Document;
}

/** The widgets project `projectId` shows in its Workspace tab, in order; null when unknown. */
export function workspaceWidgets(
  workspace: WorkspaceServices | null,
  projectId: string,
): WidgetId[] | null {
  if (!workspace) return null;
  const configured: readonly WidgetSetting[] =
    workspace.projectSettings?.getState().byProject[projectId]?.settings?.workspace.widgets ??
    workspace.settings.getState().settings?.workspace.widgets ??
    DEFAULT_WIDGETS;
  return shownWidgets(configured, workspace.widgets).map((w) => w.id);
}

/** The first of `wanted` the project shows (all count when unknown); null: none of them. */
export function pickWidget(
  shown: readonly WidgetId[] | null,
  wanted: readonly WidgetId[],
): WidgetId | null {
  return wanted.find((id) => shown === null || shown.includes(id)) ?? null;
}

export function createStatusBarActions(deps: StatusBarActionDeps): StatusBarActions {
  const { store } = deps;
  const defer = deps.defer ?? ((fn: () => void) => setTimeout(fn, 0));
  const doc = () => deps.doc ?? document;

  /** The Workspace tab of the active project with the first of `wanted` expanded (the tab alone without any). */
  const showWidget = (wanted: readonly WidgetId[], keyboard: boolean) => {
    const projectId = store.getState().activeId;
    if (projectId === null) return;
    const widget = pickWidget(workspaceWidgets(deps.workspace, projectId), wanted);
    const s = store.getState();
    s.updateLayout(projectId, (l) => (l.explorerVisible ? l : { ...l, explorerVisible: true }));
    s.setLeftTab(projectId, "workspace");
    if (widget) s.setWidgetCollapsed(projectId, widget, false);
    defer(() => {
      const title = widget
        ? doc().getElementById(`widget-${projectId}-${widget}-title`)
        : doc().getElementById(`left-tab-${projectId}-workspace`);
      title?.closest("section")?.scrollIntoView?.({ block: "nearest" });
      if (keyboard) title?.focus();
    });
  };

  return {
    showGit: (keyboard) => showWidget(["git"], keyboard),
    showAgents: (keyboard) => showWidget(["agents", "claude"], keyboard),
    showUsage: deps.openSettings
      ? (keyboard) => {
          const projectId = store.getState().activeId;
          if (projectId === null) return;
          deps.openSettings!(projectId);
          requestSettingsTab(projectId, "global", { id: "settings-usage", focus: keyboard });
        }
      : undefined,
    showProject: (projectId) => {
      if (store.getState().projects.some((p) => p.id === projectId))
        store.getState().activate(projectId);
    },
  };
}
