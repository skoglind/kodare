// The commit document (T-INV-36, WA-07; DEC-000014 `git_scope` = read-only views): a `commit:<hash>` tab showing the
// commit's subject and message, its author and date (and committer when someone else), its parents (each opening its
// own commit document), and its changed files against the first parent. Each file opens its change in that commit
// below it (`git_commit_diff`, drawn by DiffLines: line numbers, next / previous change; a line opens the file as it is
// now, when it is in the project and not deleted). Commits of five files or fewer show every change at once. Opened
// from the Changelog, the Git widget (last commit, unpushed commits, stashes), the Activity and a history document.
// Read-only: no Git command here writes.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { toIpcError } from "../../ipc/errors";
import type { CommitDetail, CommitDiff, CommitFile, CommitInfo } from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import { visible } from "../../widgets/git/visible";
import { ageText } from "../../widgets/WidgetFrame";
import { commitUrl, copyWithNotice, dateTime, openWithNotice } from "../git/CommitList";
import { DiffLines, MAX_DIFF_LINES, cutNote } from "./DiffView";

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
}

export interface CommitViewProps {
  projectId: string;
  hash: string;
  services: CommitViewServices;
  /** Opens a project file (at a line of its version on disk, or as a preview). */
  openFile(path: string, line: number | null): void;
  /** Opens another commit's document (a parent). */
  openCommit(hash: string): void;
  /** Opens the history of a project file. */
  openHistory?(path: string): void;
}

/** A commit of this many files or fewer shows each change at once. */
export const OPEN_ALL_FILES = 5;
/** "Show all changes" is offered up to this many files (each is one read). */
export const SHOW_ALL_LIMIT = 50;

export const FILE_CODES: Record<string, string> = {
  A: "added",
  M: "changed",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
};

type Read =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "read"; detail: CommitDetail };

export function CommitView({
  projectId,
  hash,
  services,
  openFile,
  openCommit,
  openHistory,
}: CommitViewProps) {
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [tick, setTick] = useState(0);
  const found = read.kind === "read" && read.detail.kind === "commit";
  const { gitChanges, gitCommit } = services;
  // A commit does not change; one not found (yet) may turn up after a fetch.
  useEffect(() => {
    if (found || !gitChanges) return;
    return gitChanges(projectId, () => setTick((t) => t + 1));
  }, [projectId, gitChanges, found]);
  useEffect(() => {
    let live = true;
    gitCommit(projectId, hash).then(
      (detail) => live && setRead({ kind: "read", detail }),
      (e: unknown) => live && setRead({ kind: "failed", message: toIpcError(e).message }),
    );
    return () => {
      live = false;
    };
  }, [projectId, hash, gitCommit, tick]);
  if (read.kind === "loading")
    return (
      <p className="documents__note" role="status">
        Reading the commit…
      </p>
    );
  if (read.kind === "failed")
    return (
      <p className="documents__note" role="alert">
        Could not read the commit {hash}: {visible(read.message)}
      </p>
    );
  const detail = read.detail;
  switch (detail.kind) {
    case "notFound":
      return (
        <p className="documents__note" role="status">
          The commit {hash} is not in this repository (it may have been rewritten or removed).
        </p>
      );
    case "notRepository":
      return <p className="documents__note">This folder is not in a Git repository.</p>;
    case "gitMissing":
      return <p className="documents__note">Git was not found: the commit cannot be shown.</p>;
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
  const ids = useId();
  const [subject = "", ...rest] = info.message.split("\n");
  const body = rest.join("\n").trim();
  const now = Date.now();
  const [open, setOpen] = useState<ReadonlySet<number>>(
    () => new Set(info.files.length <= OPEN_ALL_FILES ? info.files.map((_, i) => i) : []),
  );
  const [current, setCurrent] = useState(0);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const toggle = (i: number) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const url = commitUrl(info.github, info.hash);
  const actions = { copy: services.copy, openUrl: services.openUrl, notify: services.notify };
  // The file list is one tab stop: the arrows, Home and End move between files.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const last = info.files.length - 1;
    const to: Record<string, number> = {
      ArrowDown: Math.min(last, i + 1),
      ArrowUp: Math.max(0, i - 1),
      Home: 0,
      End: last,
    };
    const next = to[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setCurrent(next);
    rows.current[next]?.focus();
  };
  const at = Math.min(current, Math.max(0, info.files.length - 1));
  const name = (f: CommitFile) =>
    f.from !== null ? `${visible(f.from)} → ${visible(f.display)}` : visible(f.display);
  return (
    <div className="pr commit-doc">
      <div className="pr__head">
        <h2 className="pr__title">{visible(subject)}</h2>
        <dl className="commit-doc__facts">
          <dt>Commit</dt>
          <dd>
            <code className="commit-doc__hash">{info.hash}</code>{" "}
            {services.copy && (
              <button
                type="button"
                onClick={() => copyWithNotice(actions, info.hash, `the hash ${info.hash}`)}
              >
                Copy hash
              </button>
            )}{" "}
            {url !== null && services.openUrl && (
              <button type="button" onClick={() => openWithNotice(actions, url)}>
                Open on GitHub
              </button>
            )}
          </dd>
          <dt>Author</dt>
          <dd>
            {visible(info.author)}
            {info.email !== "" && <> &lt;{visible(info.email)}&gt;</>},{" "}
            <time dateTime={new Date(info.time * 1000).toISOString()}>
              {dateTime(info.time * 1000)}
            </time>{" "}
            <span className="pr__meta">({ageText(now - info.time * 1000)})</span>
          </dd>
          {info.committer !== null && (
            <>
              <dt>Committer</dt>
              <dd>
                {visible(info.committer)},{" "}
                <time dateTime={new Date(info.commitTime * 1000).toISOString()}>
                  {dateTime(info.commitTime * 1000)}
                </time>
              </dd>
            </>
          )}
          <dt>{info.parents.length > 1 ? "Parents" : "Parent"}</dt>
          <dd>
            {info.parents.length === 0
              ? "None: the first commit"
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
      <section className="pr__section" aria-labelledby={`${ids}-files`}>
        <div className="commit-doc__files-head">
          <h3 id={`${ids}-files`}>
            {info.files.length === 1
              ? "1 changed file"
              : `${info.files.length}${info.more ? "+" : ""} changed files`}
          </h3>
          {info.files.length > 1 && info.files.length <= SHOW_ALL_LIMIT && (
            <button
              type="button"
              onClick={() =>
                setOpen(
                  open.size === info.files.length
                    ? new Set()
                    : new Set(info.files.map((_, i) => i)),
                )
              }
            >
              {open.size === info.files.length ? "Hide all changes" : "Show all changes"}
            </button>
          )}
        </div>
        {info.parents.length > 1 && (
          <p className="documents__note">
            More than one parent (a merge or a stash): the files are against the first.
          </p>
        )}
        {info.files.some((f) => f.path !== null && f.code !== "D") && (
          <p className="documents__note">
            The line numbers are this commit&apos;s. A line (Enter or a double click) opens the file
            as it is now, where the line may have moved.
          </p>
        )}
        {info.files.length === 0 ? (
          <p className="documents__note">No files changed.</p>
        ) : (
          <ul className="commit-doc__files" aria-label="Changed files">
            {info.files.map((f, i) => {
              const what = FILE_CODES[f.code] ?? f.code;
              const isOpen = open.has(i);
              const changeId = `${ids}-change-${i}`;
              const openable = f.path !== null && f.code !== "D";
              return (
                <li key={`${i}:${f.repoPath}`} className="commit-doc__file">
                  <div className="commit-doc__file-row">
                    <button
                      type="button"
                      ref={(b) => {
                        rows.current[i] = b;
                      }}
                      className="commit-doc__toggle"
                      tabIndex={i === at ? 0 : -1}
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? changeId : undefined}
                      title={`${isOpen ? "Hide" : "Show"} the change in ${name(f)}`}
                      onFocus={() => setCurrent(i)}
                      onKeyDown={(e) => onKeyDown(e, i)}
                      onClick={() => toggle(i)}
                    >
                      <span className="commit-doc__code" title={what} aria-label={what}>
                        {f.code}
                      </span>
                      <span className="commit-doc__name">{name(f)}</span>
                    </button>
                    {openable && (
                      <button
                        type="button"
                        className="github__link"
                        title={`Open ${visible(f.display)} as it is now`}
                        onClick={() => openFile(f.path!, null)}
                      >
                        Open file
                      </button>
                    )}
                    {f.path !== null && openHistory && (
                      <button
                        type="button"
                        className="github__link"
                        title={`The commits that changed ${visible(f.display)}`}
                        onClick={() => openHistory(f.path!)}
                      >
                        History
                      </button>
                    )}
                    {f.path === null && (
                      <span
                        className="pr__meta"
                        title="Its change can be shown; it cannot be opened"
                      >
                        outside the project
                      </span>
                    )}
                  </div>
                  {isOpen && (
                    <div id={changeId} className="commit-doc__change">
                      <FileChange
                        projectId={projectId}
                        hash={info.hash}
                        file={f}
                        services={services}
                        openLine={openable ? (line) => openFile(f.path!, line) : undefined}
                      />
                    </div>
                  )}
                </li>
              );
            })}
            {info.more && (
              <li className="pr__meta">and more files (only the first 500 are listed)</li>
            )}
          </ul>
        )}
      </section>
    </div>
  );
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
  const [diff, setDiff] = useState<CommitDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { gitCommitDiff } = services;
  useEffect(() => {
    let live = true;
    gitCommitDiff(projectId, hash, file.repoPath, file.repoFrom).then(
      (d) => live && setDiff(d),
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [projectId, hash, file.repoPath, file.repoFrom, gitCommitDiff]);
  const text = diff?.kind === "diff" ? diff.text : "";
  const lines = useMemo(() => (text === "" ? [] : text.replace(/\n$/, "").split("\n")), [text]);
  if (error !== null)
    return (
      <p className="documents__note" role="alert">
        Could not show the change: {visible(error)}
      </p>
    );
  if (diff === null)
    return (
      <p className="documents__note" role="status">
        Reading the change…
      </p>
    );
  if (diff.kind !== "diff")
    return (
      <p className="documents__note">
        {diff.kind === "notFound"
          ? "The commit is no longer in the repository."
          : diff.kind === "gitMissing"
            ? "Git was not found."
            : "This folder is no longer in a Git repository."}
      </p>
    );
  const cut = lines.length > MAX_DIFF_LINES;
  return (
    <>
      {(diff.truncated || cut) && (
        <p className="documents__note">
          {diff.truncated && "The change is larger than 2 MB and is cut. "}
          {cut && cutNote(lines.length)}
        </p>
      )}
      <DiffLines
        lines={lines}
        label={`Changes in ${visible(file.display)}`}
        empty="No change in the text to show (a mode change or an empty file)."
        onOpenLine={openLine}
      />
    </>
  );
}
