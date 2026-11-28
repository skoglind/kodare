// The Git widget (REQ-GIT-01, -02, -05; AC-M9-13): the branch (or the detached commit), ahead / behind its upstream,
// an operation in progress, clean or the counts, the uncommitted paths (a click opens one; a deleted one, a folder
// or a file outside the project cannot be opened), and the last commit. Data from the project's Git source.
import type { GitStatus, RepoStatus } from "../../ipc/types";
import { createSource, type Source } from "../../state/sources";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { ageText } from "../WidgetFrame";
import { visible } from "./visible";

const OPERATIONS: Record<NonNullable<RepoStatus["operation"]>, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  am: "Applying patches (git am) in progress",
  "cherry-pick": "Cherry-pick in progress",
  revert: "Revert in progress",
  bisect: "Bisect in progress",
};

const STATE_LABELS: Record<RepoStatus["paths"][number]["state"], string> = {
  staged: "staged",
  unstaged: "changed",
  both: "staged, changed again",
  untracked: "untracked",
  conflicted: "conflicted",
};

/** The counts as words; "Clean" when there is nothing. */
export function summary(r: RepoStatus): string {
  const parts = [
    [r.staged, "staged"],
    [r.unstaged, "changed"],
    [r.untracked, "untracked"],
    [r.conflicted, "conflicted"],
  ] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  return shown.length === 0 ? "Clean" : shown.join(" · ");
}

/** A path that can be opened: inside the project, not deleted, not a folder. */
const openable = (p: RepoStatus["paths"][number]): p is typeof p & { path: string } =>
  p.path !== null && !p.code.includes("D") && !p.display.endsWith("/");

function GitBody({ data, openFile, openDiff }: WidgetBodyProps<GitStatus>) {
  if (data.kind === "notRepository")
    return <p className="widget__note">This folder is not in a Git repository.</p>;
  if (data.kind === "gitMissing")
    return <p className="widget__note">Git was not found. Install git to see the status here.</p>;
  const r = data;
  return (
    <div className="git">
      <p className="git__branch">
        {r.branch !== null ? (
          <span title="Branch">{visible(r.branch)}</span>
        ) : (
          <span title="Detached HEAD">detached at {r.head ?? "?"}</span>
        )}
        {r.upstream !== null && (
          <span className="git__upstream" title={`Upstream: ${visible(r.upstream)}`}>
            {" "}
            ↑{r.ahead ?? 0} ↓{r.behind ?? 0}
          </span>
        )}
      </p>
      {r.operation !== null && (
        <p className="git__operation" role="status">
          {OPERATIONS[r.operation]}
        </p>
      )}
      <p className="git__summary">{summary(r)}</p>
      {r.paths.length > 0 && (
        <ul className="git__paths" aria-label="Uncommitted changes">
          {r.paths.map((p) => (
            <li
              key={`${p.code}:${visible(p.display)}`}
              className={`git__path git__path--${p.state}`}
            >
              <span className="git__code" title={STATE_LABELS[p.state]}>
                {p.code}
              </span>
              {openable(p) ? (
                <button
                  type="button"
                  className="git__open"
                  title={`Show the change in ${visible(p.display)}`}
                  onClick={() => (openDiff ?? openFile)(p.path!)}
                >
                  {visible(p.display)}
                </button>
              ) : (
                <span
                  className="git__name"
                  title={
                    p.path === null
                      ? `${visible(p.display)} is outside this project`
                      : p.code.includes("D")
                        ? `${visible(p.display)} was deleted`
                        : p.display
                  }
                >
                  {visible(p.display)}
                </span>
              )}
            </li>
          ))}
          {r.more > 0 && <li className="git__more">and {r.more} more</li>}
        </ul>
      )}
      {r.lastCommit !== null && (
        <p className="git__commit" title={`Last commit by ${visible(r.lastCommit.author)}`}>
          <span className="git__hash">{r.lastCommit.hash}</span> {visible(r.lastCommit.subject)} —{" "}
          {visible(r.lastCommit.author)}, {ageText(Date.now() - r.lastCommit.time * 1000)}
        </p>
      )}
    </div>
  );
}

/** Used for a project that is not open (never shown: the panel shows open projects only). */
const NO_SOURCE: Source<GitStatus> = createSource<GitStatus>({
  fetch: () => new Promise<GitStatus>(() => undefined),
  interval: null,
});

/** The Git widget over the projects' Git sources. */
export const gitWidget = (
  source: (projectId: string) => Source<GitStatus> | null,
): WidgetDefinition =>
  defineWidget<GitStatus>({
    id: "git",
    title: "Git",
    source: (projectId) => source(projectId) ?? NO_SOURCE,
    count: (d) => (d.kind === "repository" ? d.paths.length + d.more || null : null),
    emptyText: "",
    Body: GitBody,
  });
