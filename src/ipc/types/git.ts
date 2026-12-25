export type GitStatus =
  { kind: "notRepository" } | { kind: "gitMissing" } | ({ kind: "repository" } & RepoStatus);

export interface RepoStatus {
  /** Null: detached HEAD. */
  branch: string | null;
  /** Null before the first commit. */
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  /** When a fetch last succeeded, seconds since the epoch: `behind` is as of then. Null: not known. */
  fetchedAt: number | null;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  /** At most 200; `more` counts the rest. */
  paths: ChangedPath[];
  more: number;
  lastCommit: Commit | null;
  operation: "merge" | "rebase" | "am" | "cherry-pick" | "revert" | "bisect" | null;
  /** The commits its upstream does not have, newest first, at most 50; `ahead` is their full count. */
  unpushed: Commit[];
  /** `stash@{0}` first, at most 50. */
  stashes: Commit[];
  moreStashes: boolean;
  /** `git status` took longer than 5 s: the source refreshes it less often. */
  slow: boolean;
  /** Listing untracked files took longer than 30 s here, so `untracked` is 0; tried again after 10 minutes. */
  untrackedSkipped: boolean;
}

export interface Commit {
  /** Abbreviated. */
  hash: string;
  subject: string;
  author: string;
  /** Committer time, seconds since the epoch. */
  time: number;
}

/** Every changed file, those in new folders one by one. */
export type GitChanges =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | {
      kind: "changes";
      /** At most 200; `more` counts the rest. */
      files: ChangedFile[];
      more: number;
      /** As in `RepoStatus`. */
      untrackedSkipped: boolean;
      slow: boolean;
    };

export interface ChangedFile extends ChangedPath {
  /** Another one when the file's change may be another one. */
  stamp: string;
}

/** Newest first. */
export type GitLog =
  | { kind: "commits"; commits: Commit[]; more: boolean }
  | { kind: "notRepository" }
  | { kind: "gitMissing" };

/**
 * `all`: the working tree against HEAD. `staged`: the index against HEAD. `unstaged`: the working tree against the
 * index.
 */
export type DiffScope = "all" | "staged" | "unstaged";

/** An untracked file is shown as added. */
export type FileDiff =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | {
      kind: "diff";
      /** Unified diff of the asked scope; an untracked file: whole, whatever the scope. */
      text: string;
      untracked: boolean;
      truncated: boolean;
      staged: boolean;
      unstaged: boolean;
    };

export interface BlameCommit {
  /** Abbreviated; empty for lines not committed yet. */
  hash: string;
  author: string;
  /** Author time, seconds since the epoch. */
  time: number;
  summary: string;
  uncommitted: boolean;
}

/** Of the file as it is on disk. */
export type FileBlame =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | { kind: "unavailable" }
  | { kind: "blame"; commits: BlameCommit[]; lines: number[] };

export interface Worktree {
  /** Absolute, as Git names it; the key of the outside-worktree commands. */
  path: string;
  /** Null when detached or bare. */
  branch: string | null;
  /** Full hash. */
  head: string | null;
  detached: boolean;
  bare: boolean;
  /** Git lists it first; every other one is linked. */
  main: boolean;
  /** The reason ("" without one); null: not locked. */
  locked: string | null;
  /** Its folder is gone: Git's reason. */
  prunable: string | null;
  /** The one the project is in. */
  current: boolean;
  /** The wire path inside the project ("": the project folder); null outside it. */
  inside: string | null;
  /** An existing folder that is this worktree by its own `.git`, not bare. */
  browsable: boolean;
}

export type WorktreeList =
  | { kind: "notRepository" }
  | { kind: "gitMissing" }
  | { kind: "worktrees"; worktrees: Worktree[]; limited: boolean };

export interface CommitFile {
  /** A, M, D, R (renamed), C (copied), T (type changed). */
  code: string;
  /** Relative to the repository's top level, as shown. */
  display: string;
  /** Null when the file is outside the project root. */
  path: string | null;
  /** A rename's or copy's origin, as shown. */
  from: string | null;
  /** The exact wire path from the repository's top level: what `gitCommitDiff` takes. */
  repoPath: string;
  /** A rename's or copy's origin, as `repoPath`. */
  repoFrom: string | null;
}

export interface CommitInfo {
  /** Full. */
  hash: string;
  /** Subject included; cut at 10 000 characters. */
  message: string;
  /** Name and e-mail address. */
  author: string;
  email: string;
  /** Author time, seconds since the epoch. */
  time: number;
  /** "name <address>" when not the author. */
  committer: string | null;
  /** Seconds since the epoch. */
  commitTime: number;
  /** Full hashes (none: a root commit; two or more: a merge). */
  parents: string[];
  /** Against the first parent, at most 500. */
  files: CommitFile[];
  more: boolean;
  /** `owner/name` on github.com, for links. */
  github: string | null;
}

export type CommitDetail =
  | ({ kind: "commit" } & CommitInfo)
  | { kind: "notFound" }
  | { kind: "notRepository" }
  | { kind: "gitMissing" };

/** Against the commit's first parent. */
export type CommitDiff =
  | { kind: "diff"; text: string; truncated: boolean }
  | { kind: "notFound" }
  | { kind: "notRepository" }
  | { kind: "gitMissing" };

export interface ChangedPath {
  /** Relative to the repository's top level, as shown. */
  display: string;
  /** Null when the file is outside the project root (not openable). */
  path: string | null;
  state: "staged" | "unstaged" | "both" | "untracked" | "conflicted";
  /** Porcelain XY letters. */
  code: string;
  from: string | null;
}
