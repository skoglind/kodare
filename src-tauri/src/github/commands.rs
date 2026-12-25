//! The Tauri commands of the GitHub source. Everything written on GitHub is written as the user,
//! after a preview, a confirmation or a click.

use super::{
    asked_repos, comment_using, find_gh, inbox_for_asked, mark_read_using, mark_repos_read_using,
    pull_request_using, reply_using, resolve_using, ssh_lookup, GithubInbox, MarkReadResult,
    PullRequestResult, RepoRead, WriteResult,
};
use crate::error::{AppError, AppResult};
use crate::proc;

#[tauri::command]
pub async fn github_inbox(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<GithubInbox> {
    let root = registry.root(&id)?;
    proc::blocking(move || {
        let ssh = ssh_lookup();
        inbox_for_asked(
            crate::github_repos::asked(&root, &ssh),
            find_gh().as_deref(),
            &ssh,
        )
    })
    .await?
    .map_err(AppError::Unavailable)
}

/// `id`: the project it is opened in.
#[tauri::command]
pub async fn github_pr(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    repo: String,
    number: u64,
) -> AppResult<PullRequestResult> {
    let root = registry.root(&id).ok();
    proc::blocking(move || pull_request_using(find_gh().as_deref(), &repo, number, root.as_deref()))
        .await?
        .map_err(AppError::Unavailable)
}

#[tauri::command]
pub async fn github_reply(thread: String, body: String) -> AppResult<WriteResult> {
    proc::blocking(move || reply_using(find_gh().as_deref(), &thread, &body)).await
}

#[tauri::command]
pub async fn github_resolve(thread: String, resolved: bool) -> AppResult<WriteResult> {
    proc::blocking(move || resolve_using(find_gh().as_deref(), &thread, resolved)).await
}

#[tauri::command]
pub async fn github_comment(subject: String, body: String) -> AppResult<WriteResult> {
    proc::blocking(move || comment_using(find_gh().as_deref(), &subject, &body)).await
}

#[tauri::command]
pub async fn github_mark_read(threads: Vec<String>) -> AppResult<MarkReadResult> {
    proc::blocking(move || mark_read_using(find_gh().as_deref(), &threads)).await
}

/// Only for repositories the widget asks for, read again here.
#[tauri::command]
pub async fn github_mark_all_read(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    repos: Vec<RepoRead>,
) -> AppResult<MarkReadResult> {
    let root = registry.root(&id)?;
    proc::blocking(move || {
        let ssh = ssh_lookup();
        let project_repos = asked_repos(crate::github_repos::asked(&root, &ssh), &ssh);
        mark_repos_read_using(find_gh().as_deref(), &repos, &project_repos)
    })
    .await
}
