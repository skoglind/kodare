// The diff is Git's text, never read as HTML. Unsaved edits in Kodare are not in it. The file
// itself may be gone.
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "../common/Button";
import { useTabPref } from "./useTabPref";
import { useRead } from "../useRead";
import { announce } from "../announce";
import { toIpcError } from "../../ipc/errors";
import type { DiffScope, FileDiff } from "../../ipc/types";
import { visible } from "../../text/visible";
import { useAgent } from "../../state/agents";
import { MAX_CONTENT, type DiffLine as CommentLine, type DiffPlace } from "../../state/diffComment";
import type { NoticeLevel } from "../../state/notices";
import { exactPath, shownPath } from "../../state/wirePath";
import { ContextMenu, isMenuKey, useRowMenu, type MenuItem } from "../ContextMenu";
import { copyWithNotice } from "../notify";
import { lineNumbers, selectedLines } from "./diffLines";
import { GIT_MISSING_TEXT, NOT_REPOSITORY_TEXT } from "../../widgets/states";
import { useViewFocus } from "./viewFocus";
import { ErrorLine, Loading } from "../common/loadStates";

/** For the lines' menus and the read. */
export type DiffServices = Pick<DiffViewProps, "gitDiff" | "copy" | "notify" | "comment">;

interface DiffViewProps {
  projectId: string;
  tabKey: string;
  path: string;
  /** Changes when the file on disk changes: the diff is read again. */
  version: string;
  dirty: boolean;
  gitDiff(projectId: string, path: string, scope?: DiffScope): Promise<FileDiff>;
  gitChanges?(projectId: string, listener: () => void): () => void;
  /** 1-based, in the version on disk; absent: lines open nothing. */
  onOpenLine?(line: number): void;
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** Absent: the lines cannot be commented. */
  comment?(projectId: string, place: DiffPlace): void;
  /** One of several on a page, which scrolls and has the focus. */
  inPage?: boolean;
}

/** 2 MB of empty added lines would be a million elements. */
export const MAX_DIFF_LINES = 20_000;
/** Drawn at a time: each line is three elements or more. */
const DIFF_PART = 2_000;

const LINE = "diff__line";
const ADD = "diff__line diff__line--add";
const DEL = "diff__line diff__line--del";
const HUNK = "diff__line diff__line--hunk";
const FILE = "diff__line diff__line--file";
const META = "diff__line diff__line--meta";
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const META_LINE =
  /^(new file|deleted file|similarity|dissimilarity|rename |copy |old mode|new mode|Binary files )/;

/** They only repeat which file it is. */
const GIT_LINE = /^(diff |index |--- |\+\+\+ )/;

export interface DiffRow {
  cls: string;
  old: number | null;
  new: number | null;
  /**
   * A removed line leads to the place it was removed from, a hunk header to the hunk's first line;
   * null for file headers and meta lines.
   */
  target: number | null;
}

/**
 * A hunk header says how many old and new lines follow, and those are content whatever they start
 * with: a removed `-- comment` is no file header. A hunk cut short stays content.
 */
export function diffRows(lines: readonly string[]): DiffRow[] {
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;
  // A merge's combined diff is not counted: its `--- x` after `@@@` is content too.
  let header = true;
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
    if (line.startsWith("diff ")) header = true;
    else if (line.startsWith("@@")) header = false;
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      // An empty side's start is the line before it (`-0,0`, `+5,0`).
      oldNo = oldLeft === 0 ? Number(hunk[1]) + 1 : Number(hunk[1]);
      newNo = newLeft === 0 ? Number(hunk[3]) + 1 : Number(hunk[3]);
      return { cls: HUNK, old: null, new: null, target: Math.max(1, newNo) };
    }
    if (line.startsWith("\\")) return meta(META);
    if (header && GIT_LINE.test(line)) return meta(FILE);
    if (META_LINE.test(line)) return meta(META);
    return meta(LINE);
  });
}

export function lineClasses(lines: readonly string[]): string[] {
  return diffRows(lines).map((r) => r.cls);
}

/** The others are counted but not drawn. */
const isDrawn = (r: DiffRow | undefined) => r !== undefined && r.cls !== FILE;

const changed = (r: DiffRow | undefined) => r !== undefined && (r.cls === ADD || r.cls === DEL);

export function changeStarts(rows: readonly DiffRow[]): number[] {
  const starts: number[] = [];
  rows.forEach((r, i) => {
    if (changed(r) && !changed(rows[i - 1])) starts.push(i);
  });
  return starts;
}

const CHANGE: Partial<Record<string, CommentLine["change"]>> = { [ADD]: "added", [DEL]: "removed" };

/** The lines from `from` to `to`, both included; null when they are all Git's own. */
function commentLines(
  lines: readonly string[],
  rows: readonly DiffRow[],
  from: number,
  to: number,
): CommentLine | null {
  const chosen = rows.slice(from, to + 1).flatMap((row, i) => {
    if (row.new === null && row.old === null) return [];
    return [{ row, text: lines[from + i]!, change: CHANGE[row.cls] ?? "unchanged" }];
  });
  const [first] = chosen;
  if (!first) return null;
  const change = chosen.every((c) => c.change === first.change) ? first.change : "changed";
  const numbers = chosen
    .map(({ row }) => (change === "removed" ? row.old : row.new))
    .filter((n) => n !== null);
  const content =
    chosen.length === 1 ? first.text.slice(1) : chosen.map(({ text }) => text).join("\n");
  return {
    line: numbers[0]!,
    to: numbers.at(-1)!,
    change,
    content: content.slice(0, MAX_CONTENT),
  };
}

function lineIndex(target: EventTarget | null): number | null {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-line]") : null;
  return el ? Number(el.dataset.line) : null;
}

interface DiffLineProps {
  index: number;
  id: string | undefined;
  line: string;
  row: DiffRow;
  /** Digits of each number column. */
  width: number;
  opens: boolean;
  current: boolean;
}

/** Drawn again only when it changes. */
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
  const change = CHANGE[row.cls];
  const num = (n: number | null) => (n === null ? "" : String(n)).padStart(width);
  return (
    <span
      id={id}
      data-line={index}
      role="option"
      aria-selected={current}
      // The colour and the sign say it to the eye only.
      aria-label={change && `${change}, line ${row.new ?? row.old}: ${visible(line.slice(1))}`}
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

const SCOPES: readonly { scope: DiffScope; label: string }[] = [
  { scope: "all", label: "All" },
  { scope: "unstaged", label: "Unstaged" },
  { scope: "staged", label: "Staged" },
];

const NONE: Record<DiffScope, string> = {
  all: "No uncommitted changes",
  unstaged: "No unstaged changes",
  staged: "No staged changes",
};

export function DiffView({
  projectId,
  tabKey,
  path,
  version,
  dirty,
  gitDiff,
  gitChanges,
  onOpenLine,
  copy,
  notify,
  comment,
  inPage = false,
}: DiffViewProps) {
  const [chosen, setScope] = useTabPref(projectId, tabKey, "scope");
  const scope = chosen ?? "all";
  const subscribe = useCallback(
    (listener: () => void) => gitChanges?.(projectId, listener),
    [projectId, gitChanges],
  );
  const read = useRead(
    () => gitDiff(projectId, path, scope),
    [projectId, path, version, gitDiff, scope],
    subscribe,
  );
  const diff = read.data ?? null;
  const error = read.failed ? toIpcError(read.error).message : null;
  useViewFocus(!inPage && (error !== null || diff !== null) ? path : null);
  // Only offered while the file has both parts; falls back to All.
  const both = diff?.kind === "diff" && diff.staged && diff.unstaged;
  useEffect(() => {
    if (diff?.kind === "diff" && !both && scope !== "all") setScope("all");
  }, [diff, both, scope, setScope]);
  const text = diff?.kind === "diff" ? diff.text : "";
  const agent = useAgent(projectId);
  const lines = useMemo(() => (text === "" ? [] : text.replace(/\n$/, "").split("\n")), [text]);
  if (error !== null)
    return (
      <ErrorLine className="documents__note">Could not show the change: {visible(error)}</ErrorLine>
    );
  if (diff === null) return <Loading className="documents__note" />;
  if (diff.kind === "notRepository")
    return <p className="documents__note">{NOT_REPOSITORY_TEXT}</p>;
  if (diff.kind === "gitMissing") return <p className="documents__note">{GIT_MISSING_TEXT}</p>;
  const cut = lines.length > MAX_DIFF_LINES;
  // Git's own header line: a content line starts with a space, `+` or `-`.
  const deleted = lines.some((l) => l.startsWith("deleted file mode"));
  const notes = [
    diff.untracked && "Not in Git yet",
    deleted && "Deleted: the content of the last commit",
    diff.staged && !diff.unstaged && "All staged",
    dirty && "Unsaved changes are not included",
    diff.truncated && TRUNCATED,
    cut && cutNote(lines.length),
  ].filter(Boolean);
  return (
    <div className={inPage ? undefined : "diff"} data-view-scrolls={inPage ? undefined : ""}>
      {notes.length > 0 && <p className="documents__note">{notes.join(" · ")}</p>}
      <DiffLines
        lines={lines}
        label={`Changes in ${path}`}
        empty={diff.untracked ? NONE.all : NONE[scope]}
        onOpenLine={onOpenLine}
        copying={copy && { path, copy, notify }}
        comment={
          comment && agent.abilities.told
            ? {
                agent: agent.name,
                add: (line) =>
                  comment(projectId, { ...line, path, was: null, of: { kind: "changes", scope } }),
              }
            : undefined
        }
        tools={
          both && (
            <div className="diff__scopes" role="group" aria-label="Which changes">
              {SCOPES.map((s) => (
                <Button
                  kind="quiet"
                  key={s.scope}
                  aria-pressed={scope === s.scope}
                  onClick={() => setScope(s.scope)}
                >
                  {s.label}
                </Button>
              ))}
            </div>
          )
        }
      />
    </div>
  );
}

export const TRUNCATED = "Cut at 2 MB";

export const cutNote = (count: number): string =>
  `First ${MAX_DIFF_LINES.toLocaleString("en")} of ${count.toLocaleString("en")} lines`;

const partNote = (shown: number, all: number): string =>
  `${shown.toLocaleString("en")} of ${all.toLocaleString("en")} lines shown`;

interface ChosenLines {
  from: number;
  to: number;
  /** What is selected of them. */
  text: string;
}

interface DiffLinesProps {
  lines: readonly string[];
  label: string;
  empty: string;
  /** 1-based, in the new version; absent: lines open nothing. */
  onOpenLine?(line: number): void;
  /** The file in the project, for "Copy path:line"; without it the lines have no menu. */
  copying?: {
    path: string;
    copy(text: string): Promise<void>;
    notify?(text: string, level?: NoticeLevel): void;
  };
  /** In the lines' menu, which `copying` gives them. */
  comment?: { agent: string; add(line: CommentLine): void };
  tools?: ReactNode;
}

export function DiffLines({
  lines,
  label,
  empty,
  onOpenLine,
  copying,
  comment,
  tools,
}: DiffLinesProps) {
  const [current, setCurrent] = useState<number | null>(null);
  const ids = useId();
  const pre = useRef<HTMLPreElement>(null);
  const shown = useMemo(() => lines.slice(0, MAX_DIFF_LINES), [lines]);
  const rows = useMemo(() => diffRows(shown), [shown]);
  const starts = useMemo(() => changeStarts(rows), [rows]);
  const drawn = useMemo(() => rows.flatMap((r, i) => (isDrawn(r) ? [i] : [])), [rows]);
  const [parts, setParts] = useState(1);
  const count = Math.min(parts * DIFF_PART, drawn.length);
  // A shorter diff read again keeps the current line inside it.
  const at = current !== null && isDrawn(rows[current]) ? current : null;
  const lineId = (i: number) => `${ids}-line-${i}`;
  useEffect(() => {
    if (at === null) return;
    document.getElementById(`${ids}-line-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, ids]);
  const open = (i: number | null | undefined) => {
    const target = i === null || i === undefined ? null : rows[i]?.target;
    if (onOpenLine && target !== null && target !== undefined) onOpenLine(target);
  };
  const next = (from: number | null) => starts.find((s) => from === null || s > from);
  const previous = (from: number | null) =>
    [...starts].reverse().find((s) => from === null || s < from);
  const go = (i: number | undefined) => {
    if (i === undefined) return;
    setCurrent(i);
    const upTo = Math.ceil((drawn.indexOf(i) + 1) / DIFF_PART);
    setParts((p) => Math.max(p, upTo));
  };
  const showMore = () => {
    const now = Math.min(count + DIFF_PART, drawn.length);
    setParts(parts + 1);
    announce(partNote(now, drawn.length));
    // The button goes with the last part.
    if (now === drawn.length) pre.current?.focus();
  };
  /** From a button, which keeps the focus. */
  const goToChange = (i: number | undefined) => {
    if (i === undefined) return;
    go(i);
    const row = rows[i];
    announce(
      `Change ${starts.indexOf(i) + 1} of ${starts.length}, line ${row?.new ?? row?.old ?? ""}`,
    );
  };
  const { menu, open: openMenu, close: closeMenu } = useRowMenu<ChosenLines>();
  /** The chosen lines when `i` is one of them, else that line. */
  const showMenu = (pre: HTMLElement, i: number, x: number, y: number) => {
    const chosen = selectedLines(pre);
    const inside = chosen !== null && i >= chosen[0] && i <= chosen[1];
    setCurrent(i);
    const [from, to] = inside ? chosen : [i, i];
    openMenu({ from, to, text: inside ? String(window.getSelection()) : "" }, x, y, pre);
  };
  const menuOf = ({ from, to, text }: ChosenLines): { heading?: string; items: MenuItem[] } => {
    if (!copying) return { items: [] };
    const numbers = lineNumbers(rows, from, to);
    const place = `${shownPath(copying.path)}:${numbers}`;
    const line = from === to ? rows[from]?.target : null;
    const items: MenuItem[] = [
      {
        label: "Copy path:line",
        disabled: numbers === null,
        onSelect: () => copyWithNotice(copying, `${exactPath(copying.path)}:${numbers}`, place),
      },
    ];
    if (text !== "")
      items.push({ label: "Copy", onSelect: () => copyWithNotice(copying, text, "the text") });
    if (onOpenLine && line)
      items.push({ label: `Open at line ${line}`, onSelect: () => onOpenLine(line) });
    if (comment) {
      const commented = commentLines(shown, rows, from, to);
      items.push({
        label: `Comment for ${comment.agent}…`,
        disabled: commented === null,
        onSelect: () => commented && comment.add(commented),
      });
    }
    return { heading: numbers === null ? undefined : place, items };
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || drawn.length === 0) return;
    if (copying && at !== null && isMenuKey(e)) {
      e.preventDefault();
      const line = document.getElementById(lineId(at))?.getBoundingClientRect();
      showMenu(e.currentTarget, at, line?.left ?? 0, line?.bottom ?? 0);
      return;
    }
    const here = at === null ? 0 : drawn.indexOf(at);
    const by = (step: number) => drawn[Math.max(0, Math.min(drawn.length - 1, here + step))];
    const page = 20;
    const moves: Record<string, () => number | undefined> = {
      ArrowDown: () => by(at === null ? 0 : 1),
      ArrowUp: () => by(-1),
      PageDown: () => by(page),
      PageUp: () => by(-page),
      Home: () => drawn[0],
      End: () => drawn.at(-1),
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
              {starts.length > 1 && (
                <>
                  <Button
                    title="Previous change (P)"
                    onClick={() => goToChange(previous(at) ?? starts[starts.length - 1])}
                  >
                    Previous change
                  </Button>
                  <Button title="Next change (N)" onClick={() => goToChange(next(at) ?? starts[0])}>
                    Next change
                  </Button>
                </>
              )}
              {onOpenLine && (
                <Button
                  disabled={target === null}
                  title="Open at line (Enter)"
                  onClick={() => open(at)}
                >
                  {target === null ? "Open at line" : `Open at line ${target}`}
                </Button>
              )}
              {comment && (
                <Button
                  disabled={at === null || commentLines(shown, rows, at, at) === null}
                  title={`Comment for ${comment.agent}, on this line or the selected ones`}
                  onClick={() => {
                    const [from, to] = (pre.current && selectedLines(pre.current)) ?? [at!, at!];
                    const commented = commentLines(shown, rows, from, to);
                    if (commented) comment.add(commented);
                  }}
                >
                  Comment…
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {drawn.length === 0 ? (
        <p className="documents__note">{empty}</p>
      ) : (
        <pre
          ref={pre}
          className="diff__text"
          data-view-place="keys"
          role="listbox"
          tabIndex={0}
          aria-label={label}
          aria-activedescendant={at === null ? undefined : lineId(at)}
          onKeyDown={onKeyDown}
          onFocus={() => at === null && go(starts[0] ?? drawn[0])}
          // One handler for every line (20 000 lines).
          onClick={(e) => {
            const i = lineIndex(e.target);
            if (i === null) return;
            setCurrent(i);
            if ((e.target as Element).closest(".diff__gutter--opens")) open(i);
          }}
          onDoubleClick={(e) => open(lineIndex(e.target))}
          onContextMenu={(e) => {
            const i = lineIndex(e.target);
            if (!copying || i === null) return;
            e.preventDefault();
            showMenu(e.currentTarget, i, e.clientX, e.clientY);
          }}
        >
          {drawn.slice(0, count).map((i) => (
            <DiffLine
              key={i}
              index={i}
              id={i === at ? lineId(i) : undefined}
              line={shown[i]!}
              row={rows[i]!}
              width={width}
              opens={onOpenLine !== undefined}
              current={i === at}
            />
          ))}
        </pre>
      )}
      {count < drawn.length && (
        <div className="diff__more">
          {partNote(count, drawn.length)}
          <Button onClick={showMore}>Show more</Button>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Diff"
          back={menu.back}
          onClose={closeMenu}
          {...menuOf(menu.item)}
        />
      )}
    </>
  );
}
