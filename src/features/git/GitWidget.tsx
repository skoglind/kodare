import { useState } from "react";
import { Button } from "../../ui/common/Button";
import type { Commit, GitStatus, RepoStatus } from "../../ipc/types";
import type { Source } from "../../state/sources";
import {
  defineWidget,
  WIDGET_INFO,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../../widgets/registry";
import { visible } from "../../text/visible";
import { GIT_MISSING_TEXT, NOT_REPOSITORY_TEXT } from "../../widgets/states";
import { StateNote } from "../../widgets/StateNote";
import { commitView, GIT_CHANGES_VIEW } from "../../state/documents";
import { CommitList, commitMenu, type CommitActions } from "./CommitList";
import { ChangeList, type ChangeActions } from "./ChangeList";
import { upstreamState } from "../../state/upstream";

const OPERATIONS: Record<NonNullable<RepoStatus["operation"]>, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  am: "git am in progress",
  "cherry-pick": "Cherry-pick in progress",
  revert: "Revert in progress",
  bisect: "Bisect in progress",
};

export type GitServices = Pick<CommitActions, "copy" | "notify"> & ChangeActions;

/** A list shown on request (the unpushed commits, the stashes). */
function Disclosure({
  id,
  label,
  listLabel,
  commits,
  more,
  name,
  openView,
  services,
}: {
  id: string;
  label: string;
  listLabel: string;
  commits: Commit[];
  more: string | null;
  name?(c: Commit, i: number): string | null;
  openView?: WidgetBodyProps<GitStatus>["openView"];
  services?: GitServices;
}) {
  const [shown, setShown] = useState(false);
  const open = openView
    ? (hash: string, keep = true) => openView(commitView(hash), { keep })
    : undefined;
  return (
    <div>
      <Button
        kind="quiet"
        className="button--compact git__disclosure"
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        onClick={() => setShown((s) => !s)}
      >
        {label}
      </Button>
      {shown && (
        <div id={id}>
          <CommitList
            commits={commits}
            label={listLabel}
            hashes
            name={name}
            onOpen={open ? (c, keep) => open(c.hash, keep) : undefined}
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
  if (data.kind === "notRepository") return <StateNote text={NOT_REPOSITORY_TEXT} />;
  if (data.kind === "gitMissing") return <StateNote text={GIT_MISSING_TEXT} />;
  const r = data;
  const ahead = r.ahead ?? 0;
  const stashes = r.stashes.length;
  const upstream = upstreamState(r);
  const openCommit = openView
    ? (hash: string, keep = true) => openView(commitView(hash), { keep })
    : undefined;
  const clean = r.paths.length === 0 && r.more === 0;
  const at = r.branch !== null ? visible(r.branch) : `detached at ${r.head ?? "?"}`;
  return (
    <div className="git">
      <p className="git__branch">
        <span className="git__branch-name">{at}</span>
        {upstream && (
          <span className={`git__upstream git__upstream--${upstream.tone}`} title={upstream.title}>
            {upstream.short !== null && <span aria-hidden="true">{upstream.short}</span>}
            <span className={upstream.short !== null ? "visually-hidden" : undefined}>
              {upstream.text}
            </span>
          </span>
        )}
      </p>
      {r.lastCommit !== null && (
        // Right under the branch line, whatever the length of the list below.
        <div className="git__last">
          <CommitList
            commits={[r.lastCommit]}
            label="Last commit"
            onOpen={openCommit ? (c, keep) => openCommit(c.hash, keep) : undefined}
            menu={(c) => commitMenu(c, { open: openCommit, ...services })}
          />
        </div>
      )}
      {r.upstream !== null && ahead > 0 && r.unpushed.length > 0 && (
        <Disclosure
          id={`git-${projectId}-unpushed`}
          label="Not pushed"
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
      {r.untrackedSkipped && <StateNote text="New files not counted" />}
      {clean ? (
        <StateNote text="No changes" />
      ) : (
        <>
          {openView && (
            <Button
              kind="quiet"
              className="button--compact git__disclosure"
              onClick={() => openView(GIT_CHANGES_VIEW)}
            >
              Show all changes
            </Button>
          )}
          <ChangeList
            projectId={projectId}
            repo={r}
            openDiff={(path, keep) =>
              openDiff ? openDiff(path, keep ? { keep } : undefined) : openFile(path)
            }
            openView={openView}
            actions={services}
          />
        </>
      )}
    </div>
  );
}

export const gitWidget = (
  source: (projectId: string) => Source<GitStatus> | null,
  services?: GitServices,
): WidgetDefinition =>
  defineWidget<GitStatus>({
    id: "git",
    title: WIDGET_INFO.git.title,
    source,
    count: (d) => (d.kind === "repository" ? d.paths.length + d.more : null),
    counted: "uncommitted",
    emptyText: "",
    Body: (props) => <GitBody {...props} services={services} />,
  });
