//! The Changelog widget's data (REQ-CHG-01, AC-M12-05, -06, T-M12-03): the verified commits since the most recent tag
//! reachable from HEAD, or — the release picker (T-INV-44, WA-33, DEC-000014 `changelog_scope`) — the commits of one
//! release tag since the tag before it; the tags to pick from; and the project's github.com repository for the rows'
//! "Open on GitHub". The curated `<aiws>/changelog/changelog.md` is not linked (D-094) and no longer looked up
//! (WA-32). A Git failure is the command's error, so the widget keeps the list it has, marked stale (WA-32).

use std::path::Path;

use serde::Serialize;

/// Commits listed at most (AC-M12-05).
pub const CHANGELOG_COMMITS: usize = 200;
/// Tags the release picker offers at most (the newest).
pub const CHANGELOG_TAGS: usize = 50;

/// What the Changelog widget shows (`changelog_read`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogView {
    /// The commits of the range: since the most recent tag reachable from HEAD (`release` None), or those of
    /// `release` since the tag before it (`tag` in the list names the tag it starts after).
    pub git: crate::git::GitLog,
    /// The release tag whose commits are listed; None: the unreleased commits.
    pub release: Option<String>,
    /// The tags reachable from HEAD, newest first, at most [`CHANGELOG_TAGS`] (the release picker's choices).
    pub tags: Vec<crate::git::Tag>,
    /// The project's github.com repository (`owner/name`; the `origin` remote first), for links to commits and
    /// releases; None when it has none.
    pub github: Option<String>,
}

/// The Changelog of the repository `root` is in: the unreleased commits (`release` None) or those of release tag
/// `release`, with `github` naming the project's GitHub repository. A Git failure, or a release tag that is gone, is
/// an error.
pub fn view(
    root: &Path,
    release: Option<&str>,
    github: Option<String>,
) -> Result<ChangelogView, crate::git::GitError> {
    use crate::git::{GitLog, LogRange};
    let range = match release {
        Some(tag) => LogRange::Release(tag, CHANGELOG_COMMITS),
        None => LogRange::SinceTag(CHANGELOG_COMMITS),
    };
    let git = crate::git::log(root, range)?;
    let tags = match git {
        GitLog::Commits { .. } => crate::git::tags(root, CHANGELOG_TAGS)?,
        GitLog::NotRepository | GitLog::GitMissing => Vec::new(),
    };
    Ok(ChangelogView {
        git,
        release: release.map(str::to_owned),
        tags,
        github,
    })
}

/// The project's github.com repository from its remotes (as the GitHub widget finds it; none when they cannot be
/// read: the Changelog does not fail over a link).
pub fn github_repo(root: &Path) -> Option<String> {
    match crate::git::read_remotes(root) {
        Ok(crate::git::RemoteList::Remotes(remotes)) => {
            crate::github::project_repos_via(&remotes, &crate::github::ssh_lookup())
                .into_iter()
                .next()
        }
        _ => None,
    }
}

/// The project's Changelog (`changelog_read`): `release` None for the unreleased commits, else a tag's name.
#[tauri::command]
pub async fn changelog_read(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    release: Option<String>,
) -> crate::error::AppResult<ChangelogView> {
    if release
        .as_deref()
        .is_some_and(|t| !crate::git::usable_tag(t))
    {
        return Err(crate::error::AppError::Invalid("not a tag name".into()));
    }
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let github = github_repo(&root);
        view(&root, release.as_deref(), github)
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))?
    .map_err(|e| crate::error::AppError::Unavailable(readable(&e.0)))
}

/// A Git failure as the widget says it: a message that names Git starts with a capital ("Git log failed: …", "Git
/// 2.25.0 or newer is needed, …"), any other is said to come from Git ("Git: the tag v1 was not found").
pub fn readable(message: &str) -> String {
    match message.strip_prefix("git") {
        Some(rest) if rest.starts_with([' ', ':']) => format!("Git{rest}"),
        _ if message.starts_with("Git ") || message.starts_with("Git:") => message.to_owned(),
        _ => format!("Git: {message}"),
    }
}
