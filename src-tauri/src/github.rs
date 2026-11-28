//! GitHub through the user's own `gh` CLI (T-CHG-13, D-098): for the Workspace widget, review requests, mentions, the
//! user's open pull requests and unread notifications of the project's own github.com repositories only (H9, D-145); one pull request's title, description, reviews, comments and review
//! threads for its document; a reply to a thread and resolving / unresolving one.
//!
//! Kodare holds no GitHub token: `gh` is found on `PATH` (absolute entries only) and uses its own login. It runs from
//! an argument vector (no shell) in the home folder (no repository context), with prompts, colour and the update
//! check off. Every value from GitHub is data: text is capped and shown escaped / sanitized by the frontend. Owner,
//! repository, number and thread ids are checked before they reach `gh`; user text goes as a raw field (`-f`, never
//! `-F`, which would read `@file`).
//!
//! A reply or a (un)resolve is one `gh` run, never repeated by Kodare (T-SAFE-04): when it ends without a clear
//! answer (a timeout, a server error), the thread is read again to see whether it was done; else the outcome is
//! "unknown". Lists that GitHub pages are fetched once (the first 100; the widget's first 50) with their total, so
//! the document and the widget can say "N of M" (S-F1).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::proc::{self, ProcError, Spec};

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
/// Characters kept of a body (description, comment, review).
pub const MAX_BODY: usize = 65_536;
/// Characters kept of a title, name or path.
const MAX_LINE: usize = 1_000;
/// Items listed per group.
pub const MAX_ITEMS: usize = 50;
/// Characters a reply may have (GitHub's own limit is 65 536).
pub const MAX_REPLY: usize = 65_536;

/// `gh` on `PATH`, absolute entries only (a relative entry would run a program the project brings).
pub fn find_gh() -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("gh"))
        .find(|p| {
            std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}

/// Why GitHub could not be asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GhError {
    Missing,
    NotLoggedIn,
    /// `gh` ran and failed with this message; whether GitHub got a request is not clear.
    Failed(String),
    /// Nothing was done: `gh` could not be started, or GitHub answered with GraphQL `errors` (RV-11).
    Refused(String),
    /// `gh` was stopped (timeout, too much output): a write may or may not have been made.
    Interrupted(String),
}

impl GhError {
    fn message(self) -> String {
        match self {
            GhError::Missing => "the GitHub CLI (gh) was not found".to_owned(),
            GhError::NotLoggedIn => "gh is not logged in (run gh auth login)".to_owned(),
            GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m) => m,
        }
    }
}

fn run_for(gh: &Path, args: &[&OsStr], timeout: Duration) -> Result<proc::Output, GhError> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let cwd = home.as_deref().unwrap_or(Path::new("/"));
    let out = proc::run(&Spec {
        program: gh.as_os_str(),
        args: args.to_vec(),
        cwd,
        env: vec![
            ("GH_PROMPT_DISABLED", "1"),
            ("GH_NO_UPDATE_NOTIFIER", "1"),
            ("GH_SPINNER_DISABLED", "1"),
            ("NO_COLOR", "1"),
            ("CLICOLOR", "0"),
            ("GH_PAGER", "cat"),
            ("PAGER", "cat"),
        ],
        // A repository named by the environment would change what `gh` reads.
        env_remove: vec!["GH_REPO"],
        timeout,
        max_stdout: MAX_OUTPUT,
    })
    .map_err(|e| match e {
        ProcError::NotFound(_) => GhError::Missing,
        ProcError::Io(..) => GhError::Refused(e.to_string()),
        ProcError::Timeout(..) | ProcError::OutputTooLarge(_) => {
            GhError::Interrupted(e.to_string())
        }
    })?;
    if out.success() {
        return Ok(out);
    }
    // `gh` exits 4 when it needs `gh auth login`.
    if out.code == Some(4) || out.stderr_line().contains("gh auth login") {
        return Err(GhError::NotLoggedIn);
    }
    // GitHub answered, and with GraphQL errors: it refused (`gh api graphql` exits 1 and prints the answer).
    if let Some(message) = serde_json::from_slice::<Value>(&out.stdout)
        .ok()
        .and_then(|v| v["errors"].as_array()?.first().cloned())
        .map(|e| {
            cut(
                e["message"].as_str().unwrap_or("GitHub refused it"),
                MAX_LINE,
            )
        })
    {
        return Err(GhError::Refused(message));
    }
    let line = out.stderr_line();
    Err(GhError::Failed(if line.is_empty() {
        format!("gh exited with code {:?}", out.code)
    } else {
        format!("gh: {line}")
    }))
}

fn run_json(gh: &Path, args: &[&str]) -> Result<Value, GhError> {
    run_json_for(gh, args, TIMEOUT)
}

fn run_json_for(gh: &Path, args: &[&str], timeout: Duration) -> Result<Value, GhError> {
    let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    let out = run_for(gh, &args, timeout)?;
    serde_json::from_slice(&out.stdout)
        .map_err(|_| GhError::Failed("gh did not answer with JSON".to_owned()))
}

fn cut(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn text(v: &Value, path: &[&str], max: usize) -> String {
    let mut at = v;
    for k in path {
        at = &at[*k];
    }
    at.as_str().map(|s| cut(s, max)).unwrap_or_default()
}

/// A pull request or issue in a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrItem {
    /// `owner/name`.
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub url: String,
    pub author: String,
    pub draft: bool,
    /// ISO 8601 as GitHub gives it.
    pub updated_at: String,
    /// A pull request (opens its document); else an issue (opens on github.com).
    pub pull_request: bool,
}

/// An unread notification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub repo: String,
    pub title: String,
    /// "PullRequest", "Issue", "Release", … (verbatim).
    pub subject_type: String,
    /// "review_requested", "mention", "comment", … (verbatim).
    pub reason: String,
    pub updated_at: String,
    /// The pull request's number when the subject is one (opens its document).
    pub pr_number: Option<u64>,
    /// The page on github.com (only `https://github.com/` addresses).
    pub url: Option<String>,
}

/// The Workspace widget's data for one project (H9, D-131, D-145): only the project's own GitHub repositories.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum GithubInbox {
    Items {
        /// The repositories asked (`owner/name`, from the project's remotes, `origin` first).
        repos: Vec<String>,
        /// Open pull requests that wait for the user's review.
        review_requests: Vec<PrItem>,
        /// How many GitHub has (more than `review_requests` when not all were fetched, REQ-GH-04).
        total_review_requests: u64,
        /// Open issues and pull requests that mention the user (not those already listed above or in `mine`).
        mentions: Vec<PrItem>,
        total_mentions: u64,
        /// The user's own open pull requests.
        mine: Vec<PrItem>,
        total_mine: u64,
        /// Unread notifications of these repositories: review requests, then mentions, then the rest.
        notifications: Vec<Notification>,
        /// GitHub may have more unread notifications than were fetched (it gives no count).
        more_notifications: bool,
    },
    /// The project has no remote on github.com: nothing is shown (no global feed, H9).
    NoRepository,
    GhMissing,
    NotLoggedIn,
}

/// `owner/name` with GitHub's characters only.
pub fn valid_repo(repo: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty()
            && p.len() <= 100
            && p != "."
            && p != ".."
            && !p.starts_with('-')
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    matches!(repo.split_once('/'), Some((o, n)) if part(o) && part(n))
}

/// A GraphQL node id (letters, digits, `_`, `-`, `=`).
pub fn valid_node_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '='))
}

/// Only `https://github.com/…` addresses are passed on as links.
fn github_url(s: &str) -> Option<String> {
    (s.starts_with("https://github.com/") && !s.chars().any(char::is_control) && s.len() <= 2000)
        .then(|| s.to_owned())
}

/// The github.com repository (`owner/name`) a Git remote URL points to: `https://`, `http://`, `git://` and `ssh://`
/// forms (a user, password or port in it is ignored) and the scp form `[user@]github.com:owner/name`, `.git` and a
/// trailing `/` optional. None for another host (GitHub Enterprise included, D-145) or a path that is no repository.
pub fn github_repo_of(url: &str) -> Option<String> {
    let url = url.trim();
    let (authority, path) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let scheme = scheme.to_ascii_lowercase();
            if !matches!(
                scheme.as_str(),
                "https" | "http" | "ssh" | "git" | "git+ssh" | "ssh+git"
            ) {
                return None;
            }
            let (authority, path) = rest.split_once('/')?;
            let host = authority.rsplit('@').next()?;
            (host.split(':').next()?, path)
        }
        None => {
            // scp form: no slash before the colon.
            let (authority, path) = url.split_once(':')?;
            if authority.contains('/') {
                return None;
            }
            (authority.rsplit('@').next()?, path)
        }
    };
    let host = authority.to_ascii_lowercase();
    if !matches!(
        host.as_str(),
        "github.com" | "www.github.com" | "ssh.github.com"
    ) {
        return None;
    }
    let path = path.trim_start_matches('/').trim_end_matches('/');
    let repo = path.strip_suffix(".git").unwrap_or(path);
    valid_repo(repo).then(|| repo.to_owned())
}

/// Repositories asked for one project (search qualifiers, notification lists).
pub const MAX_REPOS: usize = 5;

/// The project's github.com repositories from its remotes (name, URL): `origin`'s first, then the others in Git's
/// order, each once (GitHub's names are case-insensitive), at most [`MAX_REPOS`].
pub fn project_repos(remotes: &[(String, String)]) -> Vec<String> {
    let mut ordered: Vec<&(String, String)> = remotes.iter().collect();
    ordered.sort_by_key(|(name, _)| name != "origin");
    let mut repos: Vec<String> = Vec::new();
    for (_, url) in ordered {
        if let Some(repo) = github_repo_of(url) {
            if !repos.iter().any(|r| r.eq_ignore_ascii_case(&repo)) {
                repos.push(repo);
            }
        }
    }
    repos.truncate(MAX_REPOS);
    repos
}

/// `owner/name` out of a REST `repository_url` (`https://api.github.com/repos/owner/name`).
fn repo_of_api(url: &str) -> String {
    url.strip_prefix("https://api.github.com/repos/")
        .map(str::to_owned)
        .unwrap_or_default()
}

/// Parses a REST search (`gh api search/issues`): its items (at most [`MAX_ITEMS`]) and how many GitHub has.
pub fn parse_search(v: &Value) -> (Vec<PrItem>, u64) {
    let all = v["items"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let items: Vec<PrItem> = all
        .iter()
        .take(MAX_ITEMS)
        .filter_map(|p| {
            let repo = repo_of_api(&text(p, &["repository_url"], MAX_LINE));
            let number = p["number"].as_u64()?;
            valid_repo(&repo).then(|| PrItem {
                repo,
                number,
                title: text(p, &["title"], MAX_LINE),
                url: github_url(&text(p, &["html_url"], 2000)).unwrap_or_default(),
                author: text(p, &["user", "login"], MAX_LINE),
                draft: p["draft"].as_bool().unwrap_or(false),
                updated_at: text(p, &["updated_at"], 64),
                pull_request: p["pull_request"].is_object(),
            })
        })
        .collect();
    let total = v["total_count"].as_u64().unwrap_or(0).max(all.len() as u64);
    (items, total)
}

/// Parses `gh api notifications` (REST). A pull request's or issue's API address becomes its github.com page.
pub fn parse_notifications(v: &Value) -> Vec<Notification> {
    v.as_array()
        .map(|a| {
            a.iter()
                .take(MAX_ITEMS)
                .filter_map(|n| {
                    let repo = text(n, &["repository", "full_name"], MAX_LINE);
                    if !valid_repo(&repo) {
                        return None;
                    }
                    let subject_type = text(n, &["subject", "type"], 64);
                    let api = text(n, &["subject", "url"], 2000);
                    let prefix = format!("https://api.github.com/repos/{repo}/");
                    let tail = api.strip_prefix(&prefix);
                    let pr_number = tail
                        .and_then(|t| t.strip_prefix("pulls/"))
                        .and_then(|t| t.parse::<u64>().ok());
                    let url = match tail {
                        Some(t) if t.starts_with("pulls/") => {
                            pr_number.map(|n| format!("https://github.com/{repo}/pull/{n}"))
                        }
                        Some(t) if t.starts_with("issues/") => t["issues/".len()..]
                            .parse::<u64>()
                            .ok()
                            .map(|n| format!("https://github.com/{repo}/issues/{n}")),
                        _ => Some(format!("https://github.com/{repo}")),
                    };
                    Some(Notification {
                        repo,
                        title: text(n, &["subject", "title"], MAX_LINE),
                        subject_type,
                        reason: text(n, &["reason"], 64),
                        updated_at: text(n, &["updated_at"], 64),
                        pr_number,
                        url,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Where a notification's reason comes in the list: review requests, mentions, the user's own, the rest.
fn reason_rank(reason: &str) -> u8 {
    match reason {
        "review_requested" => 0,
        "mention" | "team_mention" => 1,
        "author" => 2,
        _ => 3,
    }
}

/// Orders notifications by reason (review requests, mentions, the user's own, the rest), the newest first within one.
pub fn order_notifications(list: &mut [Notification]) {
    list.sort_by(|a, b| {
        reason_rank(&a.reason)
            .cmp(&reason_rank(&b.reason))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
}

/// One REST search for the open items matching `qualifiers` in `repos`, the most recently updated first.
fn search(gh: &Path, qualifiers: &str, repos: &[String]) -> Result<(Vec<PrItem>, u64), GhError> {
    let scope: Vec<String> = repos.iter().map(|r| format!("repo:{r}")).collect();
    let q = format!("q=is:open {qualifiers} {}", scope.join(" "));
    let per_page = format!("per_page={MAX_ITEMS}");
    let v = run_json(
        gh,
        &[
            "api",
            "--method",
            "GET",
            "search/issues",
            "-f",
            &q,
            "-f",
            "sort=updated",
            "-f",
            "order=desc",
            "-f",
            &per_page,
        ],
    )?;
    Ok(parse_search(&v))
}

/// The widget's lists for a project whose github.com repositories are `repos` (H9): nothing global, and without a
/// repository nothing is asked at all.
pub fn inbox_using(gh: Option<&Path>, repos: &[String]) -> Result<GithubInbox, String> {
    let repos: Vec<String> = repos
        .iter()
        .filter(|r| valid_repo(r))
        .take(MAX_REPOS)
        .cloned()
        .collect();
    if repos.is_empty() {
        return Ok(GithubInbox::NoRepository);
    }
    let Some(gh) = gh else {
        return Ok(GithubInbox::GhMissing);
    };
    let ours = |repo: &str| repos.iter().any(|r| r.eq_ignore_ascii_case(repo));
    // The search is scoped to `repos`; anything else GitHub might send is not shown either.
    let search = |qualifiers: &str| {
        search(gh, qualifiers, &repos).map(|(items, total)| {
            let items: Vec<PrItem> = items.into_iter().filter(|p| ours(&p.repo)).collect();
            (items, total)
        })
    };
    let answer = (|| {
        let (review_requests, total_review_requests) = search("is:pr review-requested:@me")?;
        let (mine, total_mine) = search("is:pr author:@me")?;
        let (mentions, total_mentions) = search("mentions:@me")?;
        // A mention already listed as a review request or as the user's own is not listed twice.
        let listed = |p: &PrItem| {
            review_requests
                .iter()
                .chain(&mine)
                .any(|q| q.number == p.number && q.repo.eq_ignore_ascii_case(&p.repo))
        };
        let before = mentions.len();
        let mentions: Vec<PrItem> = mentions.into_iter().filter(|p| !listed(p)).collect();
        let total_mentions = total_mentions.saturating_sub((before - mentions.len()) as u64);
        let mut notifications = Vec::new();
        let mut more_notifications = false;
        for repo in &repos {
            let path = format!("repos/{repo}/notifications?per_page={MAX_ITEMS}");
            let v = run_json(gh, &["api", &path])?;
            more_notifications |= v.as_array().map_or(0, Vec::len) >= MAX_ITEMS;
            notifications.extend(
                parse_notifications(&v)
                    .into_iter()
                    .filter(|n| ours(&n.repo)),
            );
        }
        order_notifications(&mut notifications);
        if notifications.len() > MAX_ITEMS {
            notifications.truncate(MAX_ITEMS);
            more_notifications = true;
        }
        Ok(GithubInbox::Items {
            repos: repos.clone(),
            review_requests,
            total_review_requests,
            mentions,
            total_mentions,
            mine,
            total_mine,
            notifications,
            more_notifications,
        })
    })();
    match answer {
        Ok(inbox) => Ok(inbox),
        Err(GhError::Missing) => Ok(GithubInbox::GhMissing),
        Err(GhError::NotLoggedIn) => Ok(GithubInbox::NotLoggedIn),
        Err(GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m)) => Err(m),
    }
}

/// Project `id`'s widget data (`github_inbox`): its github.com remotes decide what is asked, off the async runtime.
#[tauri::command]
pub async fn github_inbox(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<GithubInbox> {
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let repos = project_repos(&crate::git::remotes(&root));
        inbox_using(find_gh().as_deref(), &repos)
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))?
    .map_err(AppError::Unavailable)
}

/// A comment, review or reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub author: String,
    /// Markdown as written (the frontend renders it sanitized).
    pub body: String,
    pub created_at: String,
    pub url: Option<String>,
}

/// A review: its verdict and summary.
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

/// A review thread on a line of the diff.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    /// The GraphQL id (reply, resolve).
    pub id: String,
    pub resolved: bool,
    /// The code changed since: the line may have moved.
    pub outdated: bool,
    /// The file in the repository (`/`-separated, relative).
    pub path: String,
    /// The line in the current version, else the original line.
    pub line: Option<u64>,
    /// The diff hunk the first comment was made on.
    pub diff_hunk: String,
    pub comments: Vec<Comment>,
    /// Comments the thread has (more than `comments` when GitHub has more than the first 100).
    pub total_comments: u64,
}

/// One pull request for its document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub body: String,
    pub url: Option<String>,
    /// "OPEN", "CLOSED", "MERGED".
    pub state: String,
    pub draft: bool,
    pub author: String,
    pub head_ref: String,
    pub base_ref: String,
    /// `https://github.com/owner/name.git`.
    pub clone_url: String,
    /// `git@github.com:owner/name.git`.
    pub ssh_url: String,
    /// The project has a remote on this repository: thread paths open the project's files.
    pub in_project: bool,
    pub reviews: Vec<Review>,
    /// Conversation comments (not on a line).
    pub comments: Vec<Comment>,
    pub threads: Vec<Thread>,
    /// How many there are on GitHub (the lists hold the first [`MAX_PAGE`], S-F1).
    pub total_reviews: u64,
    pub total_comments: u64,
    pub total_threads: u64,
}

/// The document's data, or why there is none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PullRequestResult {
    PullRequest(Box<PullRequest>),
    GhMissing,
    NotLoggedIn,
    NotFound,
}

/// Items of each list fetched (GitHub's page maximum); the rest is counted, not fetched (S-F1).
pub const MAX_PAGE: usize = 100;

const PR_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){\
pullRequest(number:$number){number title body url state isDraft author{login} headRefName baseRefName \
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

fn nodes<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    v[key]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_PAGE)
}

/// How many items list `key` has on GitHub: its `totalCount`, at least the nodes given, and one more than those when
/// `hasNextPage` says more exist but no count came.
fn total(v: &Value, key: &str) -> u64 {
    let shown = v[key]["nodes"].as_array().map_or(0, Vec::len) as u64;
    let more = v[key]["pageInfo"]["hasNextPage"].as_bool() == Some(true);
    match v[key]["totalCount"].as_u64() {
        Some(n) => n.max(shown + u64::from(more)),
        None => shown + u64::from(more),
    }
}

/// Parses the GraphQL answer for `repo` (None: no such pull request).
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
    })
}

/// The project has a remote on GitHub repository `repo` (any form [`github_repo_of`] reads).
pub fn remote_matches(urls: &[String], repo: &str) -> bool {
    urls.iter()
        .filter_map(|u| github_repo_of(u))
        .any(|r| r.eq_ignore_ascii_case(repo))
}

/// One pull request, with `gh` from `PATH`; `root` (a project) decides `in_project`.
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
        Err(GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m)) => return Err(m),
    };
    let in_project = root.is_some_and(|r| remote_matches(&crate::git::remote_urls(r), repo));
    Ok(parse_pr(&v, repo, in_project)
        .map(|p| PullRequestResult::PullRequest(Box::new(p)))
        .unwrap_or(PullRequestResult::NotFound))
}

/// A pull request's document data (`github_pr`); `id` is the project it is opened in.
#[tauri::command]
pub async fn github_pr(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    repo: String,
    number: u64,
) -> AppResult<PullRequestResult> {
    let root = registry.root(&id).ok();
    tauri::async_runtime::spawn_blocking(move || {
        pull_request_using(find_gh().as_deref(), &repo, number, root.as_deref())
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))?
    .map_err(AppError::Unavailable)
}

/// Checks a reply's text: not empty, not too long, no NUL.
pub fn valid_reply(body: &str) -> Result<(), String> {
    if body.trim().is_empty() {
        return Err("the reply is empty".to_owned());
    }
    if body.chars().count() > MAX_REPLY {
        return Err(format!("a reply has at most {MAX_REPLY} characters"));
    }
    if body.contains('\0') {
        return Err("the reply contains a NUL character".to_owned());
    }
    Ok(())
}

/// What a reply or a (un)resolve came to (T-SAFE-04).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum WriteResult {
    Done,
    /// `gh` ended without a clear answer, but the thread shows it done: not to be sent again.
    FoundAfterFailure {
        message: String,
    },
    /// `gh` ended without a clear answer and the thread does not show it (or could not be read): check on GitHub
    /// before trying again.
    Unknown {
        message: String,
    },
    /// Refused or not sent: nothing was done.
    Failed {
        message: String,
    },
}

/// A `gh` failure after which the write may have been made (RV-11): every failure, unless `gh` clearly refused before
/// sending or GitHub clearly refused the request — `gh` missing or not logged in, it could not start, GraphQL
/// `errors` in the answer, or a refusal in its message ([`clearly_refused`]). An unknown wording is "maybe": the
/// thread is read again rather than the write reported as failed (and sent again by the user).
fn maybe_applied(e: &GhError) -> bool {
    match e {
        GhError::Interrupted(_) => true,
        GhError::Failed(m) => !clearly_refused(m),
        GhError::Missing | GhError::NotLoggedIn | GhError::Refused(_) => false,
    }
}

/// `gh`'s message says the request was refused (a 4xx other than 408 request timeout, authentication or permission)
/// or never left (a usage error, the host not found, the connection refused).
fn clearly_refused(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    let http_4xx = m.match_indices("http 4").any(|(i, _)| {
        let code = &m[i + 5..];
        code.len() >= 3
            && code.as_bytes()[..3].iter().all(u8::is_ascii_digit)
            && &code[..3] != "408"
    });
    http_4xx
        || [
            "bad credentials",
            "requires authentication",
            "resource not accessible",
            "must have",
            "permission",
            "unknown flag",
            "unknown command",
            "no such host",
            "could not resolve host",
            "connection refused",
        ]
        .iter()
        .any(|s| m.contains(s))
}

/// Runs the GraphQL `query` with `fields` once; on an unclear end, `check` says whether it was done.
fn mutate(
    gh: Option<&Path>,
    query: &str,
    fields: &[(&str, &str)],
    timeout: Duration,
    check: impl FnOnce(&Path) -> Result<bool, GhError>,
) -> WriteResult {
    let Some(gh) = gh else {
        return WriteResult::Failed {
            message: GhError::Missing.message(),
        };
    };
    let mut args: Vec<String> = vec![
        "api".into(),
        "graphql".into(),
        "-f".into(),
        format!("query={query}"),
    ];
    for (k, v) in fields {
        args.push("-f".into());
        args.push(format!("{k}={v}"));
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_json_for(gh, &args, timeout) {
        Ok(v) => match v["errors"].as_array().and_then(|a| a.first()) {
            Some(e) => WriteResult::Failed {
                message: cut(
                    e["message"].as_str().unwrap_or("GitHub refused it"),
                    MAX_LINE,
                ),
            },
            None => WriteResult::Done,
        },
        Err(e) if maybe_applied(&e) => {
            let message = e.message();
            match check(gh) {
                Ok(true) => WriteResult::FoundAfterFailure { message },
                Ok(false) | Err(_) => WriteResult::Unknown { message },
            }
        }
        Err(e) => WriteResult::Failed {
            message: e.message(),
        },
    }
}

const THREAD_QUERY: &str =
    "query($id:ID!){viewer{login} node(id:$id){... on PullRequestReviewThread{isResolved \
comments(last:100){nodes{author{login} body createdAt}}}}}";

/// The thread now: the viewer's login and the thread's node.
fn read_thread(gh: &Path, thread: &str) -> Result<Value, GhError> {
    let query = format!("query={THREAD_QUERY}");
    let id = format!("id={thread}");
    run_json(gh, &["api", "graphql", "-f", &query, "-f", &id])
}

/// Text compared as GitHub stores it: line ends as `\n`, no surrounding white space.
fn same_text(a: &str, b: &str) -> bool {
    a.replace("\r\n", "\n").trim() == b.replace("\r\n", "\n").trim()
}

/// Posts `body` as a reply in review thread `thread`: one `gh` run (T-SAFE-04).
pub fn reply_using(gh: Option<&Path>, thread: &str, body: &str) -> WriteResult {
    reply_with_timeout(gh, thread, body, TIMEOUT)
}

/// [`reply_using`] with `gh`'s time limit given (tests).
pub fn reply_with_timeout(
    gh: Option<&Path>,
    thread: &str,
    body: &str,
    timeout: Duration,
) -> WriteResult {
    if !valid_node_id(thread) {
        return WriteResult::Failed {
            message: "not a review thread id".to_owned(),
        };
    }
    if let Err(message) = valid_reply(body) {
        return WriteResult::Failed { message };
    }
    // Only a reply created after this moment can be the one sent (RV-06).
    let started = crate::activity::now_ms();
    mutate(
        gh,
        "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}",
        &[("id", thread), ("body", body)],
        timeout,
        |gh| {
            let v = read_thread(gh, thread)?;
            let me = v["data"]["viewer"]["login"].as_str().unwrap_or("");
            Ok(!me.is_empty()
                && nodes(&v["data"]["node"], "comments").any(|c| {
                    c["author"]["login"].as_str() == Some(me)
                        && same_text(c["body"].as_str().unwrap_or(""), body)
                        && crate::jira::created_since(&c["createdAt"], started)
                }))
        },
    )
}

/// Resolves (or unresolves) review thread `thread`: one `gh` run (T-SAFE-04).
pub fn resolve_using(gh: Option<&Path>, thread: &str, resolved: bool) -> WriteResult {
    if !valid_node_id(thread) {
        return WriteResult::Failed {
            message: "not a review thread id".to_owned(),
        };
    }
    mutate(
        gh,
        if resolved {
            "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}"
        } else {
            "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{isResolved}}}"
        },
        &[("id", thread)],
        TIMEOUT,
        |gh| {
            let v = read_thread(gh, thread)?;
            Ok(v["data"]["node"]["isResolved"].as_bool() == Some(resolved))
        },
    )
}

/// "Publish reply" in a pull request's document (`github_reply`): posts on GitHub as the user, after its preview.
#[tauri::command]
pub async fn github_reply(thread: String, body: String) -> AppResult<WriteResult> {
    tauri::async_runtime::spawn_blocking(move || reply_using(find_gh().as_deref(), &thread, &body))
        .await
        .map_err(|e| AppError::Io(e.to_string()))
}

/// "Resolve" / "Unresolve" a review thread (`github_resolve`), after its confirmation.
#[tauri::command]
pub async fn github_resolve(thread: String, resolved: bool) -> AppResult<WriteResult> {
    tauri::async_runtime::spawn_blocking(move || {
        resolve_using(find_gh().as_deref(), &thread, resolved)
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))
}
