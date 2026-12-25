//! The widget's lists: pull requests, mentions and unread notifications, only of the project's own
//! GitHub repositories.

use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use super::{
    cut, github_url, project_repos_via, run_json, text, valid_repo, GhError, SshHostname, MAX_LINE,
    MAX_REPOS,
};

/// Per group.
pub const MAX_ITEMS: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrItem {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub url: String,
    pub author: String,
    pub draft: bool,
    /// ISO 8601, as GitHub gives it.
    pub updated_at: String,
    /// Else an issue, which opens on github.com.
    pub pull_request: bool,
    /// Its unread notification is not listed again under the notifications.
    pub unread: bool,
    /// The threads "Mark as read" marks; one without a usable id only marks the item `unread`.
    pub unread_threads: Vec<UnreadThread>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadThread {
    /// GitHub's thread id, digits.
    pub thread_id: String,
    /// ISO 8601, as GitHub gives it.
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    /// None when GitHub gave no usable one: it cannot be marked as read.
    pub thread_id: Option<String>,
    pub repo: String,
    pub title: String,
    /// "PullRequest", "Issue", "Release", … (verbatim).
    pub subject_type: String,
    /// "review_requested", "mention", "comment", … (verbatim).
    pub reason: String,
    pub updated_at: String,
    /// Set when the subject is a pull request.
    pub pr_number: Option<u64>,
    /// Only `https://github.com/` addresses.
    pub url: Option<String>,
}

impl Notification {
    pub fn subject_number(&self) -> Option<u64> {
        self.pr_number.or_else(|| {
            let page = format!("https://github.com/{}/issues/", self.repo);
            self.url.as_deref()?.strip_prefix(&page)?.parse().ok()
        })
    }
}

/// One whose notifications could not be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefusedRepo {
    pub repo: String,
    /// None: GitHub does not find it (404), so it is gone, renamed or closed to the login.
    pub reason: Option<String>,
}

/// One project's data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum GithubInbox {
    Items {
        /// `owner/name`, from the project's remotes, `origin` first.
        repos: Vec<String>,
        review_requests: Vec<PrItem>,
        /// How many GitHub has; not all may have been fetched.
        total_review_requests: u64,
        mentions: Vec<PrItem>,
        total_mentions: u64,
        mine: Vec<PrItem>,
        total_mine: u64,
        /// By reason, then the newest first. One about an item listed above marks that item
        /// `unread` instead.
        notifications: Vec<Notification>,
        /// GitHub gives no count.
        more_notifications: bool,
        /// Those of `repos` whose notifications could not be read; the others are listed.
        refused_repos: Vec<RefusedRepo>,
    },
    /// No remote on github.com: there is no global feed.
    NoRepository,
    GitMissing,
    NotRepository,
    /// Too old, a timeout, or another failure.
    GitFailed {
        message: String,
    },
    GhMissing,
    NotLoggedIn,
    /// `reset_at`: seconds since the epoch; None when GitHub does not say (a secondary limit).
    RateLimited {
        reset_at: Option<u64>,
    },
}

/// GitHub's REST `id`, 1 to 20 digits.
pub fn valid_thread_id(id: &str) -> bool {
    (1..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

/// From `https://api.github.com/repos/owner/name`.
fn repo_of_api(url: &str) -> String {
    url.strip_prefix("https://api.github.com/repos/")
        .map(str::to_owned)
        .unwrap_or_default()
}

/// The items and how many GitHub has (`gh api search/issues`).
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

/// `gh api notifications`. A pull request's or issue's API address becomes its github.com page.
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

/// Review requests, mentions, the user's own, the rest.
fn reason_rank(reason: &str) -> u8 {
    match reason {
        "review_requested" => 0,
        "mention" | "team_mention" => 1,
        "author" => 2,
        _ => 3,
    }
}

/// By reason, the newest first within one.
pub fn order_notifications(list: &mut [Notification]) {
    list.sort_by(|a, b| {
        reason_rank(&a.reason)
            .cmp(&reason_rank(&b.reason))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
}

/// The open items matching `qualifiers` in `repos`, the most recently updated first.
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

/// Without a repository nothing is asked at all.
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
    // Anything else GitHub might send is not shown.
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
        // Listed as a review request or the user's own already: not twice.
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
        let mut refused_repos = Vec::new();
        for repo in &repos {
            let path = format!("repos/{repo}/notifications?per_page={MAX_ITEMS}");
            let v = match run_json(gh, &["api", &path]) {
                Ok(v) => v,
                Err(GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m)) => {
                    refused_repos.push((repo.clone(), m));
                    continue;
                }
                Err(all) => return Err(all),
            };
            more_notifications |= v.as_array().map_or(0, Vec::len) >= MAX_ITEMS;
            notifications.extend(
                parse_notifications(&v)
                    .into_iter()
                    .filter(|n| ours(&n.repo)),
            );
        }
        if refused_repos.len() == repos.len() {
            let (repo, why) = refused_repos.swap_remove(0);
            return Err(GhError::Failed(format!("{repo}: {why}")));
        }
        // It marks that item unread instead.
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
            refused_repos: refused_repos
                .into_iter()
                .map(|(repo, why)| RefusedRepo {
                    repo,
                    reason: (!why.contains("(HTTP 404)")).then_some(why),
                })
                .collect(),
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

/// True when `n` is about one of `items`.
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

/// From `gh api rate_limit`: the latest `reset` of the limits with nothing left; None for a
/// secondary limit.
pub fn parse_rate_limit_reset(v: &Value) -> Option<u64> {
    v["resources"]
        .as_object()?
        .values()
        .filter(|r| r["remaining"].as_u64() == Some(0))
        .filter_map(|r| r["reset"].as_u64())
        .max()
}

/// Asking does not count against the limit.
pub(super) fn rate_limit_reset(gh: &Path) -> Option<u64> {
    run_json(gh, &["api", "rate_limit"])
        .ok()
        .and_then(|v| parse_rate_limit_reset(&v))
}

/// No Git, no repository or a Git failure is said as such, not as "no GitHub repository".
fn inbox_for_remotes(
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

pub fn inbox_for_asked(
    asked: crate::github_repos::Asked,
    gh: Option<&Path>,
    ssh_hostname: SshHostname,
) -> Result<GithubInbox, String> {
    use crate::github_repos::Asked;
    match asked {
        Asked::Root(remotes) => inbox_for_remotes(remotes, gh, ssh_hostname),
        Asked::Found(repos) => inbox_using(gh, &repos),
    }
}

/// For "Mark all as read"; none when they cannot be read.
pub fn asked_repos(asked: crate::github_repos::Asked, ssh_hostname: SshHostname) -> Vec<String> {
    use crate::github_repos::Asked;
    match asked {
        Asked::Root(Ok(crate::git::RemoteList::Remotes(remotes))) => {
            project_repos_via(&remotes, ssh_hostname)
        }
        Asked::Found(repos) => repos,
        Asked::Root(_) => Vec::new(),
    }
}
