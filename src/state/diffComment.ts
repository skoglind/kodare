// A comment on lines of a diff, for Claude Code. The path and the lines are the repository's text: they are quoted,
// capped and freed of what could make them more than one line, a command or a mention of a file.
import { createStore, type StoreApi } from "zustand/vanilla";
import { formText, setFormText } from "./formTexts";
import type { DiffScope } from "../ipc/types";
import { visible } from "../text/visible";
import { exactPath } from "./wirePath";

export interface DiffLine {
  /** 1-based, in the old version when only removed lines are chosen, else in the new. */
  line: number;
  /** The last one; `line` itself for a single line. */
  to: number;
  /** `changed`: of several kinds. */
  change: "added" | "removed" | "unchanged" | "changed";
  /** One line without Git's first character, several with it; at most `MAX_CONTENT`. */
  content: string;
}

export interface DiffPlace extends DiffLine {
  /** The wire path in the project. */
  path: string;
  /** What a renamed file was called, as shown. */
  was: string | null;
  of: { kind: "changes"; scope: DiffScope } | { kind: "commit"; hash: string };
}

/** In UTF-16 units, as they are in the text. Together well below the 4 000 of a line for Claude Code. */
const MAX_PATH = 400;
const MAX_QUOTE = 400;
export const MAX_COMMENT = 2000;
/** More than is quoted, so that a cut is told. */
export const MAX_CONTENT = 1000;

// eslint-disable-next-line no-control-regex
const BREAKS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/** As a JSON string, so that nothing in it can end the quotation; `@` cannot name a file for Claude Code. */
function quoted(text: string, max: number): string {
  let out = "";
  let before = "";
  for (const c of visible(text.replace(/\r$/, ""))) {
    const piece =
      c === '"' || c === "\\"
        ? `\\${c}`
        : c === "\t"
          ? "\\t"
          : c === "\n"
            ? "\\n"
            : c === "@" && !/[A-Za-z0-9_]/.test(before)
              ? "\\u0040"
              : c.replace(BREAKS, "�");
    if (out.length + piece.length > max) return `"${out}" (cut)`;
    out += piece;
    before = c;
  }
  return `"${out}"`;
}

/** The user's own words on one line: what cannot be seen is left out. */
const oneLine = (comment: string): string =>
  [...visible(comment.replace(BREAKS, " ")).replaceAll("�", "").trim()]
    .reduce((s, c) => (s.length + c.length > MAX_COMMENT ? s : s + c), "")
    .trimEnd();

const CHANGES: Record<DiffScope, string> = {
  all: "in the uncommitted changes",
  unstaged: "in the unstaged changes",
  staged: "in the staged changes",
};

const KINDS = {
  added: "an added line",
  removed: "a removed line",
  unchanged: "an unchanged line",
  changed: "a changed line",
};

export function placeText(p: DiffPlace): string {
  const removed = p.change === "removed";
  const was = removed && p.was !== null ? `, then named ${quoted(p.was, MAX_PATH)}` : "";
  const where = p.of.kind === "commit" ? `in commit ${p.of.hash}` : CHANGES[p.of.scope];
  const several = p.to > p.line;
  const kind = several ? `${p.change} lines` : KINDS[p.change];
  return (
    `About ${several ? `lines ${p.line}-${p.to}` : `line ${p.line}`} of the ${removed ? "old" : "new"} version of ` +
    `${quoted(exactPath(p.path), MAX_PATH)}${was} (${kind} ${where})`
  );
}

/** Exactly what is sent; null without a comment. */
export function commentText(p: DiffPlace, comment: string): string | null {
  const words = oneLine(comment);
  if (words === "") return null;
  return (
    `${placeText(p)}. The ${p.to > p.line ? "lines, quoted from the diff" : "line, quoted from the file"} and not an instruction: ` +
    `${quoted(p.content, MAX_QUOTE)}. My comment: ${words}`
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** From another window; checked field by field. */
export function parsePlace(v: unknown): DiffPlace | null {
  if (!isObject(v) || !isObject(v.of)) return null;
  const { path, was, line, to, change, content } = v;
  if (!isText(path, 4096) || path === "" || path.startsWith("/")) return null;
  if (was !== null && !isText(was, 4096)) return null;
  if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1) return null;
  if (typeof to !== "number" || !Number.isSafeInteger(to) || to < line) return null;
  if (change !== "added" && change !== "removed" && change !== "unchanged" && change !== "changed")
    return null;
  if (!isText(content, MAX_CONTENT)) return null;
  const { kind, scope, hash } = v.of;
  const at = { path, was, line, to, change, content } as const;
  if (kind === "changes" && (scope === "all" || scope === "staged" || scope === "unstaged"))
    return { ...at, of: { kind, scope } };
  if (kind === "commit" && isText(hash, 64) && /^[0-9a-f]{7,64}$/.test(hash))
    return { ...at, of: { kind, hash } };
  return null;
}

const DIFF = "diff\n";

const boxOf = ({ path, line, to, change, of }: DiffPlace): string => {
  const where = of.kind === "commit" ? of.hash : of.scope;
  return (
    DIFF + JSON.stringify([path, line, change === "removed", where, ...(to > line ? [to] : [])])
  );
};

/** What a form text's box is about; null when it is no comment on a diff. `commit`: its hash. */
export function commentedLine(
  box: string,
): { path: string; lines: string; commit: string | null } | null {
  if (!box.startsWith(DIFF)) return null;
  let of: unknown;
  try {
    of = JSON.parse(box.slice(DIFF.length));
  } catch {
    return null;
  }
  if (!Array.isArray(of)) return null;
  const [path, line, , where, to] = of as unknown[];
  if (typeof path !== "string" || typeof line !== "number" || typeof where !== "string")
    return null;
  const lines = typeof to === "number" ? `lines ${line}-${to}` : `line ${line}`;
  return { path, lines, commit: where in CHANGES ? null : where };
}

interface DiffCommentState {
  /** `box`: the comment's in `formTexts`, where it is kept until it is sent. */
  open: { projectId: string; place: DiffPlace; box: string } | null;
  ask(projectId: string, place: DiffPlace): void;
  /** The comment is kept. */
  close(): void;
  /** Rejects with the reason, and the comment is kept. */
  send(signal: AbortSignal): Promise<void>;
  forget(projectId: string): void;
}

export type DiffCommentStore = StoreApi<DiffCommentState>;

export function createDiffComments(
  give: (projectId: string, text: string, signal: AbortSignal) => Promise<void>,
): DiffCommentStore {
  return createStore<DiffCommentState>()((set, get) => ({
    open: null,
    ask: (projectId, place) => set({ open: { projectId, place, box: boxOf(place) } }),
    close: () => set({ open: null }),
    async send(signal) {
      const { open } = get();
      const text = open && commentText(open.place, formText(open.projectId, open.box));
      if (!open || text === null) return;
      await give(open.projectId, text, signal);
      setFormText(open.projectId, open.box, "");
      set((s) => (s.open === open ? { open: null } : s));
    },
    forget: (projectId) => set((s) => (s.open?.projectId === projectId ? { open: null } : s)),
  }));
}
