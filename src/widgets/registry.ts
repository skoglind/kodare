// The Workspace panel's widgets (REQ-WS-01..04): what each one is, where its data comes from and how it is shown.
// The composition root builds the list from the widgets that exist (Git in T-M9-04, Agents in M10, Jira in M11,
// Activity and Changelog in M12, Decisions in M7) with their sources; the settings' order and visibility apply to
// the ones that exist.
import type { ComponentType } from "react";
import type { WidgetId, WidgetSetting } from "../ipc/types";
import type { Source } from "../state/sources";
import type { ViewId } from "../state/documents";

export interface WidgetBodyProps<T> {
  projectId: string;
  data: T;
  /** Opens a project file in Documents (a preview tab). */
  openFile(path: string): void;
  /** Opens a view of Kodare's own in Documents (an agent's output, T-M10-04). */
  openView?(view: ViewId): void;
  /** Opens a project file's diff in Documents (F14-12). */
  openDiff?(path: string): void;
}

export interface WidgetDefinition<T = unknown> {
  id: WidgetId;
  title: string;
  /** The project's source (one per project, kept by the host; the widget shows it while expanded). */
  source(projectId: string): Source<T>;
  /** The count in the header (e.g. changed files); null shows none. */
  count?(data: T, projectId: string): number | null;
  /** A successful result with nothing to show: the empty text is shown instead of the body. */
  isEmpty?(data: T): boolean;
  emptyText: string;
  Body: ComponentType<WidgetBodyProps<T>>;
}

/** Widgets shown in a left-panel tab of their own, after Files and Workspace (source 14, F14-04). */
export const TAB_WIDGETS: readonly WidgetId[] = ["activity", "jira", "changelog"];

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
