// The titles of remote documents once read (T-INV-38, WA-23): a pull request's tab says "#12 · Title" and a Jira
// issue's "ABC-123 · Summary" instead of the bare "repo#12" / "ABC-123", as decision and task tabs add theirs. The
// document sets its title after each successful read; the Documents panel shows it (the tab clips a long one). Kept
// per project for this run; a closed project's are forgotten with its view state.
import { createStore } from "zustand/vanilla";
import { githubPrOf, jiraKeyOf, type ViewId } from "./documents";

export const remoteTitles = createStore<{
  byProject: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>(() => ({ byProject: {} }));

/** Remembers the title of `view` in project `projectId` (the text as shown, through `visible()`). */
export function setRemoteTitle(projectId: string, view: ViewId, title: string): void {
  const { byProject } = remoteTitles.getState();
  const own = byProject[projectId] ?? {};
  if (own[view] === title) return;
  remoteTitles.setState({ byProject: { ...byProject, [projectId]: { ...own, [view]: title } } });
}

/** Forgets a closed project's titles. */
export function forgetRemoteTitles(projectId: string): void {
  const { [projectId]: _gone, ...rest } = remoteTitles.getState().byProject;
  remoteTitles.setState({ byProject: rest });
}

/** A remote document's tab title and tooltip with its title known, else null (not a remote view, or not read yet). */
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
