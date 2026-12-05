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
//!
//! The project's repositories come from its Git remotes as Git uses them (`insteadOf` applied) and SSH host aliases
//! of the user's SSH configuration (`ssh -G`); a missing Git, a folder that is no repository, an expired login and a
//! rate limit are states of their own (T-INV-37: WA-19, BUG-05). A notification about an item already listed is not
//! listed again (WA-22). A project folder holding several Git repositories asks for those ticked in its settings
//! instead (`workspace.github.repos`, TASK-000031: [`crate::github_repos`]), only ever ones found under it.
//!
//! A notification can be marked as read (T-INV-39, WA-16, DEC-000014 `gh_mark_read`): one thread, or all of the
//! project's repositories up to the newest notification the user saw, only on the user's click, one request each and
//! never sent again by Kodare. Opening a document marks nothing read.
//!
//! A pull request's document also shows the read-only facts of DEC-000014 `pr_facts` (T-INV-40, WA-17): the checks
//! of its head commit, its review decision and mergeability, its commits and its changed files with GitHub's patch of
//! each (a second read, `pulls/{n}/files`). No merge, approve or checkout is ever run: the checkout is a command the
//! user copies. A conversation comment (DEC-000014 `pr_comment`, WA-18) is a write of the reply's kind: previewed,
//! one `gh` run, never repeated, looked for after an unclear end.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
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
    find_on_path("gh")
}

/// `ssh` on `PATH`, absolute entries only (for [`ssh_hostname_using`]).
pub fn find_ssh() -> Option<PathBuf> {
    find_on_path("ssh")
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    // Not a program inside the AppImage (T-INV-12, PLAT-03); the host's from the Flatpak (T-PUB-07a).
    let path = crate::child_env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        // Windows: `gh.exe`, `ssh.exe` (no execute bit: `PATHEXT` decides; TASK-000132).
        .map(|dir| dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)))
        .find(|p| crate::platform::host::is_executable(p))
}

/// Why GitHub could not be asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GhError {
    Missing,
    /// `gh` has no login, or GitHub refused its token (HTTP 401, "Bad credentials": expired or revoked, WA-19).
    NotLoggedIn,
    /// GitHub refused the request for its rate limit (primary or secondary, HTTP 403 / 429): nothing was done.
    RateLimited,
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
            GhError::NotLoggedIn => {
                "gh is not logged in, or GitHub no longer accepts its login (run gh auth login)"
                    .to_owned()
            }
            GhError::RateLimited => {
                "GitHub's rate limit is reached: wait a few minutes and try again".to_owned()
            }
            GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m) => m,
        }
    }
}

/// `gh` failed because it has no valid login: its exit code 4, its "gh auth login" hint, or GitHub's 401 "Bad
/// credentials" for an expired or revoked token (`stderr` and `body`, the answer's JSON `message`, in lower case).
fn needs_login(code: Option<i32>, stderr: &str, body: &str) -> bool {
    code == Some(4)
        || stderr.contains("gh auth login")
        || stderr.contains("http 401")
        || stderr.contains("bad credentials")
        || body.contains("bad credentials")
}

/// GitHub refused for its rate limit: "API rate limit exceeded" (HTTP 403), "secondary rate limit", HTTP 429, or a
/// GraphQL error of type `RATE_LIMITED` (`stderr` and `body` in lower case; `answer` the parsed output).
fn rate_limited(stderr: &str, body: &str, answer: Option<&Value>) -> bool {
    stderr.contains("rate limit")
        || stderr.contains("http 429")
        || body.contains("rate limit")
        || answer
            .and_then(|v| v["errors"].as_array())
            .is_some_and(|errors| {
                errors.iter().any(|e| {
                    e["type"].as_str() == Some("RATE_LIMITED")
                        || e["message"]
                            .as_str()
                            .is_some_and(|m| m.to_ascii_lowercase().contains("rate limit"))
                })
            })
}

fn run_for(gh: &Path, args: &[&OsStr], timeout: Duration) -> Result<proc::Output, GhError> {
    let home = crate::xdg::home();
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
    let answer = serde_json::from_slice::<Value>(&out.stdout).ok();
    let stderr = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    let body = answer
        .as_ref()
        .and_then(|v| v["message"].as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    // `gh` exits 4 when it needs `gh auth login`; an expired or revoked token is GitHub's 401 (WA-19).
    if needs_login(out.code, &stderr, &body) {
        return Err(GhError::NotLoggedIn);
    }
    if rate_limited(&stderr, &body, answer.as_ref()) {
        return Err(GhError::RateLimited);
    }
    // GitHub answered, and with GraphQL errors: it refused (`gh api graphql` exits 1 and prints the answer).
    if let Some(message) = answer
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
    /// It has an unread notification, which is not listed again under the notifications (WA-22).
    pub unread: bool,
    /// Those notifications' threads, which "Mark as read" marks (T-INV-39); one without a usable id marks the item
    /// `unread` but is not here.
    pub unread_threads: Vec<UnreadThread>,
}

/// A notification thread an item is unread by (T-INV-39).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadThread {
    /// GitHub's thread id (digits).
    pub thread_id: String,
    /// When the notification was last updated (ISO 8601 as GitHub gives it).
    pub updated_at: String,
}

/// An unread notification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    /// GitHub's thread id (digits), which "Mark as read" marks (T-INV-39); None when GitHub gave no usable one.
    pub thread_id: Option<String>,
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

impl Notification {
    /// The number of the pull request or issue it is about, if it is about one.
    pub fn subject_number(&self) -> Option<u64> {
        self.pr_number.or_else(|| {
            let page = format!("https://github.com/{}/issues/", self.repo);
            self.url.as_deref()?.strip_prefix(&page)?.parse().ok()
        })
    }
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
        /// Unread notifications of these repositories: review requests, then mentions, then the rest. One about an
        /// item listed above is left out and marks that item `unread` instead (WA-22).
        notifications: Vec<Notification>,
        /// GitHub may have more unread notifications than were fetched (it gives no count).
        more_notifications: bool,
    },
    /// The project has no remote on github.com: nothing is shown (no global feed, H9).
    NoRepository,
    /// The project's settings tick repositories (`workspace.github.repos`, TASK-000031), but none, or none that is
    /// still found under the project folder: nothing is asked.
    NoneChosen,
    /// No `git` executable: the project's remotes cannot be read (WA-19).
    GitMissing,
    /// The project folder is not in a Git repository (WA-19).
    NotRepository,
    /// Git could not read the remotes (too old, a timeout, another failure; WA-19).
    GitFailed {
        message: String,
    },
    GhMissing,
    /// `gh` has no login, or GitHub no longer accepts it (an expired or revoked token).
    NotLoggedIn,
    /// GitHub's rate limit is reached (WA-19); `reset_at` (seconds since the epoch) is when GitHub's own count says
    /// it ends, None when it does not say (a secondary limit).
    RateLimited {
        reset_at: Option<u64>,
    },
}

/// `owner/name` with GitHub's characters only.
pub fn valid_repo(repo: &str) -> bool {
    crate::settings::valid_github_repo(repo)
}

/// A GraphQL node id (letters, digits, `_`, `-`, `=`).
pub fn valid_node_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '='))
}

/// A notification thread id: GitHub's REST `id`, 1 to 20 digits.
pub fn valid_thread_id(id: &str) -> bool {
    (1..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

/// Only `https://github.com/…` addresses are passed on as links.
fn github_url(s: &str) -> Option<String> {
    (s.starts_with("https://github.com/") && !s.chars().any(char::is_control) && s.len() <= 2000)
        .then(|| s.to_owned())
}

/// The github.com repository (`owner/name`) a Git remote URL points to: `https://`, `http://`, `git://` and `ssh://`
/// forms (a user, password or port in it is ignored) and the scp form `[user@]github.com:owner/name`, `.git` and a
/// trailing `/` optional. None for another host (GitHub Enterprise included, D-145) or a path that is no repository.
/// An SSH host alias is not looked up here: [`github_repo_via`].
pub fn github_repo_of(url: &str) -> Option<String> {
    github_repo_via(url, &|_| None)
}

/// What an SSH host name stands for: the `HostName` the user's SSH configuration gives it (`ssh -G`), if any.
pub type SshHostname<'a> = &'a dyn Fn(&str) -> Option<String>;

/// GitHub's own host names.
fn github_host(host: &str) -> bool {
    matches!(
        host.to_ascii_lowercase().as_str(),
        "github.com" | "www.github.com" | "ssh.github.com"
    )
}

/// [`github_repo_of`], and for an SSH address (`ssh://` or the scp form) on another host, that host as an alias of
/// the user's SSH configuration (`Host github-work` / `HostName github.com`, BUG-05): `ssh_hostname` names its real
/// host, asked only for a host that is a plain host name ([`plain_host`]) and a path that is a repository.
pub fn github_repo_via(url: &str, ssh_hostname: SshHostname) -> Option<String> {
    let url = url.trim();
    let (authority, path, ssh) = match url.split_once("://") {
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
            (
                host.split(':').next()?,
                path,
                matches!(scheme.as_str(), "ssh" | "git+ssh" | "ssh+git"),
            )
        }
        None => {
            // scp form: no slash before the colon.
            let (authority, path) = url.split_once(':')?;
            if authority.contains('/') {
                return None;
            }
            (authority.rsplit('@').next()?, path, true)
        }
    };
    let path = path.trim_start_matches('/').trim_end_matches('/');
    let repo = path.strip_suffix(".git").unwrap_or(path);
    if !valid_repo(repo) {
        return None;
    }
    let on_github = github_host(authority)
        || (ssh
            && plain_host(authority)
            && ssh_hostname(authority).is_some_and(|h| github_host(&h)));
    on_github.then(|| repo.to_owned())
}

/// A host name that may be handed to `ssh -G`: letters, digits, `.`, `-` and `_`, not starting with `-` (never an
/// option), at most 253 characters.
pub fn plain_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// The `hostname` line of `ssh -G` output (the host name SSH would connect to).
pub fn parse_ssh_hostname(out: &str) -> Option<String> {
    out.lines()
        .find_map(|l| l.strip_prefix("hostname "))
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .map(str::to_owned)
}

/// How long `ssh -G` may take (it only reads the SSH configuration).
const SSH_TIMEOUT: Duration = Duration::from_secs(3);

/// The host name `host` stands for in the user's SSH configuration: `ssh -G -- <host>`, which prints the
/// configuration and connects to nothing (`Match exec` lines of the user's own configuration run, as for any `ssh`
/// call). None when `host` is no [`plain_host`] or `ssh` fails.
pub fn ssh_hostname_using(ssh: &Path, host: &str) -> Option<String> {
    if !plain_host(host) {
        return None;
    }
    let out = proc::run(&Spec {
        program: ssh.as_os_str(),
        args: vec![OsStr::new("-G"), OsStr::new("--"), OsStr::new(host)],
        cwd: Path::new("/"),
        env: vec![],
        env_remove: vec![],
        timeout: SSH_TIMEOUT,
        max_stdout: 256 * 1024,
    })
    .ok()?;
    out.success()
        .then(|| parse_ssh_hostname(&String::from_utf8_lossy(&out.stdout)))
        .flatten()
}

/// The most `ssh -G` runs for one read of a project's remotes.
const MAX_SSH_LOOKUPS: usize = 8;

/// [`ssh_hostname_using`] with `ssh` from `PATH`, at most [`MAX_SSH_LOOKUPS`] runs (each host once) for the life of
/// the returned function.
pub(crate) fn ssh_lookup() -> impl Fn(&str) -> Option<String> {
    use std::cell::RefCell;
    use std::collections::HashMap;
    let ssh = find_ssh();
    let seen: RefCell<HashMap<String, Option<String>>> = RefCell::default();
    move |host: &str| {
        let ssh = ssh.as_deref()?;
        if let Some(known) = seen.borrow().get(host) {
            return known.clone();
        }
        if seen.borrow().len() >= MAX_SSH_LOOKUPS {
            return None;
        }
        let name = ssh_hostname_using(ssh, host);
        seen.borrow_mut().insert(host.to_owned(), name.clone());
        name
    }
}

/// Repositories asked for one project (search qualifiers, notification lists; `workspace.github.repos`).
pub const MAX_REPOS: usize = crate::settings::GITHUB_REPOS_MAX;

/// The project's github.com repositories from its remotes (name, URL): `origin`'s first, then the others in Git's
/// order, each once (GitHub's names are case-insensitive), at most [`MAX_REPOS`].
pub fn project_repos(remotes: &[(String, String)]) -> Vec<String> {
    project_repos_via(remotes, &|_| None)
}

/// [`project_repos`], with SSH host aliases resolved by `ssh_hostname` ([`github_repo_via`]).
pub fn project_repos_via(remotes: &[(String, String)], ssh_hostname: SshHostname) -> Vec<String> {
    let mut ordered: Vec<&(String, String)> = remotes.iter().collect();
    ordered.sort_by_key(|(name, _)| name != "origin");
    let mut repos: Vec<String> = Vec::new();
    for (_, url) in ordered {
        if let Some(repo) = github_repo_via(url, ssh_hostname) {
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
                unread: false,
                unread_threads: Vec::new(),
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
                        thread_id: Some(text(n, &["id"], 64)).filter(|id| valid_thread_id(id)),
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
        let mut mentions: Vec<PrItem> = mentions.into_iter().filter(|p| !listed(p)).collect();
        let total_mentions = total_mentions.saturating_sub((before - mentions.len()) as u64);
        let (mut review_requests, mut mine) = (review_requests, mine);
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
        // A notification about an item listed above is not listed again: it marks that item unread (WA-22).
        notifications.retain(|n| {
            !mark_unread(
                n,
                review_requests
                    .iter_mut()
                    .chain(mentions.iter_mut())
                    .chain(mine.iter_mut()),
            )
        });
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
        Err(GhError::RateLimited) => Ok(GithubInbox::RateLimited {
            reset_at: rate_limit_reset(gh),
        }),
        Err(GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m)) => Err(m),
    }
}

/// Marks each of `items` that notification `n` is about as unread; true when there was one.
fn mark_unread<'a>(n: &Notification, items: impl Iterator<Item = &'a mut PrItem>) -> bool {
    let Some(number) = n.subject_number() else {
        return false;
    };
    let mut listed = false;
    for item in items {
        if item.number == number && item.repo.eq_ignore_ascii_case(&n.repo) {
            item.unread = true;
            if let Some(thread_id) = &n.thread_id {
                if !item
                    .unread_threads
                    .iter()
                    .any(|t| &t.thread_id == thread_id)
                {
                    item.unread_threads.push(UnreadThread {
                        thread_id: thread_id.clone(),
                        updated_at: n.updated_at.clone(),
                    });
                }
            }
            listed = true;
        }
    }
    listed
}

/// When the rate limit GitHub reached ends: the latest `reset` (seconds since the epoch) of the limits in
/// `gh api rate_limit`'s answer that have nothing left; None when none is used up (a secondary limit).
pub fn parse_rate_limit_reset(v: &Value) -> Option<u64> {
    v["resources"]
        .as_object()?
        .values()
        .filter(|r| r["remaining"].as_u64() == Some(0))
        .filter_map(|r| r["reset"].as_u64())
        .max()
}

/// Asks GitHub when its rate limit ends (`gh api rate_limit`, which does not count against it).
fn rate_limit_reset(gh: &Path) -> Option<u64> {
    run_json(gh, &["api", "rate_limit"])
        .ok()
        .and_then(|v| parse_rate_limit_reset(&v))
}

/// The widget's data from what Git said about the project's remotes (WA-19): no Git, no repository or a Git failure
/// is said as such, not as "no GitHub repository"; else [`inbox_using`] for the github.com repositories among the
/// remotes, SSH host aliases resolved by `ssh_hostname` (BUG-05).
pub fn inbox_for_remotes(
    remotes: Result<crate::git::RemoteList, crate::git::GitError>,
    gh: Option<&Path>,
    ssh_hostname: SshHostname,
) -> Result<GithubInbox, String> {
    use crate::git::RemoteList;
    match remotes {
        Ok(RemoteList::Remotes(remotes)) => {
            inbox_using(gh, &project_repos_via(&remotes, ssh_hostname))
        }
        Ok(RemoteList::GitMissing) => Ok(GithubInbox::GitMissing),
        Ok(RemoteList::NotRepository) => Ok(GithubInbox::NotRepository),
        Err(e) => Ok(GithubInbox::GitFailed {
            message: cut(&e.0, MAX_LINE),
        }),
    }
}

/// The widget's data for what the project's settings ask for ([`crate::github_repos::Asked`], TASK-000031): the
/// project root's remotes as [`inbox_for_remotes`]; else the ticked repositories found under the project, none of
/// them being [`GithubInbox::NoneChosen`].
pub fn inbox_for_asked(
    asked: crate::github_repos::Asked,
    gh: Option<&Path>,
    ssh_hostname: SshHostname,
) -> Result<GithubInbox, String> {
    use crate::github_repos::Asked;
    match asked {
        Asked::Root(remotes) => inbox_for_remotes(remotes, gh, ssh_hostname),
        Asked::Chosen(repos) if repos.is_empty() => Ok(GithubInbox::NoneChosen),
        Asked::Chosen(repos) => inbox_using(gh, &repos),
        Asked::GitMissing => Ok(GithubInbox::GitMissing),
    }
}

/// The project's github.com repositories as the widget asks for them (for "Mark all as read", H9): the root's remotes
/// or the ticked ones found under the project; none when they cannot be read.
pub fn asked_repos(asked: crate::github_repos::Asked, ssh_hostname: SshHostname) -> Vec<String> {
    use crate::github_repos::Asked;
    match asked {
        Asked::Root(Ok(crate::git::RemoteList::Remotes(remotes))) => {
            project_repos_via(&remotes, ssh_hostname)
        }
        Asked::Chosen(repos) => repos,
        Asked::Root(_) | Asked::GitMissing => Vec::new(),
    }
}

/// Project `id`'s widget data (`github_inbox`): its github.com remotes, or the repositories ticked in its settings
/// (TASK-000031), decide what is asked, off the async runtime.
#[tauri::command]
pub async fn github_inbox(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<GithubInbox> {
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ssh = ssh_lookup();
        inbox_for_asked(
            crate::github_repos::asked(&root, &ssh),
            find_gh().as_deref(),
            &ssh,
        )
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
    /// The pull request's GraphQL node id (a conversation comment's subject); empty when GitHub gave no usable one.
    pub id: String,
    /// The head commit's full hash (hexadecimal); empty when GitHub gave no usable one.
    pub head_oid: String,
    /// "APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED" (verbatim); None when no review is required.
    pub review_decision: Option<String>,
    /// "MERGEABLE", "CONFLICTING", "UNKNOWN" (verbatim; GitHub computes it in the background).
    pub mergeable: String,
    /// The head commit's checks; None when it has none.
    pub checks: Option<Checks>,
    /// The commits, oldest first (the first [`MAX_PAGE`]).
    pub commits: Vec<PrCommit>,
    pub total_commits: u64,
    /// The changed files with GitHub's patch of each (the first [`MAX_PAGE`]); empty when `files_error` says why.
    pub files: Vec<PrFile>,
    /// How many files changed, and the lines added and removed, in all.
    pub total_files: u64,
    pub additions: u64,
    pub deletions: u64,
    /// The changed files could not be read (the rest of the document could).
    pub files_error: Option<String>,
}

/// The checks of a pull request's head commit (T-INV-40, WA-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checks {
    /// GitHub's summary: "SUCCESS", "FAILURE", "PENDING", "ERROR", "EXPECTED" (verbatim).
    pub rollup: String,
    /// The first [`MAX_PAGE`] checks.
    pub checks: Vec<Check>,
    /// How many there are.
    pub total: u64,
}

/// What a check came to, in Kodare's words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Passed,
    Failed,
    /// Queued, in progress, waiting or pending: not ended yet.
    Running,
    /// Skipped, neutral or stale: neither passed nor failed.
    Skipped,
    Unknown,
}

/// One check: a check run (GitHub Actions, an app) or a commit status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub state: CheckState,
    /// GitHub's own word for it ("FAILURE", "TIMED_OUT", "IN_PROGRESS", …; verbatim).
    pub outcome: String,
    /// Its page, when it is on github.com.
    pub url: Option<String>,
}

/// A commit of a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCommit {
    /// The full hash (hexadecimal).
    pub oid: String,
    pub headline: String,
    /// The GitHub login, else the name Git has.
    pub author: String,
    pub committed_at: String,
}

/// A file a pull request changes (`pulls/{n}/files`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrFile {
    /// The file in the repository (`/`-separated, relative).
    pub path: String,
    /// Its earlier name, when it was renamed or copied.
    pub previous_path: Option<String>,
    /// "added", "removed", "modified", "renamed", "copied", "changed", "unchanged" (verbatim).
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    /// GitHub's unified diff of it; None for a binary or a too large change.
    pub patch: Option<String>,
    /// The patch was cut at [`MAX_BODY`] characters.
    pub patch_cut: bool,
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
pullRequest(number:$number){id number title body url state isDraft author{login} headRefName baseRefName \
headRefOid reviewDecision mergeable changedFiles additions deletions \
lastCommit:commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:100){totalCount pageInfo{hasNextPage} \
nodes{__typename ... on CheckRun{name status conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}} \
commits(first:100){totalCount pageInfo{hasNextPage} nodes{commit{oid messageHeadline committedDate \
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
        id: Some(text(pr, &["id"], 200))
            .filter(|id| valid_node_id(id))
            .unwrap_or_default(),
        head_oid: Some(text(pr, &["headRefOid"], 64))
            .filter(|h| valid_oid(h))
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
                    committed_at: text(c, &["committedDate"], 64),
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

/// A full commit hash: 40 (SHA-1) or 64 (SHA-256) hexadecimal digits.
pub fn valid_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
}

/// What a check came to: a check run (`kind` "CheckRun") by its `status` and `conclusion`, a commit status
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

/// Parses a head commit's `statusCheckRollup` (None: it has no checks).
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
        rollup: text(rollup, &["state"], 32),
        checks,
        total: total(rollup, "contexts"),
    })
}

/// Parses `gh api repos/{repo}/pulls/{n}/files` (REST): the first [`MAX_PAGE`] files, each patch cut at
/// [`MAX_BODY`] characters.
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

/// The project has a remote on GitHub repository `repo` (any form [`github_repo_of`] reads).
pub fn remote_matches(urls: &[String], repo: &str) -> bool {
    remote_matches_via(urls, repo, &|_| None)
}

/// [`remote_matches`], with SSH host aliases resolved by `ssh_hostname` ([`github_repo_via`], BUG-05).
pub fn remote_matches_via(urls: &[String], repo: &str, ssh_hostname: SshHostname) -> bool {
    urls.iter()
        .filter_map(|u| github_repo_via(u, ssh_hostname))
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
        Err(e @ GhError::RateLimited) => return Err(e.message()),
        Err(GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m)) => return Err(m),
    };
    let in_project =
        root.is_some_and(|r| remote_matches_via(&crate::git::remote_urls(r), repo, &ssh_lookup()));
    let Some(mut pr) = parse_pr(&v, repo, in_project) else {
        return Ok(PullRequestResult::NotFound);
    };
    // The changed files and their patches: a second read, whose failure leaves the rest of the document (WA-17).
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
        GhError::Missing | GhError::NotLoggedIn | GhError::RateLimited | GhError::Refused(_) => {
            false
        }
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

const PR_COMMENTS_QUERY: &str = "query($id:ID!){viewer{login} node(id:$id){... on PullRequest{\
comments(last:100){nodes{author{login} body createdAt}}}}}";

/// Posts `body` as a conversation comment on the pull request whose node id is `subject` (`addComment`): one `gh`
/// run (T-SAFE-04, DEC-000014 `pr_comment`). After an unclear end the pull request's last 100 comments are read: one
/// by the user with this text, created at the request's start or later, is it.
pub fn comment_using(gh: Option<&Path>, subject: &str, body: &str) -> WriteResult {
    comment_with_timeout(gh, subject, body, TIMEOUT)
}

/// [`comment_using`] with `gh`'s time limit given (tests).
pub fn comment_with_timeout(
    gh: Option<&Path>,
    subject: &str,
    body: &str,
    timeout: Duration,
) -> WriteResult {
    if !valid_node_id(subject) {
        return WriteResult::Failed {
            message: "not a pull request id".to_owned(),
        };
    }
    if let Err(message) = valid_reply(body) {
        return WriteResult::Failed {
            message: message.replace("reply", "comment"),
        };
    }
    // Only a comment created after this moment can be the one sent (RV-06).
    let started = crate::activity::now_ms();
    mutate(
        gh,
        "mutation($id:ID!,$body:String!){addComment(input:{subjectId:$id,body:$body}){commentEdge{node{id}}}}",
        &[("id", subject), ("body", body)],
        timeout,
        |gh| {
            let query = format!("query={PR_COMMENTS_QUERY}");
            let id = format!("id={subject}");
            let v = run_json(gh, &["api", "graphql", "-f", &query, "-f", &id])?;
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

/// A write that reached GitHub (done, or found done after a failure).
fn written(r: &WriteResult) -> bool {
    matches!(r, WriteResult::Done | WriteResult::FoundAfterFailure { .. })
}

/// Where a write from a pull request's document is recorded (T-INV-54): the document's project and pull request.
/// All optional: a write without them is not recorded.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteOn {
    pub project: Option<String>,
    pub repo: Option<String>,
    pub number: Option<u64>,
}

/// Records a write that reached GitHub in the Activity of the document's project (T-INV-54).
fn record_write(
    roots: &[(String, PathBuf)],
    activity: &crate::activity::Activity,
    on: &WriteOn,
    action: crate::activity::GithubAction,
) {
    crate::activity::record_github(
        activity,
        |p| roots.iter().find(|(id, _)| id == p).map(|(_, r)| r.clone()),
        on.project.as_deref(),
        on.repo.as_deref(),
        on.number,
        action,
    );
}

/// "Publish reply" in a pull request's document (`github_reply`): posts on GitHub as the user, after its preview. A
/// reply that reached GitHub is recorded in the Activity of `on`'s project (`github.replied`, T-INV-54).
#[tauri::command]
pub async fn github_reply(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    thread: String,
    body: String,
    on: Option<WriteOn>,
) -> AppResult<WriteResult> {
    let roots = registry.roots();
    let activity = activity.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let r = reply_using(find_gh().as_deref(), &thread, &body);
        if written(&r) {
            let on = on.unwrap_or_default();
            record_write(
                &roots,
                &activity,
                &on,
                crate::activity::GithubAction::Replied,
            );
        }
        r
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))
}

/// "Resolve" / "Unresolve" a review thread (`github_resolve`), after its confirmation. Recorded like a reply
/// (`github.resolved`, T-INV-54).
#[tauri::command]
pub async fn github_resolve(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    thread: String,
    resolved: bool,
    on: Option<WriteOn>,
) -> AppResult<WriteResult> {
    let roots = registry.roots();
    let activity = activity.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let r = resolve_using(find_gh().as_deref(), &thread, resolved);
        if written(&r) {
            let on = on.unwrap_or_default();
            record_write(
                &roots,
                &activity,
                &on,
                crate::activity::GithubAction::Resolved(resolved),
            );
        }
        r
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))
}

/// "Publish to github.com" under a pull request's conversation (`github_comment`, T-INV-40): posts on GitHub as the
/// user, after its preview. A comment that reached GitHub is recorded in the Activity of `on`'s project
/// (`github.commented`, D-240).
#[tauri::command]
pub async fn github_comment(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    subject: String,
    body: String,
    on: Option<WriteOn>,
) -> AppResult<WriteResult> {
    let roots = registry.roots();
    let activity = activity.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let r = comment_using(find_gh().as_deref(), &subject, &body);
        if written(&r) {
            let on = on.unwrap_or_default();
            record_write(
                &roots,
                &activity,
                &on,
                crate::activity::GithubAction::Commented,
            );
        }
        r
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))
}

/// What marking notifications as read came to (T-INV-39); not logged in and a rate limit are the states the widget
/// knows (T-INV-37).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum MarkReadResult {
    Done,
    GhMissing,
    NotLoggedIn,
    /// GitHub refused for its rate limit: nothing (more) was marked; `reset_at` as in [`GithubInbox::RateLimited`].
    RateLimited {
        reset_at: Option<u64>,
    },
    /// `gh` ended without a clear answer: it may have been marked. Not sent again; the list says what is unread.
    Unknown {
        message: String,
    },
    /// Refused or not sent: nothing (more) was marked.
    Failed {
        message: String,
    },
}

/// Threads one "Mark as read" may mark (an item has one notification thread, rarely a few).
pub const MAX_MARK_THREADS: usize = 10;

/// GitHub's time form `YYYY-MM-DDTHH:MM:SSZ` (UTC, no fraction), as its `updated_at` gives it.
pub fn valid_read_at(at: &str) -> bool {
    let b = at.as_bytes();
    b.len() == 20
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            10 => *c == b'T',
            13 | 16 => *c == b':',
            19 => *c == b'Z',
            _ => c.is_ascii_digit(),
        })
}

/// One repository's "mark all as read": every notification of `repo` updated at `last_read_at` or before (the newest
/// one the user saw, GitHub's own clock), so a notification that came after the list was read stays unread.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoRead {
    pub repo: String,
    pub last_read_at: String,
}

/// Runs the write `args` once (T-SAFE-04): its answer is not needed (GitHub answers 205 without a body, or 202 when
/// it marks in the background).
fn mark_once(gh: &Path, args: &[&str]) -> Result<(), GhError> {
    let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    run_for(gh, &args, TIMEOUT).map(|_| ())
}

/// The outcome of a failed mark: the states as for a read, else unknown when the request may have been made
/// ([`maybe_applied`]) and failed when it clearly was not. `done` of `total` requests were made before it.
fn mark_failure(gh: &Path, e: GhError, done: usize, total: usize) -> MarkReadResult {
    let before = |message: String| {
        if done > 0 {
            format!("{done} of {total} marked, then: {message}")
        } else {
            message
        }
    };
    match e {
        GhError::Missing => MarkReadResult::GhMissing,
        GhError::NotLoggedIn => MarkReadResult::NotLoggedIn,
        GhError::RateLimited => MarkReadResult::RateLimited {
            reset_at: rate_limit_reset(gh),
        },
        e if maybe_applied(&e) => MarkReadResult::Unknown {
            message: before(e.message()),
        },
        e => MarkReadResult::Failed {
            message: before(e.message()),
        },
    }
}

/// Marks notification threads `threads` as read (`PATCH notifications/threads/{id}`): one request each, in order,
/// none sent again; the first failure stops the rest. Every id is checked before anything is sent.
pub fn mark_read_using(gh: Option<&Path>, threads: &[String]) -> MarkReadResult {
    if threads.is_empty() || threads.len() > MAX_MARK_THREADS {
        return MarkReadResult::Failed {
            message: format!(
                "between 1 and {MAX_MARK_THREADS} notifications can be marked at once"
            ),
        };
    }
    if let Some(bad) = threads.iter().find(|t| !valid_thread_id(t)) {
        return MarkReadResult::Failed {
            message: format!("\"{}\" is not a notification thread id", cut(bad, 40)),
        };
    }
    let Some(gh) = gh else {
        return MarkReadResult::GhMissing;
    };
    for (done, thread) in threads.iter().enumerate() {
        let path = format!("notifications/threads/{thread}");
        if let Err(e) = mark_once(gh, &["api", "--method", "PATCH", &path]) {
            return mark_failure(gh, e, done, threads.len());
        }
    }
    MarkReadResult::Done
}

/// "Mark all as read" for the project (`PUT repos/{owner}/{name}/notifications` with `last_read_at`): one request per
/// repository in `marks`, each one of `project_repos` (H9: never another repository), none sent again; the first
/// failure stops the rest. Everything is checked before anything is sent.
pub fn mark_repos_read_using(
    gh: Option<&Path>,
    marks: &[RepoRead],
    project_repos: &[String],
) -> MarkReadResult {
    if marks.is_empty() || marks.len() > MAX_REPOS {
        return MarkReadResult::Failed {
            message: format!("between 1 and {MAX_REPOS} repositories can be marked at once"),
        };
    }
    for m in marks {
        if !valid_repo(&m.repo)
            || !project_repos
                .iter()
                .any(|r| r.eq_ignore_ascii_case(&m.repo))
        {
            return MarkReadResult::Failed {
                message: format!(
                    "\"{}\" is not one of this project's GitHub repositories",
                    cut(&m.repo, MAX_LINE)
                ),
            };
        }
        if !valid_read_at(&m.last_read_at) {
            return MarkReadResult::Failed {
                message: format!(
                    "\"{}\" is not a time GitHub reads",
                    cut(&m.last_read_at, 64)
                ),
            };
        }
    }
    let Some(gh) = gh else {
        return MarkReadResult::GhMissing;
    };
    for (done, m) in marks.iter().enumerate() {
        let path = format!("repos/{}/notifications", m.repo);
        let at = format!("last_read_at={}", m.last_read_at);
        if let Err(e) = mark_once(gh, &["api", "--method", "PUT", &path, "-f", &at]) {
            return mark_failure(gh, e, done, marks.len());
        }
    }
    MarkReadResult::Done
}

/// "Mark as read" on a notification or an unread item (`github_mark_read`): on the user's click only.
#[tauri::command]
pub async fn github_mark_read(threads: Vec<String>) -> AppResult<MarkReadResult> {
    tauri::async_runtime::spawn_blocking(move || mark_read_using(find_gh().as_deref(), &threads))
        .await
        .map_err(|e| AppError::Io(e.to_string()))
}

/// "Mark all as read" in project `id`'s widget (`github_mark_all_read`): on the user's click only, for repositories
/// that the widget asks for (its remotes, or the repositories ticked in its settings, read again as for
/// [`github_inbox`]).
#[tauri::command]
pub async fn github_mark_all_read(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    repos: Vec<RepoRead>,
) -> AppResult<MarkReadResult> {
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ssh = ssh_lookup();
        let project_repos = asked_repos(crate::github_repos::asked(&root, &ssh), &ssh);
        mark_repos_read_using(find_gh().as_deref(), &repos, &project_repos)
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))
}
