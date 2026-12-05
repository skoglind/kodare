// The Workspace panel's widgets (REQ-WS-01..04): what each one is, where its data comes from and how it is shown.
// The composition root builds the list from the widgets that exist (Git in T-M9-04, Agents in M10, Jira in M11,
// Activity and Changelog in M12, Decisions in M7) with their sources; the settings' order and visibility apply to
// the ones that exist.
import type { ComponentType } from "react";
import type { WidgetId, WidgetSetting } from "../ipc/types";
import type { Source } from "../state/sources";
import type { ViewId } from "../state/documents";
import type { SettingsTab } from "../ui/settings/fieldDrafts";

/** A button to a section of the Settings view (T-INV-38, WA-29, WB-34): "Open Jira settings" in a widget state that
 * the settings fix. */
export interface SettingsLink {
  label: string;
  tab: SettingsTab;
  /** The id of the section's heading in the Settings view. */
  section: string;
}

export interface WidgetBodyProps<T> {
  projectId: string;
  data: T;
  /** Opens a project file in Documents (a preview tab). */
  openFile(path: string): void;
  /** Opens a view of Kodare's own in Documents (Settings, an issue, a pull request, a decision, a task, a
   * commit). */
  openView?(view: ViewId): void;
  /** Opens a project file's diff in Documents (F14-12): a preview tab, or a normal one with `keep` (a double click,
   * T-INV-35). */
  openDiff?(path: string, options?: DiffOptions): void;
}

/** How a diff opens: `keep` makes it a normal tab instead of the preview tab (REQ-DOC-18). */
export interface DiffOptions {
  keep?: boolean;
}

export interface WidgetDefinition<T = unknown> {
  id: WidgetId;
  title: string;
  /** The project's source (one per project, kept by the host; the widget shows it while expanded); null while the
   * project has no session (the frame shows it loading, F-M9-A-03). */
  source(projectId: string): Source<T> | null;
  /** The count in the header (e.g. changed files); null shows none. */
  count?(data: T, projectId: string): number | null;
  /** Something else the count reads (a store): the header counts again when it changes (the Agents widget's hook
   * status, T-INV-53). */
  countAlso?: { subscribe(listener: () => void): () => void; getState(): unknown };
  /** The header's Refresh also asks this (a second source the body shows: the Agents widget's `--all` list while
   * finished sessions are shown, F-M10-R-05). */
  refreshAlso?(projectId: string): void;
  /** A successful result with nothing to show: the empty text is shown instead of the body. */
  isEmpty?(data: T): boolean;
  emptyText: string;
  /** A failed fetch the settings can fix (a refused Jira token): the frame shows this button under the error, or
   * under the stale note when data is shown (T-INV-38, WA-29). */
  failureAction?(failure: unknown): SettingsLink | null;
  Body: ComponentType<WidgetBodyProps<T>>;
}

/** Widgets shown in a left-panel tab of their own, after Files and Workspace (source 14, F14-04). */
export const TAB_WIDGETS: readonly WidgetId[] = ["activity", "jira", "changelog"];

/** The Tasks and Decisions tabs' own entries in `workspace.widgets` (TASK-000051) and the widget each followed
 * before: the tab is shown or hidden on its own, beside its widget in Workspace. */
export const OWN_TABS = { tasksTab: "tasks", decisionsTab: "decisions" } as const satisfies Partial<
  Record<WidgetId, WidgetId>
>;
export type OwnTab = keyof typeof OWN_TABS;
export const isOwnTab = (id: WidgetId): id is OwnTab => Object.hasOwn(OWN_TABS, id);

/** What each widget shows, in one line: the Workspace's + Add widget menu (TASK-000109, DEC-000051). */
export const WIDGET_SUMMARY: Record<WidgetId, string> = {
  decisions: "Questions from Claude Code waiting for your answer",
  tasks: "Tasks in progress, blocked, in review and next",
  jira: "Your Jira issues",
  github: "Pull requests, issues and notifications",
  git: "Branch, changes and recent commits",
  agents: "Claude Code sessions and their agents",
  claude: "Claude Code's state, model and context",
  activity: "What happened in the project, newest first",
  changelog: "The project's changelog",
  tasksTab: "All the tasks, in the backlog's order",
  decisionsTab: "Waiting and answered decisions",
};

/** The left panel's optional tabs, in their order after Files and Workspace (TASK-000109): the `workspace.widgets`
 * entry that turns each on, and its name. */
export const OPTIONAL_TABS: readonly { id: WidgetId; label: string }[] = [
  { id: "tasksTab", label: "Tasks" },
  { id: "decisionsTab", label: "Decisions" },
  { id: "activity", label: "Activity" },
  { id: "jira", label: "Jira" },
  { id: "changelog", label: "Changelog" },
];

/** The widgets with settings of their own in Settings › Project › Widgets (TASK-000109): "Settings for this widget"
 * is offered for these only. A tab stands for its widget. */
export const WIDGETS_WITH_SETTINGS: readonly WidgetId[] = ["decisions", "github", "agents", "jira"];

/** Whether the settings show tab `tab`: its own entry, else (a list written before it had one) its widget's, else
 * shown — as the backend reads the list (`settings::TAB_FOLLOWS`). */
export function tabShown(configured: readonly WidgetSetting[], tab: OwnTab): boolean {
  const own = configured.find((w) => w.id === tab);
  if (own) return own.visible;
  return configured.find((w) => w.id === OWN_TABS[tab])?.visible ?? true;
}

/** The visible widgets in the configured order (unknown or not yet existing ids are skipped). */
export function shownWidgets(
  configured: readonly WidgetSetting[],
  registry: readonly WidgetDefinition[],
): WidgetDefinition[] {
  return configured.flatMap((w) => {
    const def = w.visible ? registry.find((d) => d.id === w.id) : undefined;
    return def ? [def] : [];
  });
}

/** A typed widget as an entry of the list (the list does not know each widget's data type). */
export const defineWidget = <T>(definition: WidgetDefinition<T>): WidgetDefinition =>
  definition as unknown as WidgetDefinition;
