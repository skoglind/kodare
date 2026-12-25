//! "Show in file manager": the desktop's file manager shows the entry, else its folder is opened
//! with the default program. Kodare starts no process itself.

use std::path::{Path, PathBuf};

use tauri::State;

use crate::aiws::select_root;
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_entry, Access, RootKind};
use crate::fs::relpath;
use crate::percent::file_uri;
use crate::project::registry::Registry;

/// For the fallback, when selecting the item failed.
const FOLDER_LAUNCH_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

/// The entry itself (a link as the link) and the folder holding it; the root shows itself in its
/// parent.
pub fn locate(root: &Path, path: &str) -> AppResult<(PathBuf, PathBuf)> {
    let root = root.to_path_buf();
    let rel = relpath::decode(path)?;
    if rel.as_os_str().is_empty() {
        let parent = root.parent().unwrap_or(&root).to_path_buf();
        return Ok((root, parent));
    }
    let entry = resolve_entry(&root, &rel)?;
    Ok((entry.path, entry.parent))
}

/// `path` is relative to `root` (absent: the project) and guarded.
#[tauri::command]
pub async fn reveal_in_file_manager(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<()> {
    let project = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let kind = root.unwrap_or_default();
    let (target, folder) = crate::proc::blocking(move || {
        let root = select_root(&project, kind, Access::Read, || {
            crate::aiws::resolve_for(&project, &project_id)
        })?;
        locate(&root, &path)
    })
    .await??;
    show(target, folder).await
}

/// `target` is absolute and already guarded, or a worktree outside the project.
pub async fn show(target: PathBuf, folder: PathBuf) -> AppResult<()> {
    let shown =
        crate::proc::blocking(move || crate::platform::desktop::show_items(&file_uri(&target)))
            .await?;
    let Err(first) = shown else {
        return Ok(());
    };
    let opened =
        crate::platform::desktop::launch_uri(file_uri(&folder), FOLDER_LAUNCH_WITHIN).await;
    opened.map_err(|second| {
        AppError::Unavailable(format!(
            "no file manager could be asked to show it ({first}; {second})"
        ))
    })
}
