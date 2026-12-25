//! Issues, comments and transitions as the frontend gets them, and what a write came to.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommentOutcome {
    Posted,
    /// The request failed after it left, but the issue now holds this text by this user.
    FoundAfterFailure(JiraError),
    /// The request failed after it left and the comment was not found, or could not be looked for.
    Unknown(JiraError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransitionOutcome {
    Moved,
    /// The request failed after it left, but the issue now shows the target status: not sent again.
    MovedAfterFailure(JiraError),
    /// The request failed after it left and the issue still shows `status`.
    NotMoved {
        error: JiraError,
        status: String,
    },
    /// The request failed after it left and the issue could not be read again, or no target was
    /// named.
    Unknown(JiraError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub key: String,
    pub summary: String,
    pub status: String,
    /// Jira's status category: "new", "indeterminate", "done", or "" when not reported.
    pub category: String,
    /// "Bug", "Story", …; "" when not reported.
    pub issue_type: String,
    /// "High", …; "" when not reported or not used.
    pub priority: String,
    /// ISO 8601, as Jira gives it; "" when not reported.
    pub updated: String,
    /// `<site>/browse/<KEY>`.
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueRef {
    pub key: String,
    pub summary: String,
    pub status: String,
    pub category: String,
}

/// How it relates ("blocks", "is blocked by", …) and the issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLink {
    pub relation: String,
    pub issue: IssueRef,
}

/// Its name and size; never fetched by Kodare.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    /// In bytes; 0 when not reported.
    pub size: u64,
    /// Opened in the browser; "" when Jira named another site.
    pub url: String,
}

/// As its document shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub key: String,
    pub summary: String,
    pub status: String,
    pub category: String,
    /// Escaped, restricted Markdown (`adf.rs`).
    pub description: String,
    /// `<site>/browse/<KEY>`.
    pub url: String,
    pub issue_type: String,
    pub priority: String,
    /// Display names; "" when nobody.
    pub assignee: String,
    pub reporter: String,
    pub labels: Vec<String>,
    pub parent: Option<IssueRef>,
    pub subtasks: Vec<IssueRef>,
    pub links: Vec<IssueLink>,
    pub attachments: Vec<Attachment>,
    /// `YYYY-MM-DD`; "" when none.
    pub due: String,
    /// ISO 8601, as Jira gives them; "" when not reported.
    pub created: String,
    pub updated: String,
    /// The newest ones, oldest first, at most [`super::MAX_COMMENTS`].
    pub comments: Vec<IssueComment>,
    pub more_comments: bool,
    pub comments_total: u64,
    /// Why the comments could not be read; the issue is shown without them.
    pub comments_failed: Option<String>,
}

/// A comment on an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueComment {
    /// Jira's id: older pages are joined without repeating a comment. "" when not reported.
    pub id: String,
    pub author: String,
    /// ISO 8601, as Jira gives it.
    pub created: String,
    /// Escaped, restricted Markdown (`adf.rs`).
    pub body: String,
}

/// Newest first from `start_at`, oldest first within the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentsPage {
    pub comments: Vec<IssueComment>,
    pub total: u64,
    pub more: bool,
}

/// What the workflow offers now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub id: String,
    pub name: String,
    /// The status it leads to.
    pub to: String,
    /// Required screen fields Kodare cannot fill: the transition is shown unavailable with these
    /// names.
    pub required_fields: Vec<String>,
}

/// Each is shown as its own state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum JiraError {
    #[error("Jira did not accept the e-mail and API token (401)")]
    Unauthorized,
    #[error("the Jira account may not do this (403)")]
    Forbidden,
    #[error("Jira cannot be reached: {reason}")]
    Offline { reason: String },
    #[error("Jira asks to wait {seconds} s (rate limit)")]
    RateLimited { seconds: u64 },
    #[error("Jira had a server error ({status})")]
    Server { status: u16 },
    #[error("Jira refused the request ({status}): {message}")]
    Rejected { status: u16, message: String },
    /// Kodare's own refusal: nothing was sent.
    #[error("nothing was sent to Jira: {message}")]
    Invalid { message: String },
    #[error("Jira answered with something Kodare does not understand")]
    BadAnswer,
    #[error("Jira's answer was larger than {limit_mib} MiB (response too large)")]
    TooLarge { limit_mib: u64 },
}
