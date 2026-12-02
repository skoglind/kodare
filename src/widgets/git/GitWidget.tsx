// The Git widget (REQ-GIT-01, -02, -05; AC-M9-13): the branch (or the detached commit) and its state against the
// upstream in words, the last commit, an operation in progress, and the uncommitted paths. Data from the project's
// Git source.
// T-INV-36 (WA-07, DEC-000014 `git_scope` = read-only views): the commits not pushed (under the branch line, while
// HEAD is ahead of its upstream) and the stash entries, each a list shown on request whose rows open the commit
// document; the last commit opens it too.
// T-INV-35 (WA-09..WA-13, D-196): the branch line says "in sync with origin/main", "2 to push · 1 to pull" or "not
// pushed (no upstream)" (the arrows are decoration); the last commit comes right under it; the paths are grouped
// staged / changes / untracked with a letter each, the file name first, the first rows only, a context menu and a
// double click that keeps the tab (`ChangeList.tsx`).
import { useState } from "react";
import type { Commit, GitStatus, RepoStatus } from "../../ipc/types";
import type { Source } from "../../state/sources";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { visible } from "./visible";
import { gitMissingText, NOT_REPOSITORY_TEXT } from "../states";
import { commitView } from "../../state/documents";
import { CommitList, commitMenu, type CommitActions } from "../../ui/git/CommitList";
import { ChangeList, type ChangeActions } from "./ChangeList";
import { upstreamState } from "./changes";

const OPERATIONS: Record<NonNullable<RepoStatus["operation"]>, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  am: "Applying patches (git am) in progress",
  "cherry-pick": "Cherry-pick in progress",
  revert: "Revert in progress",
  bisect: "Bisect in progress",
};

/** What the Git widget needs beside the body's own props: copying (a hash, a subject, a path) and saying so, and the
 * change rows' menu (open the file, show it in the Explorer, the project's folder for "Copy path"). */
export type GitServices = Pick<CommitActions, "copy" | "notify"> & ChangeActions;

/** A list the widget shows on request (the unpushed commits, the stashes): a disclosure button and the rows. */
function Disclosure({
  id,
  label,
  title,
  listLabel,
  commits,
  more,
  name,
  openView,
  services,
}: {
  id: string;
  label: string;
  title: string;
  listLabel: string;
  commits: Commit[];
  more: string | null;
  name?(c: Commit, i: number): string | null;
  openView?: WidgetBodyProps<GitStatus>["openView"];
  services?: GitServices;
}) {
  const [shown, setShown] = useState(false);
  const open = openView ? (hash: string) => openView(commitView(hash)) : undefined;
  return (
    <div className="git__list">
      <button
        type="button"
        className="git__disclosure"
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        title={title}
        onClick={() => setShown((s) => !s)}
      >
        {label}
      </button>
      {shown && (
        <div id={id}>
          <CommitList
            commits={commits}
            label={listLabel}
            hashes
            name={name}
            onOpen={open ? (c) => open(c.hash) : undefined}
            menu={(c) => commitMenu(c, { open, ...services })}
          />
          {more !== null && <p className="git__more">{more}</p>}
        </div>
      )}
    </div>
  );
}

function GitBody({
  projectId,
  data,
  openFile,
  openDiff,
  openView,
  services,
}: WidgetBodyProps<GitStatus> & { services?: GitServices }) {
  if (data.kind === "notRepository") return <p className="widget__note">{NOT_REPOSITORY_TEXT}</p>;
  if (data.kind === "gitMissing")
    return <p className="widget__note">{gitMissingText("the status")}</p>;
  const r = data;
  const ahead = r.ahead ?? 0;
  const stashes = r.stashes.length;
  const upstream = upstreamState(r);
  const openCommit = openView ? (hash: string) => openView(commitView(hash)) : undefined;
  const clean = r.paths.length === 0 && r.more === 0;
  return (
    <div className="git">
      <p className="git__branch">
        {r.branch !== null ? (
          <span className="git__branch-name" title="Branch">
            {visible(r.branch)}
          </span>
        ) : (
          <span className="git__branch-name" title="Detached HEAD">
            detached at {r.head ?? "?"}
          </span>
        )}
        {upstream && (
          <span className={`git__upstream git__upstream--${upstream.tone}`} title={upstream.title}>
            {upstream.parts.map((part, i) => (
              <span key={part.text}>
                {i > 0 && " · "}
                {part.arrow !== "" && <span aria-hidden="true">{part.arrow}</span>}
                {part.text}
              </span>
            ))}
          </span>
        )}
      </p>
      {r.lastCommit !== null && (
        // Right under the branch line, whatever the length of the list below (WA-11).
        <div className="git__last">
          <CommitList
            commits={[r.lastCommit]}
            label="Last commit"
            hashes
            onOpen={openCommit ? (c) => openCommit(c.hash) : undefined}
            menu={(c) => commitMenu(c, { open: openCommit, ...services })}
          />
        </div>
      )}
      {r.upstream !== null && ahead > 0 && r.unpushed.length > 0 && (
        <Disclosure
          id={`git-${projectId}-unpushed`}
          label={ahead === 1 ? "1 commit not pushed" : `${ahead} commits not pushed`}
          title={`The commits ${visible(r.upstream)} does not have yet`}
          listLabel="Commits not pushed"
          commits={r.unpushed}
          more={ahead > r.unpushed.length ? `and ${ahead - r.unpushed.length} more` : null}
          openView={openView}
          services={services}
        />
      )}
      {stashes > 0 && (
        <Disclosure
          id={`git-${projectId}-stashes`}
          label={
            r.moreStashes ? `${stashes}+ stashes` : stashes === 1 ? "1 stash" : `${stashes} stashes`
          }
          title="The stash entries (git stash list), newest first"
          listLabel="Stashes"
          commits={r.stashes}
          more={r.moreStashes ? "and more" : null}
          name={(_, i) => `stash@{${i}}`}
          openView={openView}
          services={services}
        />
      )}
      {r.operation !== null && (
        <p className="git__operation" role="status">
          {OPERATIONS[r.operation]}
        </p>
      )}
      {(r.slow || r.untrackedSkipped) && (
        // A large repository (T-INV-71, STAB-12, WA-06): why the list may lag and what it leaves out.
        <p className="git__slow" role="note">
          {r.untrackedSkipped
            ? "Untracked files are not counted: listing them took over 30 s in this repository. "
            : ""}
          Git is slow here, so the status refreshes less often.
        </p>
      )}
      {clean ? (
        <p className="git__summary">Clean</p>
      ) : (
        <ChangeList
          projectId={projectId}
          repo={r}
          openDiff={(path, keep) =>
            openDiff ? openDiff(path, keep ? { keep } : undefined) : openFile(path)
          }
          openView={openView}
          actions={services}
        />
      )}
    </div>
  );
}

/** The Git widget over the projects' Git sources. */
export const gitWidget = (
  source: (projectId: string) => Source<GitStatus> | null,
  services?: GitServices,
): WidgetDefinition =>
  defineWidget<GitStatus>({
    id: "git",
    title: "Git",
    source,
    count: (d) => (d.kind === "repository" ? d.paths.length + d.more || null : null),
    emptyText: "",
    Body: (props) => <GitBody {...props} services={services} />,
  });
