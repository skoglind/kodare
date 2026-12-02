// The Git widget's list of uncommitted changes, as data (T-INV-35; WA-09, WA-10, WA-12; D-196): the paths grouped
// "Conflicted", "Staged", "Changes", "Untracked" (a path staged and changed again is in both), one letter per row
// with its meaning in words, the shown name split into the file name and its folder, and the branch's upstream state
// in words. Pure; `ChangeList.tsx` draws it.
import type { ChangedPath, RepoStatus } from "../../ipc/types";
import { visible } from "./visible";

export type GroupId = "conflicted" | "staged" | "changes" | "untracked";

/** The groups in the order shown: what needs attention first, then what the next commit takes. */
export const GROUPS: readonly { id: GroupId; title: string }[] = [
  { id: "conflicted", title: "Conflicted" },
  { id: "staged", title: "Staged" },
  { id: "changes", title: "Changes" },
  { id: "untracked", title: "Untracked" },
];

/** The words for the porcelain letters (`git status --porcelain=v2`). */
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

/** The conflict codes in words (`git status`'s "both modified", …). */
const CONFLICTS: Record<string, string> = {
  UU: "conflicted: both modified",
  AA: "conflicted: both added",
  DD: "conflicted: both deleted",
  AU: "conflicted: added by us",
  UA: "conflicted: added by them",
  DU: "conflicted: deleted by us",
  UD: "conflicted: deleted by them",
};

/** One row of the list: a path in one group, with the letter that group shows. */
export interface ChangeRow {
  /** Unique in the list (a path staged and changed again has two rows). */
  key: string;
  group: GroupId;
  /** One letter: M, A, D, R, C, T, U or ?. */
  letter: string;
  /** The letter in words ("modified", "renamed from old.ts", "conflicted: both modified"). */
  meaning: string;
  entry: ChangedPath;
}

export interface ChangeGroup {
  id: GroupId;
  title: string;
  /** Every path of the group, the listed ones and those beyond the list's bound. */
  count: number;
  rows: ChangeRow[];
}

const letterOf = (code: string, at: 0 | 1): string => {
  const c = code[at] ?? "?";
  return c === "." ? "?" : c;
};

/** What the letter means, with a rename's origin. */
function meaningOf(letter: string, entry: ChangedPath): string {
  const word = MEANINGS[letter] ?? letter;
  return entry.from !== null && (letter === "R" || letter === "C")
    ? `${word} from ${visible(entry.from)}`
    : word;
}

/** The paths in their groups (empty groups left out); `count` is the status's own count of each. */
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

/** A shown path as its file name and the folder it is in ("" at the top); a folder keeps its trailing "/". */
export function splitPath(display: string): { name: string; dir: string } {
  const folder = display.endsWith("/");
  const bare = folder ? display.slice(0, -1) : display;
  const at = bare.lastIndexOf("/");
  return {
    name: bare.slice(at + 1) + (folder ? "/" : ""),
    dir: at < 0 ? "" : bare.slice(0, at),
  };
}

/** The branch's state against its upstream, in words (WA-12); null when there is nothing to say (detached). */
export interface UpstreamState {
  /** "in sync with origin/main" / "2 to push", "1 to pull" / "not pushed (no upstream)": each with an arrow shown
   * before it as decoration (hidden from screen readers; "" for none). */
  parts: { arrow: string; text: string }[];
  title: string;
  /** The look: quiet when in sync, marked when something waits, a warning when the upstream is gone. */
  tone: "quiet" | "pending" | "warning";
}

/** The state's words as one line ("2 to push · 1 to pull"). */
export const upstreamText = (s: UpstreamState): string => s.parts.map((p) => p.text).join(" · ");

export function upstreamState(r: RepoStatus): UpstreamState | null {
  if (r.branch === null) return null;
  if (r.upstream === null)
    return {
      parts: [{ arrow: "", text: "not pushed (no upstream)" }],
      title: `${visible(r.branch)} has no upstream branch: it was never pushed, or its upstream is not set`,
      tone: "pending",
    };
  const upstream = visible(r.upstream);
  // An upstream set but gone from the remote: Git gives no counts (no `branch.ab` line).
  if (r.ahead === null || r.behind === null)
    return {
      parts: [{ arrow: "", text: `${upstream} is gone` }],
      title: `The upstream ${upstream} no longer exists on the remote`,
      tone: "warning",
    };
  if (r.ahead === 0 && r.behind === 0)
    return {
      parts: [{ arrow: "", text: `in sync with ${upstream}` }],
      title: `Nothing to push or pull (as of the last fetch of ${upstream})`,
      tone: "quiet",
    };
  return {
    parts: [
      ...(r.ahead > 0 ? [{ arrow: "↑", text: `${r.ahead} to push` }] : []),
      ...(r.behind > 0 ? [{ arrow: "↓", text: `${r.behind} to pull` }] : []),
    ],
    title: `Compared with ${upstream} (as of its last fetch)`,
    tone: "pending",
  };
}
