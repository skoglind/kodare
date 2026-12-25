// The changed files are against the first parent. Read-only: no Git command here writes.
import { useCallback, useMemo, useRef } from "react";
import { Button } from "../../ui/common/Button";
import { useRead } from "../../ui/useRead";
import { toIpcError } from "../../ipc/errors";
import type { CommitDetail, CommitDiff, CommitFile, CommitInfo } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import type { DiffPlace } from "../../state/diffComment";
import type { NoticeLevel } from "../../state/notices";
import { stampText } from "../../text/stamp";
import { visible } from "../../text/visible";
import { GIT_MISSING_TEXT, NOT_REPOSITORY_TEXT } from "../../widgets/states";
import { ageText } from "../../ui/common/age";
import { commitUrl } from "./CommitList";
import { copyWithNotice, openWithNotice } from "../../ui/notify";
import { ChangedFiles } from "../../ui/documents/ChangedFiles";
import { DiffLines, MAX_DIFF_LINES, cutNote, TRUNCATED } from "../../ui/documents/DiffView";
import { useViewFocus } from "../../ui/documents/viewFocus";
import { ErrorLine, Loading } from "../../ui/common/loadStates";

export interface CommitViewServices {
  gitCommit(projectId: string, hash: string): Promise<CommitDetail>;
  gitCommitDiff(
    projectId: string,
    hash: string,
    path: string,
    from: string | null,
  ): Promise<CommitDiff>;
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** Git changed in the project: a commit that was not found is looked for again. */
  gitChanges?(projectId: string, listener: () => void): () => void;
  /** A comment for Claude Code on a line of the commit. */
  comment?(projectId: string, place: DiffPlace): void;
}

interface CommitViewProps {
  projectId: string;
  hash: string;
  services: CommitViewServices;
  /** `line` is of its version on disk; null: a preview. */
  openFile(path: string, line: number | null): void;
  openCommit(hash: string): void;
  openHistory?(path: string): void;
}

/** Up to this many files show each change at once. */
export const OPEN_ALL_FILES = 5;

export function CommitView({
  projectId,
  hash,
  services,
  openFile,
  openCommit,
  openHistory,
}: CommitViewProps) {
  const { gitChanges, gitCommit } = services;
  // A commit does not change; one not found (yet) may turn up after a fetch.
  const found = useRef(false);
  const subscribe = useCallback(
    (listener: () => void) =>
      gitChanges?.(projectId, () => {
        if (!found.current) listener();
      }),
    [projectId, gitChanges],
  );
  const read = useRead(() => gitCommit(projectId, hash), [projectId, hash, gitCommit], subscribe);
  found.current = read.data?.kind === "commit";
  useViewFocus(read.failed || read.data !== undefined ? hash : null);
  if (!read.failed && read.data === undefined) return <Loading className="documents__note" />;
  if (read.failed || read.data === undefined)
    return (
      <ErrorLine className="documents__note">
        Could not read the commit {hash}: {visible(toIpcError(read.error).message)}
      </ErrorLine>
    );
  const detail = read.data;
  switch (detail.kind) {
    case "notFound":
      return (
        <p className="documents__note" role="status">
          Commit {hash} is not in this repository. Try git fetch.
        </p>
      );
    case "notRepository":
      return <p className="documents__note">{NOT_REPOSITORY_TEXT}</p>;
    case "gitMissing":
      return <p className="documents__note">{GIT_MISSING_TEXT}</p>;
    case "commit":
      return (
        <Commit
          projectId={projectId}
          info={detail}
          services={services}
          openFile={openFile}
          openCommit={openCommit}
          openHistory={openHistory}
        />
      );
  }
}

function Commit({
  projectId,
  info,
  services,
  openFile,
  openCommit,
  openHistory,
}: Omit<CommitViewProps, "hash"> & { info: CommitInfo }) {
  const [subject = "", ...rest] = info.message.split("\n");
  const body = rest.join("\n").trim();
  const now = Date.now();
  const url = commitUrl(info.github, info.hash);
  const actions = { copy: services.copy, openUrl: services.openUrl, notify: services.notify };
  const name = (f: CommitFile) =>
    f.from !== null ? `${visible(f.from)} → ${visible(f.display)}` : visible(f.display);
  return (
    <div className="pr commit-doc" data-view-place="page">
      <div className="pr__head">
        <h2 className="pr__title">{visible(subject)}</h2>
        <dl className="commit-doc__facts facts">
          <dt>Commit</dt>
          <dd>
            <code className="commit-doc__hash">{info.hash}</code>{" "}
            {services.copy && (
              <Button onClick={() => copyWithNotice(actions, info.hash, `the hash ${info.hash}`)}>
                Copy hash
              </Button>
            )}{" "}
            {url !== null && services.openUrl && (
              <Button onClick={() => openWithNotice(actions, url)}>Open on GitHub</Button>
            )}
          </dd>
          <dt>Author</dt>
          <dd>
            {visible(info.author)}
            {info.email !== "" && <> &lt;{visible(info.email)}&gt;</>},{" "}
            <time dateTime={new Date(info.time * 1000).toISOString()}>
              {stampText(info.time * 1000)}
            </time>{" "}
            <span className="pr__meta">({ageText(now - info.time * 1000)})</span>
          </dd>
          {info.committer !== null && (
            <>
              <dt>Committer</dt>
              <dd>
                {visible(info.committer)},{" "}
                <time dateTime={new Date(info.commitTime * 1000).toISOString()}>
                  {stampText(info.commitTime * 1000)}
                </time>
              </dd>
            </>
          )}
          <dt>{info.parents.length > 1 ? "Parents" : "Parent"}</dt>
          <dd>
            {info.parents.length === 0
              ? "None (first commit)"
              : info.parents.map((p, i) => (
                  <span key={p}>
                    {i > 0 && " "}
                    <button
                      type="button"
                      className="github__link commit-doc__parent"
                      title={`Open the commit ${p}`}
                      onClick={() => openCommit(p)}
                    >
                      {p.slice(0, 8)}
                    </button>
                  </span>
                ))}
          </dd>
        </dl>
      </div>
      {body !== "" && (
        <section className="pr__section" aria-label="Message">
          <pre className="commit-doc__body">{visible(body)}</pre>
        </section>
      )}
      <ChangedFiles
        title={
          info.files.length === 1
            ? "1 changed file"
            : `${info.files.length}${info.more ? "+" : ""} changed files`
        }
        notes={
          info.parents.length > 1 && (
            <p className="documents__note">Compared with the first parent</p>
          )
        }
        openUpTo={OPEN_ALL_FILES}
        files={info.files.map((f, i) => {
          const openable = f.path !== null && f.code !== "D";
          const shown = visible(f.display);
          return {
            key: `${i}:${f.repoPath}`,
            code: f.code,
            name: name(f),
            meta: f.path === null && <span className="pr__meta">outside the project</span>,
            links: fileLinks(f.path, shown, openable, openFile, openHistory),
            change: () => (
              <FileChange
                projectId={projectId}
                hash={info.hash}
                file={f}
                services={services}
                openLine={openable ? (line) => openFile(f.path!, line) : undefined}
              />
            ),
          };
        })}
        end={info.more && <li className="pr__meta">Only the first 500 are listed</li>}
      />
    </div>
  );
}

/** What a changed file leads to; `path` is null outside the project. */
export function fileLinks(
  path: string | null,
  shown: string,
  openable: boolean,
  openFile: (path: string, line: number | null) => void,
  openHistory?: (path: string) => void,
) {
  if (path === null) return [];
  return [
    ...(openable
      ? [
          {
            text: "Open file",
            label: `Open file ${shown}`,
            title: `Open ${shown} as it is now`,
            open: () => openFile(path, null),
          },
        ]
      : []),
    ...(openHistory
      ? [
          {
            text: "History",
            label: `History of ${shown}`,
            title: `The commits that changed ${shown}`,
            open: () => openHistory(path),
          },
        ]
      : []),
  ];
}

function FileChange({
  projectId,
  hash,
  file,
  services,
  openLine,
}: {
  projectId: string;
  hash: string;
  file: CommitFile;
  services: CommitViewServices;
  openLine?(line: number): void;
}) {
  const agent = useAgent(projectId);
  const { gitCommitDiff } = services;
  const read = useRead(
    () => gitCommitDiff(projectId, hash, file.repoPath, file.repoFrom),
    [projectId, hash, file.repoPath, file.repoFrom, gitCommitDiff],
  );
  const diff = read.data ?? null;
  const error = read.failed ? toIpcError(read.error).message : null;
  const text = diff?.kind === "diff" ? diff.text : "";
  const lines = useMemo(() => (text === "" ? [] : text.replace(/\n$/, "").split("\n")), [text]);
  if (error !== null)
    return (
      <ErrorLine className="documents__note">Could not show the change: {visible(error)}</ErrorLine>
    );
  if (diff === null) return <Loading className="documents__note" />;
  if (diff.kind !== "diff")
    return (
      <p className="documents__note">
        {diff.kind === "notFound"
          ? "The commit is no longer in the repository"
          : diff.kind === "gitMissing"
            ? GIT_MISSING_TEXT
            : NOT_REPOSITORY_TEXT}
      </p>
    );
  const cut = lines.length > MAX_DIFF_LINES;
  const { comment } = services;
  const { path, from: was } = file;
  return (
    <>
      {(diff.truncated || cut) && (
        <p className="documents__note">
          {[diff.truncated && TRUNCATED, cut && cutNote(lines.length)].filter(Boolean).join(" · ")}
        </p>
      )}
      <DiffLines
        lines={lines}
        label={`Changes in ${visible(file.display)}`}
        empty="No text change"
        onOpenLine={openLine}
        copying={
          services.copy && file.path !== null
            ? { path: file.path, copy: services.copy, notify: services.notify }
            : undefined
        }
        comment={
          comment && agent.abilities.told && path !== null
            ? {
                agent: agent.name,
                add: (line) =>
                  comment(projectId, { ...line, path, was, of: { kind: "commit", hash } }),
              }
            : undefined
        }
      />
    </>
  );
}
