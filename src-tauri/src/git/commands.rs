//! The Tauri commands of the Git source; the work runs off the async runtime.

use std::path::Path;

use super::{
    blame, changes, commit, commit_diff, diff, git_blocking, history, read_remotes, repo_path,
    status, valid_hash, CommitDetail, CommitDiff, DiffScope, FileBlame, FileDiff, GitChanges,
    GitError, GitLog, GitStatus, RemoteList,
};
use crate::fs::relpath;

/// As the GitHub widget finds it. None when the remotes cannot be read: a commit then opens without
/// the link.
fn github_repo(root: &Path) -> Option<String> {
    match read_remotes(root) {
        Ok(RemoteList::Remotes(remotes)) => {
            crate::github::project_repos_via(&remotes, &crate::github::ssh_lookup())
                .into_iter()
                .next()
        }
        _ => None,
    }
}

#[tauri::command]
pub async fn git_commit(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    hash: String,
) -> crate::error::AppResult<CommitDetail> {
    if !valid_hash(&hash) {
        return Err(crate::error::AppError::Invalid("not a commit hash".into()));
    }
    let root = registry.root(&id)?;
    git_blocking(move || {
        let mut detail = commit(&root, &hash)?;
        if let CommitDetail::Commit(info) = &mut detail {
            info.github = github_repo(&root);
        }
        Ok(detail)
    })
    .await
}

/// `path` and `from`: wire paths relative to the repository's top level.
#[tauri::command]
pub async fn git_commit_diff(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    hash: String,
    path: String,
    from: Option<String>,
) -> crate::error::AppResult<CommitDiff> {
    if !valid_hash(&hash) {
        return Err(crate::error::AppError::Invalid("not a commit hash".into()));
    }
    let file = relpath::decode(&path)?;
    let from = from.as_deref().map(relpath::decode).transpose()?;
    let invalid = |e: GitError| crate::error::AppError::Invalid(e.0);
    repo_path(&file).map_err(invalid)?;
    if let Some(f) = &from {
        repo_path(f).map_err(invalid)?;
    }
    let root = registry.root(&id)?;
    git_blocking(move || commit_diff(&root, &hash, &file, from.as_deref())).await
}

/// `path`: a wire path, empty for the project folder.
#[tauri::command]
pub async fn git_history(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
) -> crate::error::AppResult<GitLog> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    git_blocking(move || history(&root, &rel)).await
}

#[tauri::command]
pub async fn git_status(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> crate::error::AppResult<GitStatus> {
    let root = registry.root(&id)?;
    git_blocking(move || status(&root)).await
}

#[tauri::command]
pub async fn git_changes(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> crate::error::AppResult<GitChanges> {
    let root = registry.root(&id)?;
    git_blocking(move || changes(&root)).await
}

/// `scope` absent: [`DiffScope::All`].
#[tauri::command]
pub async fn git_diff(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
    scope: Option<DiffScope>,
) -> crate::error::AppResult<FileDiff> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    let scope = scope.unwrap_or_default();
    git_blocking(move || diff(&root, &rel, scope)).await
}

#[tauri::command]
pub async fn git_blame(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
) -> crate::error::AppResult<FileBlame> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    git_blocking(move || blame(&root, &rel)).await
}
