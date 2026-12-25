import type { RepoStatus } from "../ipc/types";

export const OPERATION_TEXT: Record<NonNullable<RepoStatus["operation"]>, string> = {
  merge: "merging",
  rebase: "rebasing",
  am: "applying patches",
  "cherry-pick": "cherry-picking",
  revert: "reverting",
  bisect: "bisecting",
};

/** "1 staged, 2 changed"; null: nothing. */
export const uncommittedText = (g: RepoStatus): string | null =>
  [
    g.conflicted ? `${g.conflicted} conflicted` : null,
    g.staged ? `${g.staged} staged` : null,
    g.unstaged ? `${g.unstaged} changed` : null,
    g.untracked ? `${g.untracked} untracked` : null,
  ]
    .filter(Boolean)
    .join(", ") || null;
