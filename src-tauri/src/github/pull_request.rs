//! One pull request for its document, with its checks, commits and changed files.

use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use super::{
    cut, github_url, remote_matches_via, run_json, ssh_lookup, text, valid_node_id, valid_repo,
    GhError, MAX_BODY, MAX_LINE,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub author: String,
    /// Markdown as written; the frontend sanitizes it.
    pub body: String,
    pub created_at: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub author: String,
    /// "APPROVED", "CHANGES_REQUESTED", "COMMENTED", … (verbatim).
    pub state: String,
    pub body: String,
    pub submitted_at: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    /// The GraphQL id.
    pub id: String,
    pub resolved: bool,
    /// The code changed since: the line may have moved.
    pub outdated: bool,
    /// `/`-separated, relative to the repository.
    pub path: String,
    /// In the current version, else the original line.
    pub line: Option<u64>,
    /// The hunk the first comment was made on.
    pub diff_hunk: String,
    pub comments: Vec<Comment>,
    /// On GitHub; `comments` holds the first 100.
    pub total_comments: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub body: String,
    pub url: Option<String>,
    pub state: String,
    pub draft: bool,
    pub author: String,
    pub head_ref: String,
    pub base_ref: String,
    /// `https://github.com/owner/name.git`.
    pub clone_url: String,
    /// `git@github.com:owner/name.git`.
    pub ssh_url: String,
    /// The project has a remote on this repository: thread paths open its files.
    pub in_project: bool,
    pub reviews: Vec<Review>,
    /// Not on a line.
    pub comments: Vec<Comment>,
    pub threads: Vec<Thread>,
    /// On GitHub; the lists hold the first [`MAX_PAGE`].
    pub total_reviews: u64,
    pub total_comments: u64,
    pub total_threads: u64,
    /// The GraphQL node id, a comment's subject; empty when GitHub gave no usable one.
    pub id: String,
    /// "APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED" (verbatim); None when no review is
    /// required.
    pub review_decision: Option<String>,
    /// "MERGEABLE", "CONFLICTING", "UNKNOWN" (verbatim; GitHub computes it in the background).
    pub mergeable: String,
    /// Of the head commit.
    pub checks: Option<Checks>,
    /// Oldest first, the first [`MAX_PAGE`].
    pub commits: Vec<PrCommit>,
    pub total_commits: u64,
    /// The first [`MAX_PAGE`]; empty when `files_error` says why.
    pub files: Vec<PrFile>,
    /// On GitHub, as the added and removed lines.
    pub total_files: u64,
    pub additions: u64,
    pub deletions: u64,
    pub files_error: Option<String>,
}

/// Of a pull request's head commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checks {
    /// The first [`MAX_PAGE`].
    pub checks: Vec<Check>,
    pub total: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Passed,
    Failed,
    /// Not ended yet: queued, in progress, waiting or pending.
    Running,
    /// Neither passed nor failed: skipped, neutral or stale.
    Skipped,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub state: CheckState,
    /// GitHub's own word: "FAILURE", "TIMED_OUT", "IN_PROGRESS", … (verbatim).
    pub outcome: String,
    /// Only on github.com.
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCommit {
    /// The full hash.
    pub oid: String,
    pub headline: String,
    /// The GitHub login, else the name Git has.
    pub author: String,
}

/// From `pulls/{n}/files`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrFile {
    /// `/`-separated, relative to the repository.
    pub path: String,
    /// Before a rename or copy.
    pub previous_path: Option<String>,
    /// "added", "removed", "modified", "renamed", "copied", "changed", "unchanged" (verbatim).
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    /// None for a binary or a too large change.
    pub patch: Option<String>,
    /// At [`MAX_BODY`] characters.
    pub patch_cut: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PullRequestResult {
    PullRequest(Box<PullRequest>),
    GhMissing,
    NotLoggedIn,
    NotFound,
}

/// GitHub's page maximum; the rest is counted, not fetched.
pub const MAX_PAGE: usize = 100;

const PR_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){\
pullRequest(number:$number){id number title body url state isDraft author{login} headRefName baseRefName \
reviewDecision mergeable changedFiles additions deletions \
lastCommit:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount pageInfo{hasNextPage} \
nodes{__typename ... on CheckRun{name status conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}} \
commits(first:100){totalCount pageInfo{hasNextPage} nodes{commit{oid messageHeadline \
author{name user{login}}}}} \
reviews(first:100){totalCount pageInfo{hasNextPage} nodes{author{login} state body submittedAt url}} \
comments(first:100){totalCount pageInfo{hasNextPage} nodes{author{login} body createdAt url}} \
reviewThreads(first:100){totalCount pageInfo{hasNextPage} nodes{id isResolved isOutdated path line originalLine \
comments(first:100){totalCount pageInfo{hasNextPage} nodes{author{login} body createdAt url diffHunk}}}}}}}";

fn comment(c: &Value) -> Comment {
    Comment {
        author: text(c, &["author", "login"], MAX_LINE),
        body: text(c, &["body"], MAX_BODY),
        created_at: text(c, &["createdAt"], 64),
        url: github_url(&text(c, &["url"], 2000)),
    }
}

pub(super) fn nodes<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    v[key]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_PAGE)
}

/// `totalCount`, at least the nodes given, and one more when `hasNextPage` is set but no count
/// came.
fn total(v: &Value, key: &str) -> u64 {
    let shown = v[key]["nodes"].as_array().map_or(0, Vec::len) as u64;
    let more = v[key]["pageInfo"]["hasNextPage"].as_bool() == Some(true);
    match v[key]["totalCount"].as_u64() {
        Some(n) => n.max(shown + u64::from(more)),
        None => shown + u64::from(more),
    }
}

/// None: no such pull request.
pub fn parse_pr(v: &Value, repo: &str, in_project: bool) -> Option<PullRequest> {
    let pr = &v["data"]["repository"]["pullRequest"];
    let number = pr["number"].as_u64()?;
    Some(PullRequest {
        repo: repo.to_owned(),
        number,
        title: text(pr, &["title"], MAX_LINE),
        body: text(pr, &["body"], MAX_BODY),
        url: github_url(&text(pr, &["url"], 2000)),
        state: text(pr, &["state"], 32),
        draft: pr["isDraft"].as_bool().unwrap_or(false),
        author: text(pr, &["author", "login"], MAX_LINE),
        head_ref: text(pr, &["headRefName"], MAX_LINE),
        base_ref: text(pr, &["baseRefName"], MAX_LINE),
        clone_url: format!("https://github.com/{repo}.git"),
        ssh_url: format!("git@github.com:{repo}.git"),
        in_project,
        reviews: nodes(pr, "reviews")
            .map(|r| Review {
                author: text(r, &["author", "login"], MAX_LINE),
                state: text(r, &["state"], 32),
                body: text(r, &["body"], MAX_BODY),
                submitted_at: text(r, &["submittedAt"], 64),
                url: github_url(&text(r, &["url"], 2000)),
            })
            .collect(),
        comments: nodes(pr, "comments").map(comment).collect(),
        threads: nodes(pr, "reviewThreads")
            .filter_map(|t| {
                let id = text(t, &["id"], 200);
                valid_node_id(&id).then(|| Thread {
                    id,
                    resolved: t["isResolved"].as_bool().unwrap_or(false),
                    outdated: t["isOutdated"].as_bool().unwrap_or(false),
                    path: text(t, &["path"], MAX_LINE),
                    line: t["line"].as_u64().or_else(|| t["originalLine"].as_u64()),
                    diff_hunk: nodes(t, "comments")
                        .next()
                        .map(|c| text(c, &["diffHunk"], MAX_BODY))
                        .unwrap_or_default(),
                    comments: nodes(t, "comments").map(comment).collect(),
                    total_comments: total(t, "comments"),
                })
            })
            .collect(),
        total_reviews: total(pr, "reviews"),
        total_comments: total(pr, "comments"),
        total_threads: total(pr, "reviewThreads"),
        id: Some(text(pr, &["id"], 200))
            .filter(|id| valid_node_id(id))
            .unwrap_or_default(),
        review_decision: Some(text(pr, &["reviewDecision"], 32)).filter(|d| !d.is_empty()),
        mergeable: text(pr, &["mergeable"], 32),
        checks: parse_checks(&pr["lastCommit"]["nodes"][0]["commit"]["statusCheckRollup"]),
        commits: nodes(pr, "commits")
            .filter_map(|n| {
                let c = &n["commit"];
                let oid = text(c, &["oid"], 64);
                let login = text(c, &["author", "user", "login"], MAX_LINE);
                valid_oid(&oid).then(|| PrCommit {
                    oid,
                    headline: text(c, &["messageHeadline"], MAX_LINE),
                    author: if login.is_empty() {
                        text(c, &["author", "name"], MAX_LINE)
                    } else {
                        login
                    },
                })
            })
            .collect(),
        total_commits: total(pr, "commits"),
        files: Vec::new(),
        total_files: pr["changedFiles"].as_u64().unwrap_or(0),
        additions: pr["additions"].as_u64().unwrap_or(0),
        deletions: pr["deletions"].as_u64().unwrap_or(0),
        files_error: None,
    })
}

/// 40 (SHA-1) or 64 (SHA-256) hexadecimal digits.
pub fn valid_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A check run (`kind` "CheckRun") by its `status` and `conclusion`, a commit status
/// ("StatusContext") by its state in `status`.
pub fn check_state(kind: &str, status: &str, conclusion: &str) -> CheckState {
    match kind {
        "CheckRun" if status != "COMPLETED" => match status {
            "QUEUED" | "IN_PROGRESS" | "WAITING" | "PENDING" | "REQUESTED" => CheckState::Running,
            _ => CheckState::Unknown,
        },
        "CheckRun" => match conclusion {
            "SUCCESS" => CheckState::Passed,
            "FAILURE" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => {
                CheckState::Failed
            }
            "NEUTRAL" | "SKIPPED" | "STALE" => CheckState::Skipped,
            _ => CheckState::Unknown,
        },
        "StatusContext" => match status {
            "SUCCESS" => CheckState::Passed,
            "FAILURE" | "ERROR" => CheckState::Failed,
            "PENDING" | "EXPECTED" => CheckState::Running,
            _ => CheckState::Unknown,
        },
        _ => CheckState::Unknown,
    }
}

/// None: no checks.
pub fn parse_checks(rollup: &Value) -> Option<Checks> {
    if !rollup.is_object() {
        return None;
    }
    let checks = nodes(rollup, "contexts")
        .filter_map(|c| {
            let kind = c["__typename"].as_str()?;
            let (name, status, conclusion, url) = if kind == "StatusContext" {
                (
                    text(c, &["context"], MAX_LINE),
                    text(c, &["state"], 32),
                    String::new(),
                    text(c, &["targetUrl"], 2000),
                )
            } else {
                (
                    text(c, &["name"], MAX_LINE),
                    text(c, &["status"], 32),
                    text(c, &["conclusion"], 32),
                    text(c, &["detailsUrl"], 2000),
                )
            };
            let state = check_state(kind, &status, &conclusion);
            Some(Check {
                name,
                state,
                outcome: if conclusion.is_empty() {
                    status
                } else {
                    conclusion
                },
                url: github_url(&url),
            })
        })
        .collect();
    Some(Checks {
        checks,
        total: total(rollup, "contexts"),
    })
}

/// `gh api repos/{repo}/pulls/{n}/files`.
pub fn parse_files(v: &Value) -> Vec<PrFile> {
    v.as_array()
        .map(|a| {
            a.iter()
                .take(MAX_PAGE)
                .filter_map(|f| {
                    let path = text(f, &["filename"], MAX_LINE);
                    if path.is_empty() {
                        return None;
                    }
                    let patch = f["patch"].as_str();
                    Some(PrFile {
                        path,
                        previous_path: Some(text(f, &["previous_filename"], MAX_LINE))
                            .filter(|p| !p.is_empty()),
                        status: text(f, &["status"], 32),
                        additions: f["additions"].as_u64().unwrap_or(0),
                        deletions: f["deletions"].as_u64().unwrap_or(0),
                        patch: patch.map(|p| cut(p, MAX_BODY)),
                        patch_cut: patch.is_some_and(|p| p.chars().nth(MAX_BODY).is_some()),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `root` (a project) decides `in_project`.
pub fn pull_request_using(
    gh: Option<&Path>,
    repo: &str,
    number: u64,
    root: Option<&Path>,
) -> Result<PullRequestResult, String> {
    if !valid_repo(repo) {
        return Err(format!("\"{repo}\" is not a GitHub repository name"));
    }
    let Some(gh) = gh else {
        return Ok(PullRequestResult::GhMissing);
    };
    let (owner, name) = repo.split_once('/').expect("checked");
    let query = format!("query={PR_QUERY}");
    let owner = format!("owner={owner}");
    let name = format!("name={name}");
    let number_arg = format!("number={number}");
    let answer = run_json(
        gh,
        &[
            "api",
            "graphql",
            "-f",
            &query,
            "-f",
            &owner,
            "-f",
            &name,
            "-F",
            &number_arg,
        ],
    );
    let v = match answer {
        Ok(v) => v,
        Err(GhError::Missing) => return Ok(PullRequestResult::GhMissing),
        Err(GhError::NotLoggedIn) => return Ok(PullRequestResult::NotLoggedIn),
        // GraphQL reports a missing repository or pull request as an error.
        Err(GhError::Failed(m) | GhError::Refused(m)) if m.contains("Could not resolve") => {
            return Ok(PullRequestResult::NotFound)
        }
        Err(e @ GhError::RateLimited) => return Err(e.message()),
        Err(GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m)) => return Err(m),
    };
    let in_project =
        root.is_some_and(|r| remote_matches_via(&crate::git::remote_urls(r), repo, &ssh_lookup()));
    let Some(mut pr) = parse_pr(&v, repo, in_project) else {
        return Ok(PullRequestResult::NotFound);
    };
    // A second read, whose failure leaves the rest of the document.
    let path = format!("repos/{repo}/pulls/{number}/files?per_page={MAX_PAGE}");
    match run_json(gh, &["api", &path]) {
        Ok(v) => {
            pr.files = parse_files(&v);
            pr.total_files = pr.total_files.max(pr.files.len() as u64);
        }
        Err(e) => pr.files_error = Some(e.message()),
    }
    Ok(PullRequestResult::PullRequest(Box::new(pr)))
}
