import type { Worktree, WorktreeList } from "../ipc/types";
import type { BadgeMap, FolderBadge } from "./folderBadges";
import { folderName, segments } from "./paths";

const worktreesOf = (list: WorktreeList | null): readonly Worktree[] =>
  list?.kind === "worktrees" ? list.worktrees : [];

/** A lone main worktree is just the project. */
export const hasGroup = (list: WorktreeList | null): boolean => worktreesOf(list).length > 1;

export function orderedWorktrees(list: WorktreeList | null): readonly Worktree[] {
  const rank = (w: Worktree) => (w.current ? 0 : w.main ? 1 : 2);
  // Array.prototype.sort is stable: equal ranks keep Git's order.
  return [...worktreesOf(list)].sort((a, b) => rank(a) - rank(b));
}

export function worktreeName(w: Worktree): string {
  return folderName(w.path);
}

export function repositoryName(list: WorktreeList | null): string | null {
  const main = worktreesOf(list).find((w) => w.main);
  return main ? worktreeName(main) : null;
}

const short = (head: string | null) => (head ? head.slice(0, 7) : null);

/** Unicode "alternative key symbol", the usual Git branch glyph. */
const BRANCH_MARK = "⎇";

interface Checkout {
  text: string;
  description: string;
  branch: boolean;
}

export function checkout(w: Worktree): Checkout {
  if (w.bare) return { text: "bare", description: "bare repository", branch: false };
  if (w.branch !== null)
    return { text: `${BRANCH_MARK} ${w.branch}`, description: `branch ${w.branch}`, branch: true };
  const at = short(w.head);
  return at
    ? { text: `detached at ${at}`, description: `detached at ${at}`, branch: false }
    : { text: "detached", description: "detached HEAD", branch: false };
}

const locked = (w: Worktree): FolderBadge | null =>
  w.locked === null
    ? null
    : {
        label: "locked",
        tone: "caution",
        description: w.locked === "" ? "locked" : `locked: ${w.locked}`,
      };

/** Gone (Git calls it prunable), or not this worktree any more. */
const missing = (w: Worktree): FolderBadge | null => {
  if (w.prunable !== null)
    return {
      label: "missing",
      tone: "caution",
      description:
        w.prunable === "" ? "its folder is missing" : `its folder is missing: ${w.prunable}`,
    };
  if (!w.browsable && !w.bare)
    return { label: "missing", tone: "caution", description: "its folder is missing" };
  return null;
};

export function worktreeMarkers(w: Worktree): FolderBadge[] {
  const out: FolderBadge[] = [];
  if (w.current) out.push({ label: "this project", tone: "accent", description: "this project" });
  if (w.main) out.push({ label: "main worktree", tone: "plain", description: "main worktree" });
  for (const b of [locked(w), missing(w)]) if (b) out.push(b);
  return out;
}

export function worktreeBadges(w: Worktree): FolderBadge[] {
  const c = checkout(w);
  const out: FolderBadge[] = [
    {
      label: c.text,
      tone: c.branch ? "accent" : "plain",
      description: `Git worktree, ${c.description}`,
    },
  ];
  for (const b of [locked(w), missing(w)]) if (b) out.push(b);
  return out;
}

/** "" for the project folder itself; `../` at most two levels up, else the absolute path. */
export function locationFrom(root: string | undefined, path: string): string {
  if (root === undefined) return path;
  const r = segments(root);
  const p = segments(path);
  let common = 0;
  while (common < r.length && common < p.length && r[common] === p[common]) common++;
  const up = r.length - common;
  const rest = p.slice(common);
  if (up === 0) return rest.join("/");
  if (common === 0 || up > 2) return path.replace(/\/+$/, "") || "/";
  return [...Array<string>(up).fill(".."), ...rest].join("/");
}

export const inProjectTree = (w: Worktree): boolean =>
  w.inside !== null && w.inside !== "" && w.browsable;

/** Neither the open project nor the repository's own folder. */
export const cleanable = (w: Worktree): boolean => !w.current && !w.main;

/** What Claude Code is asked: it looks first, and nothing is lost. */
export const cleanUpLine = (path: string): string =>
  `Clean up the Git worktree ${path} if that is safe. First check for uncommitted changes, commits not merged ` +
  `anywhere else, a lock, and programs or agents working in it. If nothing speaks against it, remove the worktree ` +
  `and its merged branch. Otherwise remove nothing and tell me why.`;

export function rowLabel(w: Worktree, root: string | undefined): string {
  const parts = [worktreeName(w), checkout(w).description];
  for (const m of worktreeMarkers(w)) parts.push(m.description ?? m.label);
  const where = locationFrom(root, w.path);
  if (where !== "") parts.push(`at ${where}`);
  return parts.join(", ");
}

/** Only a folder that is the worktree by its own `.git`, and not the project folder itself. */
export function insideBadges(list: WorktreeList | null): BadgeMap {
  const out = new Map<string, readonly FolderBadge[]>();
  for (const w of worktreesOf(list)) if (inProjectTree(w)) out.set(w.inside!, worktreeBadges(w));
  return out;
}

/** A repeated read that changed nothing keeps the old one: no re-render. */
export const sameList = (a: WorktreeList | null, b: WorktreeList | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
