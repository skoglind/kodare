// The commits that changed a path (`git log -- <path>`; a file's past its renames), newest first,
// at most 500.
import { useCallback } from "react";
import { toIpcError } from "../../ipc/errors";
import type { GitLog } from "../../ipc/types";
import { useRead } from "../../ui/useRead";
import type { NoticeLevel } from "../../state/notices";
import { shownPath } from "../../state/wirePath";
import { visible } from "../../text/visible";
import { GIT_MISSING_TEXT, NOT_REPOSITORY_TEXT } from "../../widgets/states";
import { CommitList, commitMenu } from "./CommitList";
import { useViewFocus } from "../../ui/documents/viewFocus";
import { ErrorLine, Loading } from "../../ui/common/loadStates";

export interface HistoryViewServices {
  gitHistory(projectId: string, path: string): Promise<GitLog>;
  /** Git changed in the project: the history is read again. */
  gitChanges?(projectId: string, listener: () => void): () => void;
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

interface HistoryViewProps {
  projectId: string;
  /** A project wire path; "" for the project folder. */
  path: string;
  services: HistoryViewServices;
  openCommit(hash: string, keep?: boolean): void;
}

export function HistoryView({ projectId, path, services, openCommit }: HistoryViewProps) {
  const { gitChanges, gitHistory } = services;
  const subscribe = useCallback(
    (listener: () => void) => gitChanges?.(projectId, listener),
    [projectId, gitChanges],
  );
  const read = useRead(() => gitHistory(projectId, path), [projectId, path, gitHistory], subscribe);
  const log = read.data ?? null;
  const error = read.failed ? toIpcError(read.error).message : null;
  const what = path === "" ? "the project folder" : shownPath(path);
  useViewFocus(error !== null || log !== null ? path : null);
  if (error !== null && log === null)
    return (
      <ErrorLine className="documents__note">
        Could not read the history of {visible(what)}: {visible(error)}
      </ErrorLine>
    );
  if (log === null) return <Loading className="documents__note" />;
  if (log.kind === "notRepository") return <p className="documents__note">{NOT_REPOSITORY_TEXT}</p>;
  if (log.kind === "gitMissing") return <p className="documents__note">{GIT_MISSING_TEXT}</p>;
  const n = log.commits.length;
  return (
    <div className="pr commit-doc" data-view-place="page">
      <div className="pr__head">
        <h2 className="pr__title">History of {visible(what)}</h2>
        <p className="pr__meta">
          {n === 0
            ? "No commits"
            : log.more
              ? `The latest ${n} commits`
              : n === 1
                ? "1 commit"
                : `${n} commits`}
        </p>
        {error !== null && (
          <ErrorLine className="documents__note">
            Could not read it again: {visible(error)}
          </ErrorLine>
        )}
      </div>
      {n > 0 && (
        <section className="pr__section" aria-label="Commits">
          <CommitList
            commits={log.commits}
            label={`Commits that changed ${visible(what)}`}
            hashes
            onOpen={(c, keep) => openCommit(c.hash, keep)}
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
