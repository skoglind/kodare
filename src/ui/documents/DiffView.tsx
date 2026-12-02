// A file's uncommitted change (source 14, F14-12): `git diff` of the working tree against HEAD (staged and unstaged
// together; an untracked file shown as added, a staged move as a rename), read again when the file on disk changes
// and when Git changes (a commit, a checkout: T-INV-33, WA-03). Lines are coloured by kind, read hunk by hunk; the
// text is Git's, shown as text (never as HTML). Unsaved edits in Kodare are not in it: the note says so. It also
// serves a file that is gone (a `gitdiff:` view, WA-04): no document of the file is needed.
//
// T-INV-34 (WA-05, DOC-23): old and new line numbers in a gutter; a click on the gutter, a double click on a line, or
// Enter on the current line opens the file at that line; the arrows move the current line, N / P (and the bar's
// buttons) go to the next / previous change; where the file has staged and unstaged changes, "All / Unstaged / Staged"
// chooses which part is shown.
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { toIpcError } from "../../ipc/errors";
import type { DiffScope, FileDiff } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";

export interface DiffViewProps {
  projectId: string;
  path: string;
  /** Changes when the file on disk changes (its baseline): the diff is read again. */
  version: string;
  dirty: boolean;
  gitDiff(projectId: string, path: string, scope?: DiffScope): Promise<FileDiff>;
  /** Git changed in the project (index, HEAD, refs): the diff is read again (T-INV-33, WA-03). */
  gitChanges?(projectId: string, listener: () => void): () => void;
  /** Opens the file at a line (1-based) of its version on disk (T-INV-34); absent: lines open nothing. */
  onOpenLine?(line: number): void;
}

/** Lines drawn at most (F-M13-S-08): 2 MB of empty added lines would be a million elements. */
export const MAX_DIFF_LINES = 20_000;

const LINE = "diff__line";
const ADD = "diff__line diff__line--add";
const DEL = "diff__line diff__line--del";
const HUNK = "diff__line diff__line--hunk";
const FILE = "diff__line diff__line--file";
const META = "diff__line diff__line--meta";
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const META_LINE =
  /^(diff |index |new file|deleted file|similarity|dissimilarity|rename |copy |old mode|new mode|Binary files )/;

/** One line of a unified diff: its class, its line numbers on the old and new side, and the new-side line it opens. */
export interface DiffRow {
  cls: string;
  /** The line's number in the old version (removed and context lines), else null. */
  old: number | null;
  /** The line's number in the new version (added and context lines), else null. */
  new: number | null;
  /**
   * The line of the new version (the file) it leads to: its own for an added or context line, the place it was
   * removed from for a removed one, the hunk's first line for a hunk header; null for file headers and meta lines.
   */
  target: number | null;
}

/**
 * Each line of a unified diff, read as Git writes it (T-INV-33, WA-03): a hunk header `@@ -a,b +c,d @@` says where
 * the hunk starts on each side and how many old and new lines follow, and those are content whatever they start
 * with — a removed `-- comment` is a removal and an added `++i;` an addition, not file headers. Outside a hunk: the
 * file headers (`--- a/…`, `+++ b/…`) and Git's meta lines. A hunk cut short (a truncated diff, a review comment's
 * hunk) stays content. The line numbers count from the header (T-INV-34).
 */
export function diffRows(lines: readonly string[]): DiffRow[] {
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;
  const meta = (cls: string): DiffRow => ({ cls, old: null, new: null, target: null });
  return lines.map((line) => {
    if (oldLeft > 0 || newLeft > 0) {
      // "\ No newline at end of file" belongs to the line before it.
      if (line.startsWith("\\")) return meta(META);
      if (line.startsWith("-")) {
        oldLeft -= 1;
        return { cls: DEL, old: oldNo++, new: null, target: Math.max(1, newNo) };
      }
      if (line.startsWith("+")) {
        newLeft -= 1;
        return { cls: ADD, old: null, new: newNo, target: newNo++ };
      }
      oldLeft -= 1;
      newLeft -= 1;
      return { cls: LINE, old: oldNo++, new: newNo, target: newNo++ };
    }
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      // An empty side's start is the line before it (`-0,0`, `+5,0`): its first line would be the next one.
      oldNo = oldLeft === 0 ? Number(hunk[1]) + 1 : Number(hunk[1]);
      newNo = newLeft === 0 ? Number(hunk[3]) + 1 : Number(hunk[3]);
      return { cls: HUNK, old: null, new: null, target: Math.max(1, newNo) };
    }
    if (line.startsWith("\\")) return meta(META);
    if (line.startsWith("--- ") || line.startsWith("+++ ")) return meta(FILE);
    if (META_LINE.test(line)) return meta(META);
    return meta(LINE);
  });
}

/** The class of each line of a unified diff (see [`diffRows`]). */
export function lineClasses(lines: readonly string[]): string[] {
  return diffRows(lines).map((r) => r.cls);
}

const changed = (r: DiffRow | undefined) => r !== undefined && (r.cls === ADD || r.cls === DEL);

/** The first line of each change: a run of added and removed lines (T-INV-34). */
export function changeStarts(rows: readonly DiffRow[]): number[] {
  const starts: number[] = [];
  rows.forEach((r, i) => {
    if (changed(r) && !changed(rows[i - 1])) starts.push(i);
  });
  return starts;
}

/** The index of the diff line `target` is in (its `data-line`), else null. */
function lineIndex(target: EventTarget | null): number | null {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-line]") : null;
  return el ? Number(el.dataset.line) : null;
}

interface DiffLineProps {
  index: number;
  /** The current line's id (`aria-activedescendant`); the others have none. */
  id: string | undefined;
  line: string;
  row: DiffRow;
  /** Digits of each number column. */
  width: number;
  /** The file can be opened at a line. */
  opens: boolean;
  current: boolean;
}

/** One line: the old and new numbers (one gutter, padded), then the text. Drawn again only when it changes. */
const DiffLine = memo(function DiffLine({
  index,
  id,
  line,
  row,
  width,
  opens,
  current,
}: DiffLineProps) {
  const opensHere = opens && row.target !== null;
  const num = (n: number | null) => (n === null ? "" : String(n)).padStart(width);
  return (
    <span
      id={id}
      data-line={index}
      role="option"
      aria-selected={current}
      className={current ? `${row.cls} diff__line--current` : row.cls}
    >
      <span
        className={opensHere ? "diff__gutter diff__gutter--opens" : "diff__gutter"}
        title={opensHere ? `Open at line ${row.target}` : undefined}
      >
        {`${num(row.old)} ${num(row.new)}`}
      </span>
      {visible(line)}
      {"\n"}
    </span>
  );
});

const SCOPES: readonly { scope: DiffScope; label: string; title: string }[] = [
  {
    scope: "all",
    label: "All",
    title: "Staged and unstaged changes: the file against the last commit",
  },
  { scope: "unstaged", label: "Unstaged", title: "Changes not staged: the file against the index" },
  { scope: "staged", label: "Staged", title: "Staged changes: the index against the last commit" },
];

const NONE: Record<DiffScope, string> = {
  all: "No uncommitted changes.",
  unstaged: "No unstaged changes.",
  staged: "No staged changes.",
};

export function DiffView({
  projectId,
  path,
  version,
  dirty,
  gitDiff,
  gitChanges,
  onOpenLine,
}: DiffViewProps) {
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [scope, setScope] = useState<DiffScope>("all");
  useEffect(() => {
    if (!gitChanges) return;
    return gitChanges(projectId, () => setTick((t) => t + 1));
  }, [projectId, gitChanges]);
  useEffect(() => {
    let live = true;
    gitDiff(projectId, path, scope).then(
      (d) => {
        if (!live) return;
        setError(null);
        setDiff(d);
      },
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [projectId, path, version, tick, gitDiff, scope]);
  // Both parts or none: the choice is only offered while the file has both; it falls back to All when it no longer has.
  const both = diff?.kind === "diff" && diff.staged && diff.unstaged;
  useEffect(() => {
    if (diff?.kind === "diff" && !both && scope !== "all") setScope("all");
  }, [diff, both, scope]);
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
  // Git's own header line (never a content line, which starts with a space, `+` or `-`).
  const deleted = lines.some((l) => l.startsWith("deleted file mode"));
  const stagedOnly = diff.staged && !diff.unstaged;
  return (
    <div className="diff">
      {(dirty || diff.untracked || diff.truncated || cut || deleted || stagedOnly) && (
        <p className="documents__note">
          {diff.untracked && "Not in Git yet: the whole file is new. "}
          {deleted && "The file was deleted: this is the content it had in the last commit. "}
          {stagedOnly && "The whole change is staged. "}
          {dirty && "Unsaved changes are not included: this is the file on disk. "}
          {diff.truncated && "The change is larger than 2 MB and is cut. "}
          {cut && cutNote(lines.length)}
        </p>
      )}
      <DiffLines
        lines={lines}
        label={`Changes in ${path}`}
        empty={diff.untracked ? NONE.all : NONE[scope]}
        onOpenLine={onOpenLine}
        tools={
          both && (
            <div className="diff__scopes" role="group" aria-label="Which changes">
              {SCOPES.map((s) => (
                <button
                  key={s.scope}
                  type="button"
                  title={s.title}
                  aria-pressed={scope === s.scope}
                  onClick={() => setScope(s.scope)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )
        }
      />
    </div>
  );
}

/** The note for a diff of `count` lines, more than are drawn. */
export const cutNote = (count: number): string =>
  `The change has ${count.toLocaleString("en")} lines: the first ${MAX_DIFF_LINES.toLocaleString("en")} are shown.`;

export interface DiffLinesProps {
  /** The unified diff's lines (hunk headers and their lines; file headers and Git's meta lines may be among them). */
  lines: readonly string[];
  /** The list's accessible name. */
  label: string;
  /** Shown when there are no lines. */
  empty: string;
  /** Opens the new version at a line (1-based); absent: lines open nothing. */
  onOpenLine?(line: number): void;
  /** Controls shown first in the bar (Git's "All / Unstaged / Staged"). */
  tools?: ReactNode;
}

/**
 * The lines of a unified diff, keyboard-navigable (T-INV-34): the gutter with old and new numbers, the current line
 * (arrows, Page Up / Down, Home / End), N / P and the bar's buttons for the next / previous change; Enter, a click on
 * the gutter or a double click opens the new version at the line. Git's change (DiffView) and the comparison of a
 * document with the disk (CompareView, T-INV-65) both draw it.
 */
export function DiffLines({ lines, label, empty, onOpenLine, tools }: DiffLinesProps) {
  // The current line (an index into the shown lines): the arrows move it, Enter opens it.
  const [current, setCurrent] = useState<number | null>(null);
  const ids = useId();
  const shown = useMemo(() => lines.slice(0, MAX_DIFF_LINES), [lines]);
  const rows = useMemo(() => diffRows(shown), [shown]);
  const starts = useMemo(() => changeStarts(rows), [rows]);
  // A shorter diff read again keeps the current line inside it.
  const at = current !== null && current < rows.length ? current : null;
  const lineId = (i: number) => `${ids}-line-${i}`;
  useEffect(() => {
    if (at === null) return;
    document.getElementById(`${ids}-line-${at}`)?.scrollIntoView?.({ block: "nearest" });
  }, [at, ids]);
  const open = (i: number | null | undefined) => {
    const target = i === null || i === undefined ? null : rows[i]?.target;
    if (onOpenLine && target !== null && target !== undefined) onOpenLine(target);
  };
  const next = (from: number | null) => starts.find((s) => from === null || s > from);
  const previous = (from: number | null) =>
    [...starts].reverse().find((s) => from === null || s < from);
  const go = (i: number | undefined) => i !== undefined && setCurrent(i);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || rows.length === 0) return;
    const last = rows.length - 1;
    const page = 20;
    const moves: Record<string, () => number | undefined> = {
      ArrowDown: () => (at === null ? 0 : Math.min(last, at + 1)),
      ArrowUp: () => (at === null ? 0 : Math.max(0, at - 1)),
      PageDown: () => Math.min(last, (at ?? 0) + page),
      PageUp: () => Math.max(0, (at ?? 0) - page),
      Home: () => 0,
      End: () => last,
      n: () => next(at),
      p: () => previous(at),
    };
    const key = e.key.length === 1 && !e.shiftKey ? e.key.toLowerCase() : e.key;
    if (key === "Enter") {
      e.preventDefault();
      open(at);
      return;
    }
    const move = moves[key];
    if (!move) return;
    e.preventDefault();
    go(move());
  };
  const target = at === null ? null : (rows[at]?.target ?? null);
  // Digits of the largest line number shown: both columns are that wide.
  const width = Math.max(
    3,
    String(rows.reduce((m, r) => Math.max(m, r.old ?? 0, r.new ?? 0), 0)).length,
  );
  return (
    <>
      {(tools || starts.length > 0) && (
        <div className="documents__format diff__bar" role="toolbar" aria-label="Diff">
          {tools}
          {starts.length > 0 && (
            <>
              <span className="documents__format-note">
                {starts.length === 1 ? "1 change" : `${starts.length} changes`}
              </span>
              <button
                type="button"
                title="Previous change (P)"
                onClick={() => go(previous(at) ?? starts[starts.length - 1])}
              >
                Previous change
              </button>
              <button
                type="button"
                title="Next change (N)"
                onClick={() => go(next(at) ?? starts[0])}
              >
                Next change
              </button>
              {onOpenLine && (
                <button
                  type="button"
                  disabled={target === null}
                  title="Open the file at the current line (Enter, or a double click on a line)"
                  onClick={() => open(at)}
                >
                  {target === null ? "Open at line" : `Open at line ${target}`}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {lines.length === 0 ? (
        <p className="documents__note">{empty}</p>
      ) : (
        <pre
          className="diff__text"
          role="listbox"
          tabIndex={0}
          aria-label={label}
          aria-activedescendant={at === null ? undefined : lineId(at)}
          onKeyDown={onKeyDown}
          onFocus={() => at === null && setCurrent(starts[0] ?? 0)}
          // One handler for every line (20 000 lines): a click makes a line current, a click on its number or a
          // double click opens the file there.
          onClick={(e) => {
            const i = lineIndex(e.target);
            if (i === null) return;
            setCurrent(i);
            if ((e.target as Element).closest(".diff__gutter--opens")) open(i);
          }}
          onDoubleClick={(e) => open(lineIndex(e.target))}
        >
          {shown.map((line, i) => (
            <DiffLine
              key={i}
              index={i}
              id={i === at ? lineId(i) : undefined}
              line={line}
              row={rows[i]!}
              width={width}
              opens={onOpenLine !== undefined}
              current={i === at}
            />
          ))}
        </pre>
      )}
    </>
  );
}
