// The project repository's Git worktrees in the Files tab (T-UX-02, D-195; TASK-000088, DEC-000039): one "Worktrees"
// list below the project tree — a row per worktree with its name, what is checked out (the branch, or detached at a
// commit), where it is and markers only for what stands out (this project, the main worktree, locked, its folder
// missing); a click opens it as a project tab. A worktree folder inside the project tree carries one badge, the
// branch (the folder-badge mechanism, src/state/folderBadges.ts).
import type { Worktree, WorktreeList } from "../ipc/types";
import type { BadgeMap, FolderBadge } from "./folderBadges";

/** The worktrees, or none (not a repository, no Git, not known yet). */
export const worktreesOf = (list: WorktreeList | null): readonly Worktree[] =>
  list?.kind === "worktrees" ? list.worktrees : [];

/** The group is shown once the repository has a linked worktree: a lone main worktree is just the project. */
export const hasGroup = (list: WorktreeList | null): boolean => worktreesOf(list).length > 1;

/** The rows in their order: this project first, then the main worktree, then the others as Git lists them. */
export function orderedWorktrees(list: WorktreeList | null): readonly Worktree[] {
  const rank = (w: Worktree) => (w.current ? 0 : w.main ? 1 : 2);
  // Array.prototype.sort is stable: equal ranks keep Git's order.
  return [...worktreesOf(list)].sort((a, b) => rank(a) - rank(b));
}

/** The folder's name (the last path segment; "/" for the root). */
export function worktreeName(w: Worktree): string {
  const trimmed = w.path.replace(/\/+$/, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return name === "" ? "/" : name;
}

/** The repository's name in the group's header: the main worktree's folder. */
export function repositoryName(list: WorktreeList | null): string | null {
  const main = worktreesOf(list).find((w) => w.main);
  return main ? worktreeName(main) : null;
}

/** A short commit for a detached head ("1a2b3c4"). */
const short = (head: string | null) => (head ? head.slice(0, 7) : null);

/** The branch mark before a branch name (Unicode "alternative key symbol", the usual Git branch glyph). */
export const BRANCH_MARK = "⎇";

/** What is checked out: shown (`text`) and said (`description`). */
export interface Checkout {
  text: string;
  description: string;
  /** A branch (accent) or not (detached, bare: plain). */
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

/** Its folder is gone (Git calls it prunable) or is not this worktree any more: nothing to open or show. */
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

/** A row's markers in the list: only what stands out — this project, the main worktree, locked, missing. */
export function worktreeMarkers(w: Worktree): FolderBadge[] {
  const out: FolderBadge[] = [];
  if (w.current) out.push({ label: "this project", tone: "accent", description: "this project" });
  if (w.main) out.push({ label: "main worktree", tone: "plain", description: "main worktree" });
  for (const b of [locked(w), missing(w)]) if (b) out.push(b);
  return out;
}

/** The badges of a worktree's folder in the project tree: the branch (saying it is a worktree), locked, missing. */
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

/** The segments of an absolute path, without empty ones ("/a/b/" → ["a", "b"]). */
const segments = (path: string) => path.split("/").filter((s) => s !== "");

/**
 * Where worktree folder `path` is, as the user reads it from project folder `root`: a path inside the project as it
 * is (".claude/worktrees/a"), one near it with `../` ("../proj-e2e", at most two levels up), else the absolute path;
 * "" for the project folder itself; the absolute path without a project folder.
 */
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

/** Shown in the project tree (a worktree folder inside the project, not the project folder itself). */
export const inProjectTree = (w: Worktree): boolean =>
  w.inside !== null && w.inside !== "" && w.browsable;

/** Can be opened as a project tab: not this project, and its folder is there. */
export const openable = (w: Worktree): boolean => !w.current && w.browsable;

/** A row's accessible name: "name, branch x, locked: busy, at ../x". */
export function rowLabel(w: Worktree, root: string | undefined): string {
  const parts = [worktreeName(w), checkout(w).description];
  for (const m of worktreeMarkers(w)) parts.push(m.description ?? m.label);
  const where = locationFrom(root, w.path);
  if (where !== "") parts.push(`at ${where}`);
  return parts.join(", ");
}

/** The badges on worktree folders inside the project tree (not the project folder itself, which is the tree). Only
 * a folder that is the worktree by its own `.git` gets them. */
export function insideBadges(list: WorktreeList | null): BadgeMap {
  const out = new Map<string, readonly FolderBadge[]>();
  for (const w of worktreesOf(list)) if (inProjectTree(w)) out.set(w.inside!, worktreeBadges(w));
  return out;
}

/** Two answers say the same (a repeated read that changed nothing keeps the old one: no re-render). */
export const sameList = (a: WorktreeList | null, b: WorktreeList | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
