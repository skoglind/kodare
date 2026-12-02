//! Jira Cloud (REQ-JIRA-01, -02, -05, -06, ADR-0013, T-M11-02): the backend's client. Requests go only to the
//! configured `https://` host (a project's settings or the global ones, D-111), with HTTP Basic `email:token` from
//! the credential store, kept per host; no cookies, a 15 s timeout, redirects followed only on the same host and
//! scheme. Errors are typed, built from status codes and Jira's `errorMessages` — never from request headers, so the
//! token cannot leak into one.
//!
//! Writes (a comment, a transition) are sent exactly once (H5, D-131, T-SAFE-04): only reads wait for a short
//! `Retry-After` and try again. After a write whose answer did not come back the issue is read again to tell whether
//! it happened (a comment: T-SAFE-04; a transition: T-INV-42). Every answer is read with a cap ([`MAX_RESPONSE`]).

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::secrets::Secret;

/// Issues fetched at most (REQ-JIRA-02: bounded, the cap indicated).
pub const MAX_ISSUES: usize = 500;
const PAGE: usize = 100;
const TIMEOUT: Duration = Duration::from_secs(15);
/// A `Retry-After` up to this long is waited for once (reads only); a longer one is reported.
const RETRY_WAIT_MAX: u64 = 30;
/// Bytes of an answer read at most; a longer one fails as "response too large" (S-F3).
pub const MAX_RESPONSE: usize = 8 * 1024 * 1024;

/// How far Jira's or GitHub's clock may be behind Kodare's when a comment found after a failed request is matched by
/// its creation time (RV-06).
pub const CLOCK_SKEW_MS: i64 = 30_000;

/// A server timestamp `created` at `since_ms` or later, allowing [`CLOCK_SKEW_MS`]; unreadable: false.
pub fn created_since(created: &serde_json::Value, since_ms: i64) -> bool {
    created
        .as_str()
        .and_then(crate::iso_time::parse_ms)
        .is_some_and(|t| t >= since_ms - CLOCK_SKEW_MS)
}

/// Whether a request may be sent again after a 429: reads may, writes never (H5: no duplicate comment).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Retry {
    AfterRateLimit,
    Never,
}

/// A failed request, and whether Jira may have done it anyway (the request left, the answer did not come back).
struct Failure {
    error: JiraError,
    maybe_applied: bool,
}

impl From<Failure> for JiraError {
    fn from(f: Failure) -> Self {
        f.error
    }
}

/// What posting a comment came to (T-SAFE-04).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommentOutcome {
    /// Jira answered that it is posted.
    Posted,
    /// The request failed after it left, but the issue now holds this text by this user: it is posted.
    FoundAfterFailure(JiraError),
    /// The request failed after it left and the comment was not found (or could not be looked for): it may or may
    /// not be on the issue.
    Unknown(JiraError),
}

/// What a status change came to (T-INV-42, WA-26): after an unclear failure the issue is read again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransitionOutcome {
    /// Jira answered that the issue moved.
    Moved,
    /// The request failed after it left, but the issue now shows the target status: it moved, and the request is not
    /// sent again.
    MovedAfterFailure(JiraError),
    /// The request failed after it left and the issue still shows `status`, not the target: it did not move.
    NotMoved { error: JiraError, status: String },
    /// The request failed after it left and the issue could not be read again (or no target was named): it may or
    /// may not have moved.
    Unknown(JiraError),
}

/// One issue in the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub key: String,
    pub summary: String,
    pub status: String,
    /// Jira's status category key: "new", "indeterminate", "done" (the colour), or "" when not reported.
    pub category: String,
    /// The issue type's name ("Bug", "Story", …; "" when not reported; T-INV-41, WA-24).
    pub issue_type: String,
    /// The priority's name ("High", …; "" when not reported or not used).
    pub priority: String,
    /// When the issue last changed, ISO 8601 as Jira gives it ("" when not reported).
    pub updated: String,
    /// The issue in the browser (`<site>/browse/<KEY>`; T-INV-41, WA-27).
    pub url: String,
}

/// Another issue an issue names (its parent, a subtask, a linked issue): a row that opens its document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueRef {
    pub key: String,
    pub summary: String,
    pub status: String,
    pub category: String,
}

/// A link to another issue: how it relates ("blocks", "is blocked by", …) and the issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLink {
    pub relation: String,
    pub issue: IssueRef,
}

/// An attachment's name and size; never fetched by Kodare (REQ-SEC-07).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    /// Bytes (0 when not reported).
    pub size: u64,
    /// The attachment on the Jira site, opened in the browser; "" when Jira named another site.
    pub url: String,
}

/// An issue as its document shows it (REQ-JIRA-03; more fields T-INV-41, WA-24).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub key: String,
    pub summary: String,
    pub status: String,
    pub category: String,
    /// The description as escaped, restricted Markdown (`adf.rs`); "" when there is none.
    pub description: String,
    /// The issue in the browser (`<site>/browse/<KEY>`).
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
    /// The due date `YYYY-MM-DD` ("" when none).
    pub due: String,
    /// ISO 8601 as Jira gives them ("" when not reported).
    pub created: String,
    pub updated: String,
    /// The newest comments, oldest first (T-CHG-14), at most [`MAX_COMMENTS`] (read newest first: WA-40).
    pub comments: Vec<IssueComment>,
    /// The issue has more comments than are shown.
    pub more_comments: bool,
    /// How many comments the issue has.
    pub comments_total: u64,
    /// The comments could not be read (the issue could): why; the issue is shown without them.
    pub comments_failed: Option<String>,
}

/// A comment on an issue (T-CHG-14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueComment {
    /// Jira's id: older pages are joined without repeating a comment ("" when not reported).
    pub id: String,
    pub author: String,
    /// ISO 8601 as Jira gives it.
    pub created: String,
    /// The body as escaped, restricted Markdown (`adf.rs`).
    pub body: String,
}

/// A page of an issue's comments, newest first from `start_at` and oldest first within the page (WA-40).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentsPage {
    pub comments: Vec<IssueComment>,
    /// How many comments the issue has.
    pub total: u64,
    /// More (older) comments follow this page.
    pub more: bool,
}

/// Comments read per page: the newest ones first.
pub const MAX_COMMENTS: usize = 100;
/// Labels, subtasks, links and attachments kept at most each.
const MAX_LIST: usize = 100;
/// Characters a new comment may have (Jira's own limit is 32 767).
pub const MAX_COMMENT: usize = 32_000;

/// A plain-text comment as an Atlassian Document: a paragraph per block of text between blank lines, its lines joined
/// by hard breaks. Nothing in the text is read as markup.
pub fn comment_adf(text: &str) -> serde_json::Value {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let paragraphs: Vec<serde_json::Value> = text
        .split("\n\n")
        .map(|p| p.trim_matches('\n'))
        .filter(|p| !p.trim().is_empty())
        .map(|p| {
            let mut content = Vec::new();
            for (i, line) in p.split('\n').enumerate() {
                if i > 0 {
                    content.push(serde_json::json!({ "type": "hardBreak" }));
                }
                if !line.is_empty() {
                    content.push(serde_json::json!({ "type": "text", "text": line }));
                }
            }
            serde_json::json!({ "type": "paragraph", "content": content })
        })
        .collect();
    serde_json::json!({ "type": "doc", "version": 1, "content": paragraphs })
}

/// A page of `GET /issue/{key}/comment?orderBy=-created&startAt=<start_at>` (newest first): at most [`MAX_COMMENTS`],
/// turned oldest first, the issue's total, and whether older comments follow (WA-40).
pub fn parse_comment_page(page: &serde_json::Value, start_at: u64) -> CommentsPage {
    let all = page["comments"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let shown = &all[..all.len().min(MAX_COMMENTS)];
    let mut comments = shown
        .iter()
        .map(|c| IssueComment {
            id: text_of(&c["id"], 40),
            author: text_of(&c["author"]["displayName"], 200),
            created: text_of(&c["created"], 64),
            body: match &c["body"] {
                serde_json::Value::Null => String::new(),
                adf => crate::adf::to_markdown(adf),
            },
        })
        .collect::<Vec<_>>();
    comments.reverse();
    let read = start_at + comments.len() as u64;
    let total = page["total"].as_u64().unwrap_or(read).max(read);
    CommentsPage {
        more: total > read && !comments.is_empty(),
        comments,
        total,
    }
}

/// A string field, at most `max` characters ("" for anything else). Jira's ids may come as numbers.
fn text_of(v: &serde_json::Value, max: usize) -> String {
    match v {
        serde_json::Value::Number(n) => n.to_string(),
        _ => v.as_str().unwrap_or("").chars().take(max).collect(),
    }
}

/// An issue another one names (`parent`, `subtasks[]`, a link's `inwardIssue` / `outwardIssue`); None without a
/// valid key.
fn issue_ref(v: &serde_json::Value) -> Option<IssueRef> {
    let key = text_of(&v["key"], 50);
    valid_issue_key(&key).then(|| IssueRef {
        key,
        summary: text_of(&v["fields"]["summary"], 1000),
        status: text_of(&v["fields"]["status"]["name"], 200),
        category: text_of(&v["fields"]["status"]["statusCategory"]["key"], 40),
    })
}

/// The issue's links: the relation from this issue's side and the other issue.
fn issue_links(v: &serde_json::Value) -> Vec<IssueLink> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| {
            let (side, other) = if l["outwardIssue"].is_object() {
                ("outward", &l["outwardIssue"])
            } else {
                ("inward", &l["inwardIssue"])
            };
            let relation = match text_of(&l["type"][side], 200) {
                r if r.is_empty() => text_of(&l["type"]["name"], 200),
                r => r,
            };
            issue_ref(other).map(|issue| IssueLink { relation, issue })
        })
        .take(MAX_LIST)
        .collect()
}

/// An issue key: a project key, `-`, a number (`ABC-123`).
pub fn valid_issue_key(key: &str) -> bool {
    match key.split_once('-') {
        Some((project, n)) => {
            crate::settings::valid_project_key(project)
                && !n.is_empty()
                && n.len() <= 10
                && n.chars().all(|c| c.is_ascii_digit())
        }
        None => false,
    }
}

/// A workflow transition the issue offers now (REQ-JIRA-04).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub id: String,
    pub name: String,
    /// The status it leads to.
    pub to: String,
    pub to_category: String,
    /// Required screen fields Kodare cannot fill: the transition is shown unavailable with these names.
    pub required_fields: Vec<String>,
}

/// What `jira_transitions` / `jira_transition` answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum TransitionsResult {
    Transitions {
        transitions: Vec<Transition>,
    },
    Done,
    /// The request failed after it left, but the issue shows the target status now: moved, not sent again (WA-26).
    MovedAfterFailure {
        message: String,
    },
    /// The request failed after it left and the issue still shows `status`: not moved (WA-26).
    NotMoved {
        message: String,
        status: String,
    },
    /// The request failed after it left and the issue could not be read again: it may or may not have moved (WA-26).
    Unknown {
        message: String,
    },
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The site only the project's file names, waiting for the user's confirmation (J4): nothing was sent.
    Unconfirmed {
        host: String,
    },
    /// Refused or not sent (a 401, a rate limit, Jira's refusal): the issue did not move.
    Failed {
        error: JiraError,
        message: String,
    },
}

/// What `jira_issue` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum IssueResult {
    Issue {
        issue: Box<IssueDetail>,
    },
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The site only the project's file names, waiting for the user's confirmation (J4): nothing was sent.
    Unconfirmed {
        host: String,
    },
    Failed {
        error: JiraError,
        message: String,
    },
}

/// What `jira_search` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum SearchResult {
    Issues {
        issues: Vec<Issue>,
        /// More matched than [`MAX_ISSUES`]: the list is cut.
        truncated: bool,
    },
    /// Settings or the token are missing, or a setting was refused: which.
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The site only the project's file names, waiting for the user's confirmation (J4): nothing was sent.
    Unconfirmed { host: String },
    /// The request failed: how (each kind is its own state in the widget, REQ-JIRA-06) and the message.
    Failed { error: JiraError, message: String },
}

/// What "Test connection" answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum TestResult {
    Ok {
        display_name: String,
    },
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The site only the project's file names, waiting for the user's confirmation (J4): nothing was sent.
    Unconfirmed {
        host: String,
    },
    Failed {
        error: JiraError,
        message: String,
    },
}

/// A Jira setting the settings reader refused, with nothing else in effect (F-M11-R-08): named as refused, with the
/// reader's notice (the file, the key and why), not as missing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefusedSetting {
    /// `jira.url` or `jira.email`.
    pub key: String,
    pub reason: String,
}

/// Failures, each shown as its own state (REQ-JIRA-06).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase", tag = "kind")]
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
    #[error("Jira answered with something Kodare does not understand")]
    BadAnswer,
    #[error("Jira's answer was larger than {limit_mib} MiB (response too large)")]
    TooLarge { limit_mib: u64 },
}

/// The connection: base URL (no trailing `/`), e-mail, token.
pub struct Client {
    http: reqwest::Client,
    base: reqwest::Url,
    email: String,
    token: Secret,
}

impl Client {
    /// A client for `https://` `url` (already validated by the settings reader). An address that cannot be used is
    /// reported as the https rule is, not as an answer of Jira's (F-M11-A-03).
    pub fn new(url: &str, email: &str, token: Secret) -> Result<Self, JiraError> {
        let base = reqwest::Url::parse(url).map_err(|_| JiraError::Offline {
            reason: "the Jira address is not a valid URL".into(),
        })?;
        if base.scheme() != "https" {
            return Err(JiraError::Offline {
                reason: "the Jira address must start with https://".into(),
            });
        }
        Self::build(base, email, token, TIMEOUT)
    }

    /// A client for a local test server (`http://127.0.0.1:<port>` only): integration tests run a mock HTTP server
    /// (AC-M11 "TLS check relaxed only in tests"), the E2E build a fake Jira. Refuses any other address. Only in a
    /// build with the `test-support` feature: never in a release (SEC-15, D-263).
    #[cfg(feature = "test-support")]
    pub fn local_for_tests(url: &str, email: &str, token: Secret) -> Result<Self, JiraError> {
        Self::local_for_tests_with_timeout(url, email, token, TIMEOUT)
    }

    /// [`Client::local_for_tests`] with a shorter request timeout (a server that never answers).
    #[cfg(feature = "test-support")]
    pub fn local_for_tests_with_timeout(
        url: &str,
        email: &str,
        token: Secret,
        timeout: Duration,
    ) -> Result<Self, JiraError> {
        let base = reqwest::Url::parse(url).map_err(|_| JiraError::BadAnswer)?;
        if base.scheme() != "http" || base.host_str() != Some("127.0.0.1") {
            return Err(JiraError::BadAnswer);
        }
        Self::build(base, email, token, timeout)
    }

    fn build(
        base: reqwest::Url,
        email: &str,
        token: Secret,
        timeout: Duration,
    ) -> Result<Self, JiraError> {
        let host = base.host_str().map(str::to_owned);
        let scheme = base.scheme().to_owned();
        let port = base.port_or_known_default();
        // Redirects only on the same scheme, host and port: credentials never go to another host (AC-M11-04).
        let policy = reqwest::redirect::Policy::custom(move |attempt| {
            let url = attempt.url();
            if attempt.previous().len() >= 3
                || url.scheme() != scheme
                || url.host_str().map(str::to_owned) != host
                || url.port_or_known_default() != port
            {
                attempt.stop()
            } else {
                attempt.follow()
            }
        });
        let http = reqwest::Client::builder()
            .timeout(timeout)
            .redirect(policy)
            .user_agent(format!("Kodare/{}", crate::KODARE_VERSION))
            .build()
            .map_err(|e| JiraError::Offline {
                reason: e.to_string(),
            })?;
        let mut base = base;
        let trimmed = base.path().trim_end_matches('/').to_owned();
        base.set_path(&trimmed);
        Ok(Self {
            http,
            base,
            email: email.to_owned(),
            token,
        })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base.as_str().trim_end_matches('/'))
    }

    /// Sends `req` with the credentials and answers the body of a 2xx, read with a cap. A read (`Retry::AfterRateLimit`)
    /// waits once on a short `Retry-After`; a write is sent once, whatever comes back (H5).
    async fn send(
        &self,
        req: impl Fn() -> reqwest::RequestBuilder,
        retry: Retry,
    ) -> Result<Vec<u8>, Failure> {
        for attempt in 0..2 {
            let resp = req()
                .basic_auth(&self.email, Some(self.token.expose()))
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| Failure {
                    // A failed connection sent nothing; a timeout or a broken answer may have been acted on.
                    maybe_applied: !e.is_connect(),
                    error: JiraError::Offline {
                        reason: offline_reason(&e),
                    },
                })?;
            let status = resp.status().as_u16();
            if status == 429 {
                let seconds = resp
                    .headers()
                    .get("Retry-After")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.trim().parse::<u64>().ok())
                    .unwrap_or(60);
                if retry == Retry::AfterRateLimit && attempt == 0 && seconds <= RETRY_WAIT_MAX {
                    tokio::time::sleep(Duration::from_secs(seconds)).await;
                    continue;
                }
                return Err(Failure {
                    error: JiraError::RateLimited { seconds },
                    maybe_applied: false,
                });
            }
            let body = read_capped(resp, MAX_RESPONSE).await;
            return match status {
                200..=299 => body.map_err(|error| Failure {
                    error,
                    maybe_applied: true,
                }),
                _ => Err(Failure {
                    error: match status {
                        401 => JiraError::Unauthorized,
                        403 => JiraError::Forbidden,
                        500..=599 => JiraError::Server { status },
                        _ => JiraError::Rejected {
                            status,
                            message: error_messages(&body.unwrap_or_default()),
                        },
                    },
                    // A server error may come after the change was made (a gateway timeout).
                    maybe_applied: (500..=599).contains(&status),
                }),
            };
        }
        Err(Failure {
            error: JiraError::RateLimited { seconds: 60 },
            maybe_applied: false,
        })
    }

    /// The JQL for the user's issues: `assignee = currentUser() AND <filter> ORDER BY updated DESC` (AC-M11-05).
    pub fn jql(status_categories: &[String], projects: &[String]) -> String {
        let quote = |s: &str| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
        let mut jql = String::from("assignee = currentUser()");
        if !status_categories.is_empty() {
            let list: Vec<String> = status_categories.iter().map(|c| quote(c)).collect();
            jql.push_str(&format!(" AND statusCategory in ({})", list.join(", ")));
        }
        if !projects.is_empty() {
            let list: Vec<String> = projects.iter().map(|p| quote(p)).collect();
            jql.push_str(&format!(" AND project in ({})", list.join(", ")));
        }
        jql.push_str(" ORDER BY updated DESC");
        jql
    }

    /// The JQL a search runs: the project's own (`jira.jql`, WA-25) — with `ORDER BY updated DESC` added when it orders
    /// nothing, so the newest stay first as in the built query — or else the built one ([`Client::jql`]).
    pub fn effective_jql(settings: &crate::settings::JiraSettings) -> String {
        match settings
            .jql
            .as_deref()
            .map(str::trim)
            .filter(|q| !q.is_empty())
        {
            Some(own) if has_order_by(own) => own.to_owned(),
            Some(own) => format!("{own} ORDER BY updated DESC"),
            None => Self::jql(&settings.status_categories, &settings.projects),
        }
    }

    /// `POST /rest/api/3/search/jql`, following `nextPageToken` up to [`MAX_ISSUES`].
    pub async fn search(&self, jql: &str) -> Result<(Vec<Issue>, bool), JiraError> {
        let mut issues = Vec::new();
        let mut token: Option<String> = None;
        // At most this many pages, also when a server keeps sending empty pages with a token (F-M11-Q-01).
        for _ in 0..(MAX_ISSUES / PAGE + 5) {
            let mut body = serde_json::json!({
                "jql": jql,
                "fields": ["summary", "status", "issuetype", "priority", "updated"],
                "maxResults": PAGE,
            });
            if let Some(t) = &token {
                body["nextPageToken"] = serde_json::Value::String(t.clone());
            }
            let url = self.url("/rest/api/3/search/jql");
            // A search changes nothing: it may wait out a rate limit.
            let answer = self
                .send(|| self.http.post(&url).json(&body), Retry::AfterRateLimit)
                .await?;
            let page: SearchPage =
                serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
            for raw in page.issues {
                if issues.len() == MAX_ISSUES {
                    return Ok((issues, true));
                }
                let mut issue = raw.issue();
                if valid_issue_key(&issue.key) {
                    issue.url = self.browse(&issue.key);
                }
                issues.push(issue);
            }
            match page.next_page_token {
                Some(t) if !t.is_empty() && !page.is_last.unwrap_or(false) => {
                    if issues.len() >= MAX_ISSUES {
                        return Ok((issues, true));
                    }
                    token = Some(t);
                }
                _ => return Ok((issues, false)),
            }
        }
        Ok((issues, true))
    }

    /// The issue `key` (already validated) in the browser: `<site>/browse/<KEY>`.
    fn browse(&self, key: &str) -> String {
        let mut browse = self.base.clone();
        browse.set_path(&format!(
            "{}/browse/{key}",
            self.base.path().trim_end_matches('/')
        ));
        browse.set_query(None);
        browse.to_string()
    }

    /// `href` when it is on this site (same scheme, host and port), else "": an attachment link never sends the user
    /// elsewhere.
    fn on_site(&self, href: &str) -> String {
        match reqwest::Url::parse(href) {
            Ok(u)
                if u.scheme() == self.base.scheme()
                    && u.host_str() == self.base.host_str()
                    && u.port_or_known_default() == self.base.port_or_known_default()
                    && u.username().is_empty()
                    && u.password().is_none() =>
            {
                u.to_string()
            }
            _ => String::new(),
        }
    }

    /// `GET /rest/api/3/issue/{key}?fields=…`: the issue with its details and its description as safe Markdown, then
    /// its newest comments ([`Client::comments`], WA-40). A failed comment read leaves the issue shown without them.
    pub async fn issue(&self, key: &str) -> Result<IssueDetail, JiraError> {
        if !valid_issue_key(key) {
            return Err(JiraError::Rejected {
                status: 0,
                message: "not an issue key".into(),
            });
        }
        let url = self.url(&format!("/rest/api/3/issue/{key}?fields={ISSUE_FIELDS}"));
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let raw: RawIssue = serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        let f = &raw.fields;
        let description = match &f["description"] {
            serde_json::Value::Null => String::new(),
            adf => crate::adf::to_markdown(adf),
        };
        let labels = f["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|l| text_of(l, 255))
            .filter(|l| !l.is_empty())
            .take(MAX_LIST)
            .collect();
        let subtasks = f["subtasks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(issue_ref)
            .take(MAX_LIST)
            .collect();
        let attachments = f["attachment"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| Attachment {
                name: text_of(&a["filename"], 255),
                size: a["size"].as_u64().unwrap_or(0),
                url: self.on_site(a["content"].as_str().unwrap_or("")),
            })
            .filter(|a| !a.name.is_empty())
            .take(MAX_LIST)
            .collect();
        let issue = raw.issue();
        let mut issue = IssueDetail {
            key: key.to_owned(),
            summary: issue.summary,
            status: issue.status,
            category: issue.category,
            description,
            url: self.browse(key),
            issue_type: issue.issue_type,
            priority: issue.priority,
            assignee: text_of(&f["assignee"]["displayName"], 200),
            reporter: text_of(&f["reporter"]["displayName"], 200),
            labels,
            parent: issue_ref(&f["parent"]),
            subtasks,
            links: issue_links(&f["issuelinks"]),
            attachments,
            due: text_of(&f["duedate"], 10),
            created: text_of(&f["created"], 64),
            updated: issue.updated,
            comments: Vec::new(),
            more_comments: false,
            comments_total: 0,
            comments_failed: None,
        };
        match self.comments(key, 0).await {
            Ok(page) => {
                issue.more_comments = page.more;
                issue.comments_total = page.total;
                issue.comments = page.comments;
            }
            Err(e) => issue.comments_failed = Some(e.to_string()),
        }
        Ok(issue)
    }

    /// `GET /rest/api/3/issue/{key}/comment?orderBy=-created&startAt=<start_at>&maxResults=100`: a page of the
    /// issue's comments counted from the newest (WA-40), oldest first within the page. `start_at` 0 is the newest
    /// page; "Load older comments" asks for the next.
    pub async fn comments(&self, key: &str, start_at: u64) -> Result<CommentsPage, JiraError> {
        if !valid_issue_key(key) {
            return Err(JiraError::Rejected {
                status: 0,
                message: "not an issue key".into(),
            });
        }
        let start_at = start_at.min(1_000_000);
        let url = self.url(&format!(
            "/rest/api/3/issue/{key}/comment?orderBy=-created&startAt={start_at}&maxResults={MAX_COMMENTS}"
        ));
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let v: serde_json::Value =
            serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        Ok(parse_comment_page(&v, start_at))
    }

    /// `GET /rest/api/3/issue/{key}/transitions?expand=transitions.fields`: what the workflow offers now.
    pub async fn transitions(&self, key: &str) -> Result<Vec<Transition>, JiraError> {
        if !valid_issue_key(key) {
            return Err(JiraError::Rejected {
                status: 0,
                message: "not an issue key".into(),
            });
        }
        let url = self.url(&format!(
            "/rest/api/3/issue/{key}/transitions?expand=transitions.fields"
        ));
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let v: serde_json::Value =
            serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        let text = |v: &serde_json::Value| -> String {
            v.as_str().unwrap_or("").chars().take(200).collect()
        };
        Ok(v["transitions"]
            .as_array()
            .map(|list| {
                list.iter()
                    .take(100)
                    .map(|t| Transition {
                        id: text(&t["id"]),
                        name: text(&t["name"]),
                        to: text(&t["to"]["name"]),
                        to_category: text(&t["to"]["statusCategory"]["key"]),
                        // Fields the screen requires and Kodare cannot fill (REQ-JIRA-04).
                        required_fields: t["fields"]
                            .as_object()
                            .map(|f| {
                                f.iter()
                                    .filter(|(_, d)| {
                                        d["required"].as_bool() == Some(true)
                                            && d["hasDefaultValue"].as_bool() != Some(true)
                                    })
                                    .map(|(k, d)| {
                                        let name = text(&d["name"]);
                                        if name.is_empty() {
                                            k.chars().take(100).collect()
                                        } else {
                                            name
                                        }
                                    })
                                    .collect()
                            })
                            .unwrap_or_default(),
                    })
                    .filter(|t| !t.id.is_empty() && t.id.chars().all(|c| c.is_ascii_digit()))
                    .collect()
            })
            .unwrap_or_default())
    }

    /// `POST /rest/api/3/issue/{key}/transitions` with `{transition: {id}}`, sent exactly once (H5). When the answer
    /// did not come back (a timeout, a broken connection, a server error), the issue's status is read again and
    /// compared with `to`, the target status's name (T-INV-42, WA-26): there means moved, another status not moved;
    /// no `to` or a failed read leaves it unknown. Errors are refusals: the issue did not move.
    pub async fn transition(
        &self,
        key: &str,
        id: &str,
        to: Option<&str>,
    ) -> Result<TransitionOutcome, JiraError> {
        if !valid_issue_key(key)
            || id.is_empty()
            || id.len() > 20
            || !id.chars().all(|c| c.is_ascii_digit())
        {
            return Err(JiraError::Rejected {
                status: 0,
                message: "not an issue key or transition".into(),
            });
        }
        let url = self.url(&format!("/rest/api/3/issue/{key}/transitions"));
        let body = serde_json::json!({ "transition": { "id": id } });
        match self
            .send(|| self.http.post(&url).json(&body), Retry::Never)
            .await
        {
            Ok(_) => Ok(TransitionOutcome::Moved),
            Err(Failure {
                error,
                maybe_applied: false,
            }) => Err(error),
            Err(Failure { error, .. }) => {
                let Some(to) = to.filter(|t| !t.is_empty()) else {
                    return Ok(TransitionOutcome::Unknown(error));
                };
                Ok(match self.status_of(key).await {
                    Ok(now) if now == to => TransitionOutcome::MovedAfterFailure(error),
                    Ok(now) if !now.is_empty() => {
                        TransitionOutcome::NotMoved { error, status: now }
                    }
                    Ok(_) | Err(_) => TransitionOutcome::Unknown(error),
                })
            }
        }
    }

    /// `GET /rest/api/3/issue/{key}?fields=status`: the issue's status name now ("" when Jira gives none).
    async fn status_of(&self, key: &str) -> Result<String, JiraError> {
        let url = self.url(&format!("/rest/api/3/issue/{key}?fields=status"));
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let raw: RawIssue = serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        Ok(raw.issue().status)
    }

    /// `POST /rest/api/3/issue/{key}/comment` with `text` as plain paragraphs (T-CHG-14), sent exactly once (H5,
    /// T-SAFE-04). When the answer did not come back (a timeout, a broken connection, a server error), the issue's
    /// comments are read again: the same text by this user means it is posted; else the outcome is unknown. Errors
    /// are refusals: nothing was posted.
    pub async fn comment(&self, key: &str, text: &str) -> Result<CommentOutcome, JiraError> {
        let bad = |message: &str| JiraError::Rejected {
            status: 0,
            message: message.into(),
        };
        if !valid_issue_key(key) {
            return Err(bad("not an issue key"));
        }
        if text.trim().is_empty() {
            return Err(bad("the comment is empty"));
        }
        if text.chars().count() > MAX_COMMENT || text.contains('\0') {
            return Err(bad("the comment is too long or holds a NUL character"));
        }
        let url = self.url(&format!("/rest/api/3/issue/{key}/comment"));
        let body = serde_json::json!({ "body": comment_adf(text) });
        // Only a comment created after this moment can be the one sent (RV-06).
        let started = crate::activity::now_ms();
        match self
            .send(|| self.http.post(&url).json(&body), Retry::Never)
            .await
        {
            Ok(_) => Ok(CommentOutcome::Posted),
            Err(Failure {
                error,
                maybe_applied: false,
            }) => Err(error),
            Err(Failure { error, .. }) => Ok(match self.has_comment(key, text, started).await {
                Ok(true) => CommentOutcome::FoundAfterFailure(error),
                Ok(false) | Err(_) => CommentOutcome::Unknown(error),
            }),
        }
    }

    /// The issue's newest comments hold `text` (as [`comment_adf`] sends it) by the account of these credentials,
    /// created at `since_ms` (milliseconds since the epoch, the moment the request started) or later, less
    /// [`CLOCK_SKEW_MS`] (RV-06: an older identical comment, such as an earlier "LGTM", is not this one). A comment
    /// without a readable `created` does not count.
    pub async fn has_comment(
        &self,
        key: &str,
        text: &str,
        since_ms: i64,
    ) -> Result<bool, JiraError> {
        let me = self.account_id().await?;
        if me.is_empty() {
            return Ok(false);
        }
        let url = self.url(&format!(
            "/rest/api/3/issue/{key}/comment?orderBy=-created&maxResults=100"
        ));
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let v: serde_json::Value =
            serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        let want = adf_plain(&comment_adf(text));
        Ok(v["comments"].as_array().is_some_and(|list| {
            list.iter().any(|c| {
                c["author"]["accountId"].as_str() == Some(me.as_str())
                    && adf_plain(&c["body"]) == want
                    && created_since(&c["created"], since_ms)
            })
        }))
    }

    /// `GET /rest/api/3/myself`: the account id of these credentials ("" when Jira gives none).
    async fn account_id(&self) -> Result<String, JiraError> {
        let url = self.url("/rest/api/3/myself");
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let me: serde_json::Value =
            serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        Ok(me["accountId"].as_str().unwrap_or("").to_owned())
    }

    /// `GET /rest/api/3/myself`: the account's display name (the connection test).
    pub async fn myself(&self) -> Result<String, JiraError> {
        let url = self.url("/rest/api/3/myself");
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let me: serde_json::Value =
            serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        Ok(me["displayName"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(200)
            .collect())
    }
}

/// The body of `resp`, read chunk by chunk and stopped past `cap` bytes ("response too large", S-F3).
async fn read_capped(mut resp: reqwest::Response, cap: usize) -> Result<Vec<u8>, JiraError> {
    let too_large = || JiraError::TooLarge {
        limit_mib: (cap / (1024 * 1024)) as u64,
    };
    if resp.content_length().is_some_and(|n| n > cap as u64) {
        return Err(too_large());
    }
    let mut body = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if body.len() + chunk.len() > cap {
                    return Err(too_large());
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(body),
            Err(e) => {
                return Err(JiraError::Offline {
                    reason: offline_reason(&e),
                })
            }
        }
    }
}

/// The text of an Atlassian Document as plain text: paragraphs apart by a blank line, a hard break a line break.
/// Compares a posted comment with what was sent (Jira may store the document with other attributes).
pub fn adf_plain(doc: &serde_json::Value) -> String {
    fn walk(v: &serde_json::Value, out: &mut String) {
        match v["type"].as_str() {
            Some("text") => out.push_str(v["text"].as_str().unwrap_or("")),
            Some("hardBreak") => out.push('\n'),
            _ => {
                for (i, c) in v["content"].as_array().into_iter().flatten().enumerate() {
                    if i > 0 && c["type"] == "paragraph" {
                        out.push_str("\n\n");
                    }
                    walk(c, out);
                }
            }
        }
    }
    let mut out = String::new();
    walk(doc, &mut out);
    out.trim().to_owned()
}

/// Why a request did not reach Jira, without the URL's credentials (reqwest's error text holds the URL, which has
/// none — the token is in a header — but only the kind is said).
fn offline_reason(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "no answer in time".into()
    } else if e.is_connect() {
        "the connection failed (offline, or a wrong address)".into()
    } else if e.is_redirect() {
        "it redirected to another place".into()
    } else {
        "the request failed".into()
    }
}

/// Jira's `errorMessages` and `errors` values, joined; at most 500 characters.
fn error_messages(body: &[u8]) -> String {
    let v: serde_json::Value = serde_json::from_slice(body).unwrap_or(serde_json::Value::Null);
    let mut out: Vec<String> = v["errorMessages"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|m| m.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    if let Some(errors) = v["errors"].as_object() {
        out.extend(
            errors
                .iter()
                .filter_map(|(k, m)| m.as_str().map(|m| format!("{k}: {m}"))),
        );
    }
    let text = if out.is_empty() {
        "no reason given".to_owned()
    } else {
        out.join("; ")
    };
    text.chars().take(500).collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchPage {
    #[serde(default)]
    issues: Vec<RawIssue>,
    next_page_token: Option<String>,
    is_last: Option<bool>,
}

#[derive(Deserialize)]
struct RawIssue {
    #[serde(default)]
    key: String,
    #[serde(default)]
    fields: serde_json::Value,
}

impl RawIssue {
    /// The list's fields of the issue (`url` is the caller's).
    fn issue(&self) -> Issue {
        let f = &self.fields;
        Issue {
            key: self.key.chars().take(50).collect(),
            summary: text_of(&f["summary"], 1000),
            status: text_of(&f["status"]["name"], 1000),
            category: text_of(&f["status"]["statusCategory"]["key"], 1000),
            issue_type: text_of(&f["issuetype"]["name"], 200),
            priority: text_of(&f["priority"]["name"], 200),
            updated: text_of(&f["updated"], 64),
            url: String::new(),
        }
    }
}

/// The fields the issue document reads (T-INV-41, WA-24); the comments come from their own endpoint (WA-40).
const ISSUE_FIELDS: &str =
    "summary,status,description,issuetype,priority,assignee,reporter,labels,parent,subtasks,\
issuelinks,attachment,duedate,created,updated";

/// What the settings and the token store make of a site: a client, what is missing or refused, or a site waiting for
/// the user's confirmation (J4).
pub enum Configured {
    Client(Client),
    Missing {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The host only the project's file names, not confirmed yet: no request, no token lookup.
    Unconfirmed(String),
}

/// The client for `site` from the token store, or what is missing. The environment's token is used only for the
/// global file's site (D-111); a site only a project's file names, until confirmed, gets nothing (J4).
pub fn configured(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> Result<Configured, JiraError> {
    if let Some(host) = site.unconfirmed_host() {
        return Ok(Configured::Unconfirmed(host.to_owned()));
    }
    // The credential store is a blocking D-Bus call: not on an async worker as it is (F-M11-Q-02).
    tokio::task::block_in_place(|| configured_blocking(site, secrets))
}

fn configured_blocking(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> Result<Configured, JiraError> {
    let settings = &site.settings;
    let mut missing = Vec::new();
    // A refused value is named as refused (`site.refused`), not again as missing (F-M11-R-08).
    let refused = |key: &str| site.refused.iter().any(|r| r.key == key);
    if settings.url.is_none() && !refused("jira.url") {
        missing.push("jira.url".to_owned());
    }
    if settings.email.is_none() && !refused("jira.email") {
        missing.push("jira.email".to_owned());
    }
    let token = match site
        .host
        .as_deref()
        .map(|h| secrets.token_for(h, site.env_ok))
        .unwrap_or(Ok(None))
    {
        Ok(Some(t)) => Some(t),
        Ok(None) => {
            missing.push("the API token".to_owned());
            None
        }
        Err(reason) => {
            missing.push(format!("the API token ({reason})"));
            None
        }
    };
    match (&settings.url, &settings.email, token) {
        (Some(url), Some(email), Some(token)) if missing.is_empty() => {
            Ok(Configured::Client(client_for(url, email, token)?))
        }
        _ => Ok(Configured::Missing {
            missing,
            refused: site.refused.clone(),
        }),
    }
}

/// The client for the configured site `url`. The E2E build (`test-support`), started with a local fake Jira, sends
/// there instead (D-264); the settings, the site's host and the token lookup stay the configured site's.
fn client_for(url: &str, email: &str, token: Secret) -> Result<Client, JiraError> {
    #[cfg(feature = "test-support")]
    if let Some(fake) = crate::test_support::jira_base() {
        return Client::local_for_tests(fake, email, token);
    }
    Client::new(url, email, token)
}

/// The answers every Jira command shares besides its own success: settings missing or refused, a site waiting for the
/// user's confirmation, a failure (F-M11-A-03). Each command's result enum has these three variants by the same names.
trait JiraAnswer: Sized {
    fn not_configured(missing: Vec<String>, refused: Vec<RefusedSetting>) -> Self;
    fn unconfirmed(host: String) -> Self;
    fn failed(error: JiraError) -> Self;
}

macro_rules! jira_answer {
    ($($answer:ty),* $(,)?) => {$(
        impl JiraAnswer for $answer {
            fn not_configured(missing: Vec<String>, refused: Vec<RefusedSetting>) -> Self {
                Self::NotConfigured { missing, refused }
            }
            fn unconfirmed(host: String) -> Self {
                Self::Unconfirmed { host }
            }
            fn failed(error: JiraError) -> Self {
                Self::Failed {
                    message: error.to_string(),
                    error,
                }
            }
        }
    )*};
}

jira_answer!(
    SearchResult,
    TestResult,
    IssueResult,
    CommentsResult,
    TransitionsResult,
    CommentResult,
);

/// Runs `run` with `site`'s client, or answers why there is none (F-M11-A-03): the one place the commands turn
/// [`configured`] into an answer. A failure `run` returns is answered as [`JiraAnswer::failed`].
async fn with_client<A, F, Fut>(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    run: F,
) -> A
where
    A: JiraAnswer,
    F: FnOnce(Client) -> Fut,
    Fut: std::future::Future<Output = Result<A, JiraError>>,
{
    match configured(site, secrets) {
        Ok(Configured::Client(c)) => run(c).await.unwrap_or_else(A::failed),
        Ok(Configured::Missing { missing, refused }) => A::not_configured(missing, refused),
        Ok(Configured::Unconfirmed(host)) => A::unconfirmed(host),
        Err(e) => A::failed(e),
    }
}

/// Whether `jql` has its own `ORDER BY` clause (outside quoted text: a summary search for "order by" is not one).
fn has_order_by(jql: &str) -> bool {
    let mut outside = String::with_capacity(jql.len());
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for c in jql.chars() {
        match quote {
            Some(q) => {
                if escaped {
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == q {
                    quote = None;
                }
                outside.push(' ');
            }
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                outside.push(' ');
            }
            None => outside.push(c.to_ascii_lowercase()),
        }
    }
    outside
        .split_whitespace()
        .collect::<Vec<_>>()
        .windows(2)
        .any(|w| w == ["order", "by"])
}

/// The user's issues on `site`, with its filters (D-109), or the project's own JQL. Failures are answers, not errors.
pub async fn search_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> SearchResult {
    with_client(site, secrets, |client| async move {
        // A project's own JQL only chooses which issues are listed: the same read-only search, token, site and caps.
        let jql = Client::effective_jql(&site.settings);
        let (issues, truncated) = client.search(&jql).await?;
        Ok(SearchResult::Issues { issues, truncated })
    })
    .await
}

/// The user's issues (`jira_search`, AC-M11-05), with project `project_id`'s filters when given (D-109). Failures are
/// answers, not errors (each is shown as its own state).
#[tauri::command]
pub async fn jira_search(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: Option<String>,
) -> crate::error::AppResult<SearchResult> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(search_with(&site, &secrets).await)
}

/// "Test connection" against `site`.
pub async fn test_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> TestResult {
    with_client(site, secrets, |c| async move {
        Ok(TestResult::Ok {
            display_name: c.myself().await?,
        })
    })
    .await
}

/// "Test connection" (`GET /rest/api/3/myself`): the display name.
#[tauri::command]
pub async fn jira_test(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: Option<String>,
) -> crate::error::AppResult<TestResult> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(test_with(&site, &secrets).await)
}

/// One issue for its document (`jira_issue`, AC-M11-08).
#[tauri::command]
pub async fn jira_issue(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    project_id: Option<String>,
) -> crate::error::AppResult<IssueResult> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(with_client(&site, &secrets, |c| async move {
        Ok(IssueResult::Issue {
            issue: Box::new(c.issue(&key).await?),
        })
    })
    .await)
}

/// What `jira_comments` answers (T-INV-41).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CommentsResult {
    Comments {
        page: CommentsPage,
    },
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The site only the project's file names, waiting for the user's confirmation (J4): nothing was sent.
    Unconfirmed {
        host: String,
    },
    Failed {
        error: JiraError,
        message: String,
    },
}

/// Older comments of issue `key` on `site` ([`jira_comments`]).
pub async fn comments_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    key: &str,
    start_at: u64,
) -> CommentsResult {
    with_client(site, secrets, |c| async move {
        Ok(CommentsResult::Comments {
            page: c.comments(key, start_at).await?,
        })
    })
    .await
}

/// A page of issue `key`'s comments counted from the newest, `start_at` comments in ("Load older comments",
/// `jira_comments`, T-INV-41, WA-24). A read: it changes nothing on Jira.
#[tauri::command]
pub async fn jira_comments(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    start_at: u64,
    project_id: Option<String>,
) -> crate::error::AppResult<CommentsResult> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(comments_with(&site, &secrets, &key, start_at).await)
}

/// The transitions issue `key` offers (`jira_transitions`, AC-M11-09).
#[tauri::command]
pub async fn jira_transitions(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    project_id: Option<String>,
) -> crate::error::AppResult<TransitionsResult> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(with_client(&site, &secrets, |c| async move {
        Ok(TransitionsResult::Transitions {
            transitions: c.transitions(&key).await?,
        })
    })
    .await)
}

/// The data of a `jira.transition` Activity event: the issue, the transition id and the target status's name.
pub fn transition_data(key: &str, id: &str, to: Option<&str>) -> serde_json::Value {
    let mut d = serde_json::Map::new();
    d.insert("key".into(), crate::activity::text(key).into());
    d.insert("transition".into(), crate::activity::text(id).into());
    if let Some(to) = to.filter(|t| !t.is_empty()) {
        d.insert("to".into(), crate::activity::text(to).into());
    }
    d.into()
}

/// Moves issue `key` through transition `id` (`jira_transition`, AC-M11-09); a rejection carries Jira's messages.
/// Sent once, on the user's choice in the menu only, never again after a failure (H5). A transition that moved the
/// issue (also one found after an unclear failure) is recorded in the Activity of `project` (an open project),
/// labelled with `to` (T-M12-01); `to` is also the status the issue is compared with after an unclear failure (WA-26).
#[tauri::command]
pub async fn jira_transition(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    key: String,
    id: String,
    project: Option<String>,
    to: Option<String>,
) -> crate::error::AppResult<TransitionsResult> {
    let site = crate::jira_site::site_for(&registry, project.as_deref())?;
    let result = transition_with(&site, &secrets, &key, &id, to.as_deref()).await;
    if matches!(
        result,
        TransitionsResult::Done | TransitionsResult::MovedAfterFailure { .. }
    ) {
        let activity = activity.inner().clone();
        let roots = registry.roots();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::activity::record_transition(
                &activity,
                |p| roots.iter().find(|(id, _)| id == p).map(|(_, r)| r.clone()),
                project.as_deref(),
                &key,
                &id,
                to.as_deref(),
            )
        })
        .await;
    }
    Ok(result)
}

/// Moves issue `key` on `site` through transition `id` ([`jira_transition`] without the Activity record).
pub async fn transition_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    key: &str,
    id: &str,
    to: Option<&str>,
) -> TransitionsResult {
    with_client(site, secrets, |c| async move {
        Ok(match c.transition(key, id, to).await? {
            TransitionOutcome::Moved => TransitionsResult::Done,
            TransitionOutcome::MovedAfterFailure(e) => TransitionsResult::MovedAfterFailure {
                message: e.to_string(),
            },
            TransitionOutcome::NotMoved { error, status } => TransitionsResult::NotMoved {
                message: error.to_string(),
                status,
            },
            TransitionOutcome::Unknown(e) => TransitionsResult::Unknown {
                message: e.to_string(),
            },
        })
    })
    .await
}

/// What `jira_comment` answers (T-SAFE-04).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum CommentResult {
    Posted,
    /// The request failed after it left, but the comment is on the issue now: posted, not to be sent again.
    FoundAfterFailure {
        message: String,
    },
    /// The request failed after it left and the comment was not found: check the issue before posting again.
    Unknown {
        message: String,
    },
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// The site only the project's file names, waiting for the user's confirmation (J4): nothing was sent.
    Unconfirmed {
        host: String,
    },
    /// Refused or not sent: nothing was posted.
    Failed {
        error: JiraError,
        message: String,
    },
}

/// Posts a comment on issue `key` (`jira_comment`, T-CHG-14, T-SAFE-04): on Jira as the user, after the document's
/// preview and "Publish" only; one POST, never retried. A posted comment (also one found after an unclear failure) is
/// recorded in the Activity of `project_id` (an open project) as `jira.commented {key}` (T-INV-54).
#[tauri::command]
pub async fn jira_comment(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    key: String,
    body: String,
    project_id: Option<String>,
) -> crate::error::AppResult<CommentResult> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    let result = comment_with(&site, &secrets, &key, &body).await;
    if matches!(
        result,
        CommentResult::Posted | CommentResult::FoundAfterFailure { .. }
    ) {
        let activity = activity.inner().clone();
        let roots = registry.roots();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::activity::record_jira_comment(
                &activity,
                |p| roots.iter().find(|(id, _)| id == p).map(|(_, r)| r.clone()),
                project_id.as_deref(),
                &key,
            )
        })
        .await;
    }
    Ok(result)
}

/// Posts a comment on issue `key` on `site` ([`jira_comment`]).
pub async fn comment_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    key: &str,
    body: &str,
) -> CommentResult {
    with_client(site, secrets, |c| async move {
        Ok(match c.comment(key, body).await? {
            CommentOutcome::Posted => CommentResult::Posted,
            CommentOutcome::FoundAfterFailure(e) => CommentResult::FoundAfterFailure {
                message: e.to_string(),
            },
            CommentOutcome::Unknown(e) => CommentResult::Unknown {
                message: e.to_string(),
            },
        })
    })
    .await
}

/// A comment as the issue will show it (`jira_comment_preview`, T-SAFE-04): `text` as [`comment_adf`] sends it, then
/// converted back as the issue's comments are (`adf.rs`). No request.
pub fn comment_preview(text: &str) -> String {
    crate::adf::to_markdown(&comment_adf(text))
}

/// The preview of a comment before it is published (`jira_comment_preview`).
#[tauri::command]
pub fn jira_comment_preview(body: String) -> String {
    comment_preview(&body)
}
