// A file's uncommitted change (source 14, F14-12): `git diff` of the working tree against HEAD (staged and unstaged
// together; an untracked file shown as added), read again when the file on disk changes. Lines are coloured by kind;
// the text is Git's, shown as text (never as HTML). Unsaved edits in Kodare are not in it: the note says so.
import { useEffect, useMemo, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { FileDiff } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";

export interface DiffViewProps {
  projectId: string;
  path: string;
  /** Changes when the file on disk changes (its baseline): the diff is read again. */
  version: string;
  dirty: boolean;
  gitDiff(projectId: string, path: string): Promise<FileDiff>;
}

/** Lines drawn at most (F-M13-S-08): 2 MB of empty added lines would be a million elements. */
export const MAX_DIFF_LINES = 20_000;

export function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "diff__line diff__line--file";
  if (line.startsWith("@@")) return "diff__line diff__line--hunk";
  if (line.startsWith("+")) return "diff__line diff__line--add";
  if (line.startsWith("-")) return "diff__line diff__line--del";
  if (/^(diff |index |new file|deleted file|similarity|rename |old mode|new mode)/.test(line))
    return "diff__line diff__line--meta";
  return "diff__line";
}

export function DiffView({ projectId, path, version, dirty, gitDiff }: DiffViewProps) {
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    gitDiff(projectId, path).then(
      (d) => live && setDiff(d),
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [projectId, path, version, gitDiff]);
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
  if (diff.kind === "notRepository")
    return <p className="documents__note">This file is not in a Git repository.</p>;
  if (diff.kind === "gitMissing")
    return <p className="documents__note">Git was not found: no change to show.</p>;
  const cut = lines.length > MAX_DIFF_LINES;
  return (
    <div className="diff">
      {(dirty || diff.untracked || diff.truncated || cut) && (
        <p className="documents__note">
          {diff.untracked && "Not in Git yet: the whole file is new. "}
          {dirty && "Unsaved changes are not included: this is the file on disk. "}
          {diff.truncated && "The change is larger than 2 MB and is cut. "}
          {cut &&
            `The change has ${lines.length.toLocaleString("en")} lines: the first ${MAX_DIFF_LINES.toLocaleString("en")} are shown.`}
        </p>
      )}
      {lines.length === 0 ? (
        <p className="documents__note">No uncommitted changes.</p>
      ) : (
        <pre className="diff__text" aria-label={`Changes in ${path}`}>
          {lines.slice(0, MAX_DIFF_LINES).map((line, i) => (
            <span key={i} className={lineClass(line)}>
              {visible(line)}
              {"\n"}
            </span>
          ))}
        </pre>
      )}
    </div>
  );
}
