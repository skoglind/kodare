// A pointer click leaves the focus to focus return, which gives it back to the terminal; the
// keyboard moves it along.
import type { WidgetId } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import { shownWidgets } from "../widgets/registry";
import { configuredWidgets, type WorkspaceServices } from "../widgets/WorkspaceHost";
import { requestSettingsTab } from "./settings/fieldDrafts";
import type { StatusBarActions } from "./StatusBar";

interface StatusBarActionDeps {
  store: ProjectStoreApi;
  /** Null (shell tests): every widget counts as shown. */
  workspace: WorkspaceServices | null;
  openSettings?(projectId: string): void;
  openUsageRules?(projectId: string, focus: boolean): void;
  defer?(fn: () => void): void;
}

function workspaceWidgets(
  workspace: WorkspaceServices | null,
  projectId: string,
): WidgetId[] | null {
  if (!workspace) return null;
  return shownWidgets(configuredWidgets(workspace, projectId), workspace.widgets).map((w) => w.id);
}

function pickWidget(
  shown: readonly WidgetId[] | null,
  wanted: readonly WidgetId[],
): WidgetId | null {
  return wanted.find((id) => shown === null || shown.includes(id)) ?? null;
}

export function createStatusBarActions(deps: StatusBarActionDeps): StatusBarActions {
  const { store } = deps;
  const defer = deps.defer ?? ((fn: () => void) => setTimeout(fn, 0));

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
        ? document.getElementById(`widget-${projectId}-${widget}-title`)
        : document.getElementById(`left-tab-${projectId}-workspace`);
      title?.closest("section")?.scrollIntoView({ block: "nearest" });
      if (keyboard) title?.focus();
    });
  };

  return {
    showGit: (keyboard) => showWidget(["git"], keyboard),
    showUsageSetUp: deps.openSettings
      ? (keyboard) => {
          const projectId = store.getState().activeId;
          if (projectId === null) return;
          deps.openSettings!(projectId);
          requestSettingsTab(projectId, "global", { id: "settings-usage", focus: keyboard });
        }
      : undefined,
    showUsageRules: deps.openUsageRules
      ? (keyboard) => {
          const projectId = store.getState().activeId;
          if (projectId !== null) deps.openUsageRules!(projectId, keyboard);
        }
      : undefined,
    showProject: (projectId) => {
      if (store.getState().projects.some((p) => p.id === projectId))
        store.getState().activate(projectId);
    },
  };
}
