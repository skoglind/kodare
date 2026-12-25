import { createStore } from "zustand/vanilla";
import { githubPrOf, jiraKeyOf, type ViewId } from "./documents";
import { without } from "./perProject";

export const remoteTitles = createStore<{
  byProject: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>(() => ({ byProject: {} }));

/** `title` as shown, through `visible()`. */
export function setRemoteTitle(projectId: string, view: ViewId, title: string): void {
  const { byProject } = remoteTitles.getState();
  const own = byProject[projectId] ?? {};
  if (own[view] === title) return;
  remoteTitles.setState({ byProject: { ...byProject, [projectId]: { ...own, [view]: title } } });
}

export function forgetRemoteTitles(projectId: string): void {
  remoteTitles.setState({ byProject: without(remoteTitles.getState().byProject, projectId) });
}

/** Null: not a remote view, or not read yet. */
export function remoteTab(
  view: ViewId,
  titles: Readonly<Record<string, string>> | undefined,
): { title: string; tooltip: string } | null {
  const title = titles?.[view];
  if (title === undefined || title === "") return null;
  const pr = githubPrOf(view);
  if (pr)
    return { title: `#${pr.number} · ${title}`, tooltip: `${pr.repo}#${pr.number} · ${title}` };
  const key = jiraKeyOf(view);
  if (key !== null) return { title: `${key} · ${title}`, tooltip: `${key} · ${title}` };
  return null;
}
