export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  /** "new" | "indeterminate" | "done" (the colour), or "". */
  category: string;
  /** "" when not reported, as `priority` and `updated`. */
  issueType: string;
  priority: string;
  /** ISO 8601. */
  updated: string;
  /** In the browser; "" for a key that is not one. */
  url: string;
}

/** A parent, a subtask or a linked issue. */
export interface JiraIssueRef {
  key: string;
  summary: string;
  status: string;
  category: string;
}

/** `relation` from this issue's side ("blocks", "is blocked by", …). */
export interface JiraIssueLink {
  relation: string;
  issue: JiraIssueRef;
}

/** Never fetched by Kodare. */
export interface JiraAttachment {
  name: string;
  size: number;
  /** On the Jira site; "" when Jira named another site. */
  url: string;
}

/** Each kind is its own state in the widget. */
export type JiraError =
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "offline"; reason: string }
  | { kind: "rateLimited"; seconds: number }
  | { kind: "server"; status: number }
  | { kind: "rejected"; status: number; message: string }
  /** Kodare's own refusal: nothing was sent. */
  | { kind: "invalid"; message: string }
  | { kind: "badAnswer" }
  | { kind: "tooLarge"; limitMib: number };

/** A setting the reader refused: named as refused, not missing. */
export interface JiraRefused {
  /** "jira.url" or "jira.email". */
  key: string;
  /** The file, the key and why. */
  reason: string;
}

/** What is missing ("jira.url", "jira.email", "the API token …") and what was refused. */
export interface JiraNotConfigured {
  kind: "notConfigured";
  missing: string[];
  refused: JiraRefused[];
}

/** What the widget shows; a failure is thrown before it, so that the issues already shown stay. */
export type JiraList =
  | { kind: "issues"; issues: JiraIssue[]; truncated: boolean }
  | JiraNotConfigured
  /** The site only this project's file names, not confirmed by the user: nothing was sent. */
  | { kind: "unconfirmed"; host: string };

export type JiraSearch = JiraList | { kind: "failed"; error: JiraError; message: string };

export interface JiraIssueDetail {
  key: string;
  summary: string;
  status: string;
  category: string;
  /** Escaped, restricted Markdown from the issue's ADF ("" when none). */
  description: string;
  url: string;
  issueType: string;
  priority: string;
  /** Display names; "" when nobody. */
  assignee: string;
  reporter: string;
  labels: string[];
  parent: JiraIssueRef | null;
  subtasks: JiraIssueRef[];
  links: JiraIssueLink[];
  attachments: JiraAttachment[];
  /** `YYYY-MM-DD` ("" when none). */
  due: string;
  /** ISO 8601 ("" when not reported). */
  created: string;
  updated: string;
  /** The newest ones, oldest first. */
  comments: JiraComment[];
  moreComments: boolean;
  /** Of all comments on the issue. */
  commentsTotal: number;
  /** Why the comments could not be read (the issue could). */
  commentsFailed: string | null;
}

/** Counted from the newest, oldest first within the page. */
export interface JiraCommentsPage {
  comments: JiraComment[];
  total: number;
  more: boolean;
}

export type JiraCommentsResult =
  | { kind: "comments"; page: JiraCommentsPage }
  | JiraNotConfigured
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

export interface JiraComment {
  /** "" when not reported; older pages are joined by it without repeats. */
  id: string;
  author: string;
  /** ISO 8601. */
  created: string;
  /** Escaped, restricted Markdown from the comment's ADF. */
  body: string;
}

export type JiraIssueResult =
  | { kind: "issue"; issue: JiraIssueDetail }
  | JiraNotConfigured
  /** The user has not confirmed the site: nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

export interface JiraTransition {
  id: string;
  name: string;
  to: string;
  /** Required screen fields Kodare cannot fill: the transition is unavailable. */
  requiredFields: string[];
}

export type JiraTransitions =
  | { kind: "transitions"; transitions: JiraTransition[] }
  | { kind: "done" }
  /** The request failed after it left, but the issue shows the target status: not to be sent again. */
  | { kind: "movedAfterFailure"; message: string }
  /** The request failed after it left and the issue still shows `status`. */
  | { kind: "notMoved"; message: string; status: string }
  /** The request failed after it left and the issue could not be read again: it may have moved. */
  | { kind: "unknown"; message: string }
  | JiraNotConfigured
  /** The user has not confirmed the site: nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  /** Refused or not sent: the issue did not move. */
  | { kind: "failed"; error: JiraError; message: string };

export type JiraCommentResult =
  | { kind: "posted" }
  /** The POST failed after it left, but the comment is on the issue: not to be sent again. */
  | { kind: "foundAfterFailure"; message: string }
  /** The POST failed after it left and the comment was not found: check the issue before posting again. */
  | { kind: "unknown"; message: string }
  | JiraNotConfigured
  /** The user has not confirmed the site: nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  /** Refused or not sent. */
  | { kind: "failed"; error: JiraError; message: string };

export type JiraTest =
  | { kind: "ok"; displayName: string }
  | JiraNotConfigured
  /** The user has not confirmed the site: nothing was sent. */
  | { kind: "unconfirmed"; host: string }
  | { kind: "failed"; error: JiraError; message: string };

/** Where the token comes from; the token itself never reaches the frontend. */
export type TokenStatus =
  | { kind: "keyring" }
  | { kind: "env" }
  | { kind: "none" }
  | { kind: "unavailable"; reason: string }
  /** Not confirmed yet: no token is stored, read or sent. */
  | { kind: "unconfirmed"; host: string };
