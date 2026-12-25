// A path staged and changed again is in both groups.
import type { ChangedPath, RepoStatus } from "../../ipc/types";
import { visible } from "../../text/visible";

export type GroupId = "conflicted" | "staged" | "changes" | "untracked";

/** What needs attention first, then what the next commit takes. */
export const GROUPS: readonly { id: GroupId; title: string }[] = [
  { id: "conflicted", title: "Conflicted" },
  { id: "staged", title: "Staged" },
  { id: "changes", title: "Changes" },
  { id: "untracked", title: "Untracked" },
];

/** The porcelain letters (`git status --porcelain=v2`). */
const MEANINGS: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
  U: "conflicted",
  "?": "untracked",
};

/** The conflict codes. */
const CONFLICTS: Record<string, string> = {
  UU: "conflicted: both modified",
  AA: "conflicted: both added",
  DD: "conflicted: both deleted",
  AU: "conflicted: added by us",
  UA: "conflicted: added by them",
  DU: "conflicted: deleted by us",
  UD: "conflicted: deleted by them",
};

export interface ChangeRow {
  /** Unique in the list (a path staged and changed again has two rows). */
  key: string;
  group: GroupId;
  /** One letter: M, A, D, R, C, T, U or ?. */
  letter: string;
  /** "modified", "renamed from old.ts", "conflicted: both modified". */
  meaning: string;
  entry: ChangedPath;
}

interface ChangeGroup {
  id: GroupId;
  title: string;
  /** Every path of the group, also those beyond the list's bound. */
  count: number;
  rows: ChangeRow[];
}

const letterOf = (code: string, at: 0 | 1): string => {
  const c = code[at] ?? "?";
  return c === "." ? "?" : c;
};

function meaningOf(letter: string, entry: ChangedPath): string {
  const word = MEANINGS[letter] ?? letter;
  return entry.from !== null && (letter === "R" || letter === "C")
    ? `${word} from ${visible(entry.from)}`
    : word;
}

const STATE_WORDS: Partial<Record<ChangedPath["state"], string>> = {
  staged: "staged",
  both: "partly staged",
  untracked: "new",
  conflicted: "conflicted",
};

/** For a list of one row for each path. */
export function changeOf(p: ChangedPath): { code: string; what: string; state: string | null } {
  const state = STATE_WORDS[p.state] ?? null;
  if (p.state === "untracked") return { code: "A", what: "new", state };
  if (p.state === "conflicted")
    return { code: "U", what: CONFLICTS[p.code] ?? "conflicted", state };
  const code = letterOf(p.code, p.code.startsWith(".") ? 1 : 0);
  return { code, what: meaningOf(code, p), state };
}

/** Empty groups are left out; `count` is the status's own. */
export function groupChanges(r: RepoStatus): ChangeGroup[] {
  const rows: Record<GroupId, ChangeRow[]> = {
    conflicted: [],
    staged: [],
    changes: [],
    untracked: [],
  };
  const add = (group: GroupId, letter: string, meaning: string, entry: ChangedPath) =>
    rows[group].push({
      key: `${group}:${entry.code}:${entry.display}`,
      group,
      letter,
      meaning,
      entry,
    });
  for (const p of r.paths) {
    switch (p.state) {
      case "conflicted":
        add("conflicted", "U", CONFLICTS[p.code] ?? "conflicted", p);
        break;
      case "untracked":
        add("untracked", "?", "untracked", p);
        break;
      default: {
        if (p.state === "staged" || p.state === "both") {
          const l = letterOf(p.code, 0);
          add("staged", l, meaningOf(l, p), p);
        }
        if (p.state === "unstaged" || p.state === "both") {
          const l = letterOf(p.code, 1);
          add("changes", l, meaningOf(l, p), p);
        }
      }
    }
  }
  const counts: Record<GroupId, number> = {
    conflicted: r.conflicted,
    staged: r.staged,
    changes: r.unstaged,
    untracked: r.untracked,
  };
  return GROUPS.flatMap(({ id, title }) => {
    const count = Math.max(counts[id], rows[id].length);
    return count > 0 ? [{ id, title, count, rows: rows[id] }] : [];
  });
}

/** `dir` is "" at the top; a folder keeps its trailing "/". */
export function splitPath(display: string): { name: string; dir: string } {
  const folder = display.endsWith("/");
  const bare = folder ? display.slice(0, -1) : display;
  const at = bare.lastIndexOf("/");
  return {
    name: bare.slice(at + 1) + (folder ? "/" : ""),
    dir: at < 0 ? "" : bare.slice(0, at),
  };
}
