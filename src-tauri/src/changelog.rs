//! The Changelog widget's data (REQ-CHG-01, AC-M12-05, -06, T-M12-03): the authored
//! `<aiws>/changelog/changelog.md` (its place only — Kodare writes no changelog text) and the verified commits since
//! the most recent tag reachable from HEAD.

use std::path::Path;

use serde::Serialize;

use crate::aiws::context::Base;
use crate::fs::guard::FileRef;

/// Commits listed at most (AC-M12-05).
pub const CHANGELOG_COMMITS: usize = 200;

/// What the Changelog widget shows (`changelog_read`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogView {
    /// `<aiws>/changelog/changelog.md` with its root (the project's, or the AI workspace's outside it, T-M5-06) when it
    /// is a file there (authored text).
    pub changelog: Option<FileRef>,
    /// The AI workspace folder: its path in the project, else its absolute path (shown in the hint when there is no
    /// changelog).
    pub aiws: String,
    /// The commits since the most recent tag reachable from HEAD (None with `git_error`).
    pub git: Option<crate::git::GitLog>,
    pub git_error: Option<String>,
}

/// The project's Changelog with its AI workspace shown as `shown` and read under `aiws` (None: it cannot be read).
pub fn view(root: &Path, shown: &str, aiws: Option<&Base>) -> ChangelogView {
    let (git, git_error) =
        match crate::git::log(root, crate::git::LogRange::SinceTag(CHANGELOG_COMMITS)) {
            Ok(log) => (Some(log), None),
            Err(e) => (None, Some(e.0)),
        };
    ChangelogView {
        changelog: aiws.and_then(|b| b.file(Path::new("changelog/changelog.md"))),
        aiws: shown.to_owned(),
        git,
        git_error,
    }
}

#[tauri::command]
pub async fn changelog_read(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> crate::error::AppResult<ChangelogView> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        view(&root, &ctx.shown(), ctx.base.as_ref())
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))
}
