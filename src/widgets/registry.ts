import type { ComponentType } from "react";
import type { AgentInfo, WidgetId, WidgetSetting } from "../ipc/types";
import type { Source } from "../state/sources";
import type { ViewId } from "../state/documents";
import type { MenuItem } from "../ui/ContextMenu";
import type { SettingsTab } from "../ui/settings/fieldDrafts";

export interface SettingsLink {
  label: string;
  tab: SettingsTab;
  section: string;
}

export interface WidgetBodyProps<T> {
  projectId: string;
  data: T;
  /** As a preview unless `keep`. */
  openFile(path: string, options?: { keep?: boolean }): void;
  /** `keep` false: as a preview, which the next one replaces. */
  openView?(view: ViewId, options?: { keep?: boolean }): void;
  openDiff?(path: string, options?: DiffOptions): void;
}

export interface DiffOptions {
  keep?: boolean;
}

export interface WidgetDefinition<T = unknown> {
  id: WidgetId;
  title: string;
  /** Null while the project has no session. */
  source(projectId: string): Source<T> | null;
  /** Null and 0 show none. */
  count?(data: T, projectId: string): number | null;
  /** What it counts, after the number, for a screen reader: "new". */
  counted?: string;
  isEmpty?(data: T): boolean;
  /** Nothing for it in this project: it is away until there is, unless the user adds it. */
  absent?(data: T): boolean;
  /** For one about the agent: how it is with this one; null: it can show nothing of it. */
  of?(agent: AgentInfo): WidgetDefinition<T> | null;
  emptyText: string;
  failureAction?(failure: unknown): SettingsLink | null;
  /** First in its menu. */
  menu?(on: Omit<WidgetBodyProps<T>, "data">): MenuItem[];
  Body: ComponentType<WidgetBodyProps<T>>;
}

export const WIDGET_INFO: Record<
  WidgetId,
  { title: string; summary: string | ((agent: string) => string) }
> = {
  jira: {
    title: "Jira",
    summary: "Your Jira issues",
  },
  github: {
    title: "GitHub",
    summary: "Pull requests, issues and notifications",
  },
  git: {
    title: "Git",
    summary: "Branch, changes and recent commits",
  },
  claude: {
    title: "Claude",
    summary: (agent) => `What ${agent} is doing`,
  },
  usage: {
    title: "Usage",
    summary: "Your 5-hour and 7-day quotas, and their limits",
  },
  pictures: {
    title: "Pictures",
    summary: (agent) => `Screenshots and pictures ${agent} saves`,
  },
  tasksTab: {
    title: "Tasks tab",
    summary: "All the tasks, in the backlog's order",
  },
  decisionsTab: {
    title: "Decisions tab",
    summary: "Waiting and answered decisions",
  },
};

export const WIDGETS_WITH_SETTINGS: readonly WidgetId[] = ["jira"];

export const widgetsOf = (
  registry: readonly WidgetDefinition[],
  agent: AgentInfo,
): readonly WidgetDefinition[] => registry.flatMap((w) => (w.of ? (w.of(agent) ?? []) : w));

export function shownWidgets(
  configured: readonly WidgetSetting[],
  registry: readonly WidgetDefinition[],
): WidgetDefinition[] {
  return configured.flatMap((w) => {
    const def = w.visible ? registry.find((d) => d.id === w.id) : undefined;
    return def ? [def] : [];
  });
}

/** The list does not know each widget's data type. */
export const defineWidget = <T>(definition: WidgetDefinition<T>): WidgetDefinition =>
  definition as unknown as WidgetDefinition;
