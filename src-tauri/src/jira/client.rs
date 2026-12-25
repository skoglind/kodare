//! The HTTP client: requests, their limits, and the reads and writes of the REST API.

use std::time::Duration;

use serde::Deserialize;

use super::{
    adf_plain, check_issue_key, comment_adf, issue_links, issue_ref, parse_comment_page, text_of,
    valid_issue_key, Attachment, CommentOutcome, CommentsPage, Issue, IssueDetail, JiraError,
    Transition, TransitionOutcome, MAX_COMMENTS, MAX_LIST,
};
use crate::secrets::Secret;

pub const MAX_ISSUES: usize = 500;
const PAGE: usize = 100;
const TIMEOUT: Duration = Duration::from_secs(15);
/// In seconds: a `Retry-After` up to this long is waited for once, by reads only; a longer one is
/// reported.
const RETRY_WAIT_MAX: u64 = 30;
/// Of an answer; a longer one fails as "response too large".
pub const MAX_RESPONSE: usize = 8 * 1024 * 1024;

/// After a 429: reads may be sent again, writes never (no duplicate comment).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Retry {
    AfterRateLimit,
    Never,
}

/// `maybe_applied`: the request left and the answer did not come back, so Jira may have done it.
struct Failure {
    error: JiraError,
    maybe_applied: bool,
}

impl From<Failure> for JiraError {
    fn from(f: Failure) -> Self {
        f.error
    }
}

/// Jira's own limit is 32 767 characters.
pub const MAX_COMMENT: usize = 32_000;

/// The base URL has no trailing `/`.
pub struct Client {
    http: reqwest::Client,
    base: reqwest::Url,
    email: String,
    token: Secret,
}

impl Client {
    /// `url` is `https://`, validated by the settings reader.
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

    /// Refuses any address but `http://127.0.0.1:<port>`. Only with the `test-support` feature:
    /// never in a release.
    #[cfg(feature = "test-support")]
    pub fn local_for_tests(url: &str, email: &str, token: Secret) -> Result<Self, JiraError> {
        Self::local_for_tests_with_timeout(url, email, token, TIMEOUT)
    }

    /// For a server that never answers.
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
        // The same scheme, host and port only: credentials never go to another host.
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

    /// Answers the body of a 2xx. A read waits once on a short `Retry-After`; a write is sent once,
    /// whatever comes back.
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
                    // A failed connection sent nothing; a timeout or a broken answer may have been
                    // acted on.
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
        unreachable!("the second attempt always returns")
    }

    /// The user's open issues.
    pub const DEFAULT_JQL: &str =
        "assignee = currentUser() AND statusCategory in (\"To Do\", \"In Progress\") \
                                   ORDER BY updated DESC";

    /// The project's own JQL, with `ORDER BY updated DESC` added when it orders nothing, or
    /// [`Client::DEFAULT_JQL`].
    pub fn effective_jql(settings: &crate::settings::JiraSettings) -> String {
        match settings
            .jql
            .as_deref()
            .map(str::trim)
            .filter(|q| !q.is_empty())
        {
            Some(own) if has_order_by(own) => own.to_owned(),
            Some(own) => format!("{own} ORDER BY updated DESC"),
            None => Self::DEFAULT_JQL.to_owned(),
        }
    }

    /// The issues, and whether there are more than [`MAX_ISSUES`].
    pub async fn search(&self, jql: &str) -> Result<(Vec<Issue>, bool), JiraError> {
        let mut issues = Vec::new();
        let mut token: Option<String> = None;
        // A server may keep sending empty pages with a token.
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

    /// In the browser; `key` is validated already.
    fn browse(&self, key: &str) -> String {
        let mut browse = self.base.clone();
        browse.set_path(&format!(
            "{}/browse/{key}",
            self.base.path().trim_end_matches('/')
        ));
        browse.set_query(None);
        browse.to_string()
    }

    /// "" for another scheme, host or port: an attachment link never sends the user elsewhere.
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

    /// With its newest comments; when those cannot be read the issue is shown without them.
    pub async fn issue(&self, key: &str) -> Result<IssueDetail, JiraError> {
        check_issue_key(key)?;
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

    /// A page counted from the newest comment (`start_at` 0), oldest first within the page.
    pub async fn comments(&self, key: &str, start_at: u64) -> Result<CommentsPage, JiraError> {
        check_issue_key(key)?;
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

    /// What the workflow offers now.
    pub async fn transitions(&self, key: &str) -> Result<Vec<Transition>, JiraError> {
        check_issue_key(key)?;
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
                        // Fields the screen requires and Kodare cannot fill.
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

    /// Sent exactly once. When no answer came back the issue's status is read again and compared
    /// with `to`, the target status's name; without `to`, or when the read fails, the outcome is
    /// unknown. An error is a refusal: the issue did not move.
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
            return Err(JiraError::Invalid {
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

    /// The status's name; "" when Jira gives none.
    async fn status_of(&self, key: &str) -> Result<String, JiraError> {
        let url = self.url(&format!("/rest/api/3/issue/{key}?fields=status"));
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        let raw: RawIssue = serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)?;
        Ok(raw.issue().status)
    }

    /// Posts `text` as plain paragraphs, exactly once. When no answer came back the comments are
    /// read again: the same text by this user means it is posted, else the outcome is unknown. An
    /// error is a refusal: nothing was posted.
    pub async fn comment(&self, key: &str, text: &str) -> Result<CommentOutcome, JiraError> {
        let bad = |message: &str| JiraError::Invalid {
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
        // Only a comment created after this moment can be the one sent.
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

    /// `text` by this account, created at `since_ms` (milliseconds since the epoch) or later, less
    /// the clock skew: an older identical comment, such as an earlier "LGTM", is not this one. A
    /// comment without a readable `created` does not count.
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
                    && crate::iso_time::created_since(&c["created"], since_ms)
            })
        }))
    }

    async fn me(&self) -> Result<serde_json::Value, JiraError> {
        let url = self.url("/rest/api/3/myself");
        let answer = self
            .send(|| self.http.get(&url), Retry::AfterRateLimit)
            .await?;
        serde_json::from_slice(&answer).map_err(|_| JiraError::BadAnswer)
    }

    /// "" when Jira gives none.
    async fn account_id(&self) -> Result<String, JiraError> {
        Ok(self.me().await?["accountId"]
            .as_str()
            .unwrap_or("")
            .to_owned())
    }

    /// The account's display name, for the connection test.
    pub async fn myself(&self) -> Result<String, JiraError> {
        Ok(self.me().await?["displayName"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(200)
            .collect())
    }
}

/// Stops past `cap` bytes.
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

/// Says only the kind: reqwest's own text holds the URL.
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
    /// `url` is the caller's.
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

/// The comments come from their own endpoint.
const ISSUE_FIELDS: &str =
    "summary,status,description,issuetype,priority,assignee,reporter,labels,parent,subtasks,\
issuelinks,attachment,duedate,created,updated";

/// Outside quoted text: a summary search for "order by" is not one.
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
