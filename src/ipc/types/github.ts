export interface PrItem {
  /** `owner/name`. */
  repo: string;
  number: number;
  title: string;
  /** github.com only; empty when GitHub gave another address. */
  url: string;
  author: string;
  draft: boolean;
  updatedAt: string;
  /** Else an issue, which opens on github.com. */
  pullRequest: boolean;
  /** By a notification, which is not listed again under the notifications. */
  unread: boolean;
  /** One without a usable id is not here. */
  unreadThreads: UnreadThread[];
}

export interface UnreadThread {
  /** Digits. */
  threadId: string;
  /** ISO 8601. */
  updatedAt: string;
}

export interface GithubNotification {
  /** Digits; null when GitHub gave no usable one. */
  threadId: string | null;
  repo: string;
  title: string;
  /** "PullRequest", "Issue", "Release", … */
  subjectType: string;
  /** "review_requested", "mention", "comment", … */
  reason: string;
  updatedAt: string;
  prNumber: number | null;
  url: string | null;
}

export interface RefusedRepo {
  repo: string;
  /** Null: GitHub does not find it, so it is gone, renamed or closed to the login. */
  reason: string | null;
}

/** Only the project's own github.com repositories. */
export type GithubInbox =
  | {
      kind: "items";
      /** `owner/name`, `origin` first. */
      repos: string[];
      reviewRequests: PrItem[];
      /** On GitHub; the list may hold fewer. */
      totalReviewRequests: number;
      /** Not already in the other lists. */
      mentions: PrItem[];
      totalMentions: number;
      mine: PrItem[];
      totalMine: number;
      /** Review requests first, then mentions. One about an item listed above is left out (that item is `unread`). */
      notifications: GithubNotification[];
      moreNotifications: boolean;
      /** Whose notifications could not be read. */
      refusedRepos: RefusedRepo[];
    }
  | { kind: "noRepository" }
  | { kind: "gitMissing" }
  | { kind: "notRepository" }
  | { kind: "gitFailed"; message: string }
  | { kind: "ghMissing" }
  /** No login, or one GitHub no longer accepts. */
  | { kind: "notLoggedIn" }
  /** `resetAt`: seconds since the epoch, if GitHub says. */
  | { kind: "rateLimited"; resetAt: number | null };

export interface PrComment {
  author: string;
  /** Markdown as written on GitHub: shown sanitized. */
  body: string;
  createdAt: string;
  url: string | null;
}

export interface PrReview {
  author: string;
  /** "APPROVED", "CHANGES_REQUESTED", "COMMENTED", … */
  state: string;
  body: string;
  submittedAt: string;
  url: string | null;
}

/** A review thread on a line of the diff. */
export interface PrThread {
  id: string;
  resolved: boolean;
  outdated: boolean;
  /** In the repository, `/`-separated. */
  path: string;
  line: number | null;
  diffHunk: string;
  comments: PrComment[];
  /** On GitHub; `comments` holds the first 100. */
  totalComments: number;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string | null;
  /** "OPEN", "CLOSED", "MERGED". */
  state: string;
  draft: boolean;
  author: string;
  headRef: string;
  baseRef: string;
  cloneUrl: string;
  sshUrl: string;
  /** The project has a remote on this repository: files open in the project. */
  inProject: boolean;
  reviews: PrReview[];
  comments: PrComment[];
  threads: PrThread[];
  /** On GitHub; the lists hold the first 100. */
  totalReviews: number;
  totalComments: number;
  totalThreads: number;
  /** GitHub's node id, a conversation comment's subject; "" when unusable. */
  id: string;
  /** "APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"; null: no review is required. */
  reviewDecision: string | null;
  /** "MERGEABLE", "CONFLICTING", "UNKNOWN". */
  mergeable: string;
  /** Of the head commit; null: it has none. */
  checks: PrChecks | null;
  /** Oldest first (the first 100). */
  commits: PrCommit[];
  totalCommits: number;
  /** The first 100. */
  files: PrFile[];
  totalFiles: number;
  additions: number;
  deletions: number;
  /** The files could not be read (the rest could). */
  filesError: string | null;
}

export interface PrChecks {
  checks: PrCheck[];
  total: number;
}

export type PrCheckState = "passed" | "failed" | "running" | "skipped" | "unknown";

export interface PrCheck {
  name: string;
  state: PrCheckState;
  /** GitHub's own word ("TIMED_OUT", "IN_PROGRESS", …). */
  outcome: string;
  url: string | null;
}

export interface PrCommit {
  oid: string;
  headline: string;
  author: string;
}

export interface PrFile {
  path: string;
  previousPath: string | null;
  /** "added", "removed", "modified", "renamed", "copied", "changed", "unchanged". */
  status: string;
  additions: number;
  deletions: number;
  /** Null: binary or too large. */
  patch: string | null;
  /** At 65 536 characters. */
  patchCut: boolean;
}

export type GithubWrite =
  | { kind: "done" }
  /** No clear answer, but the thread shows it done: not to be sent again. */
  | { kind: "foundAfterFailure"; message: string }
  /** No clear answer and the thread does not show it: check on GitHub before trying again. */
  | { kind: "unknown"; message: string }
  /** Refused or not sent. */
  | { kind: "failed"; message: string };

export type GithubMarkRead =
  | { kind: "done" }
  | { kind: "ghMissing" }
  | { kind: "notLoggedIn" }
  /** Nothing (more) was marked; `resetAt`: seconds since the epoch, if GitHub says. */
  | { kind: "rateLimited"; resetAt: number | null }
  /** No clear answer: it may have been marked. Not sent again. */
  | { kind: "unknown"; message: string }
  /** Refused or not sent: nothing (more) was marked. */
  | { kind: "failed"; message: string };

/** Marks what was updated at `lastReadAt` (`YYYY-MM-DDTHH:MM:SSZ`) or before. */
export interface GithubRepoRead {
  repo: string;
  lastReadAt: string;
}

export type PullRequestResult =
  | ({ kind: "pullRequest" } & PullRequest)
  | { kind: "ghMissing" }
  | { kind: "notLoggedIn" }
  | { kind: "notFound" };
