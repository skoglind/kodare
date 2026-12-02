// The Git history of a project file or folder (T-INV-36, WA-07; DEC-000014 `git_scope` = read-only views): a
// `githistory:<path>` tab ("" for the project folder) listing the commits that changed it (`git log -- <path>`; a
// file's past its renames), newest first, at most 500. Each commit opens its commit document (Enter, a click); the
// context menu copies its hash or subject. Read again when Git changes (a new commit). Opened from the Explorer's
// context menu and from a commit document's files.
import { useEffect, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { GitLog } from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import { shownPath } from "../../state/wirePath";
import { visible } from "../../widgets/git/visible";
import { CommitList, commitMenu } from "../git/CommitList";

export interface HistoryViewServices {
  gitHistory(projectId: string, path: string): Promise<GitLog>;
  /** Git changed in the project (a commit, a checkout): the history is read again. */
  gitChanges?(projectId: string, listener: () => void): () => void;
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

export interface HistoryViewProps {
  projectId: string;
  /** A project wire path; "" for the project folder. */
  path: string;
  services: HistoryViewServices;
  openCommit(hash: string): void;
}

export function HistoryView({ projectId, path, services, openCommit }: HistoryViewProps) {
  const [log, setLog] = useState<GitLog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const { gitChanges, gitHistory } = services;
  useEffect(() => {
    if (!gitChanges) return;
    return gitChanges(projectId, () => setTick((t) => t + 1));
  }, [projectId, gitChanges]);
  useEffect(() => {
    let live = true;
    gitHistory(projectId, path).then(
      (l) => {
        if (!live) return;
        setError(null);
        setLog(l);
      },
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [projectId, path, gitHistory, tick]);
  const what = path === "" ? "the project folder" : shownPath(path);
  if (error !== null && log === null)
    return (
      <p className="documents__note" role="alert">
        Could not read the history of {visible(what)}: {visible(error)}
      </p>
    );
  if (log === null)
    return (
      <p className="documents__note" role="status">
        Reading the history…
      </p>
    );
  if (log.kind === "notRepository")
    return <p className="documents__note">This folder is not in a Git repository.</p>;
  if (log.kind === "gitMissing")
    return <p className="documents__note">Git was not found: no history to show.</p>;
  const n = log.commits.length;
  return (
    <div className="pr commit-doc">
      <div className="pr__head">
        <h2 className="pr__title">History of {visible(what)}</h2>
        <p className="pr__meta">
          {n === 0
            ? "No commits have changed it."
            : log.more
              ? `The ${n} most recent commits that changed it, newest first.`
              : `${n === 1 ? "1 commit" : `${n} commits`} changed it, newest first.`}{" "}
          From Git{path !== "" ? "; a file's history goes on past its renames" : ""}.
        </p>
        {error !== null && (
          <p className="documents__note" role="alert">
            Could not read it again: {visible(error)}
          </p>
        )}
      </div>
      {n > 0 && (
        <section className="pr__section" aria-label="Commits">
          <CommitList
            commits={log.commits}
            label={`Commits that changed ${visible(what)}`}
            hashes
            onOpen={(c) => openCommit(c.hash)}
            menu={(c) =>
              commitMenu(c, {
                open: openCommit,
                copy: services.copy,
                notify: services.notify,
              })
            }
          />
        </section>
      )}
    </div>
  );
}
