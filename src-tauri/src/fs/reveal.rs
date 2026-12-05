//! "Reveal in file manager" (AC-M3-37, REQ-EXP-16, D-039): asks the desktop's file manager to show an entry
//! ([`crate::platform::desktop::show_items`]). Kodare spawns no process itself; if the call fails, the entry's folder
//! is opened with the default handler.

use std::path::{Path, PathBuf};

use tauri::State;

use super::guard::{resolve_entry, select_root, Access, RootKind};
use super::relpath;
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;

/// `file://` URI of an absolute path: bytes outside the unreserved set and `/` are percent-encoded (a space, `#`
/// and `%` must not end or change the URI).
/// Windows (TASK-000132): `C:\a b` is `file:///C:/a%20b` (the drive's `:` kept), `\\server\share` is
/// `file://server/share`.
pub fn file_uri(path: &Path) -> String {
    #[cfg(unix)]
    let (mut uri, text) = (
        String::from("file://"),
        crate::os_bytes::bytes(path.as_os_str()).to_vec(),
    );
    #[cfg(windows)]
    let (mut uri, text) = {
        let text = path.to_string_lossy().replace('\\', "/");
        match text.strip_prefix("//") {
            Some(unc) => (String::from("file://"), unc.as_bytes().to_vec()),
            None => (String::from("file:///"), text.into_bytes()),
        }
    };
    for (i, &b) in text.iter().enumerate() {
        let drive_colon = cfg!(windows) && i == 1 && b == b':';
        if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) || drive_colon {
            uri.push(b as char);
        } else {
            uri.push_str(&format!("%{b:02X}"));
        }
    }
    uri
}

/// The entry itself (a link is shown as the link) and the folder holding it; the root shows itself in its parent.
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

/// Shows the entry at `path` (relative to `root`, absent = the project; guarded) in the system file manager.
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
    // The AI workspace is resolved on the blocking pool (it touches the disk), like the fs commands (T-M5-02).
    let (target, folder) = tauri::async_runtime::spawn_blocking(move || {
        let root = select_root(&project, kind, Access::Read, || {
            crate::aiws::resolve_for(&project, &project_id)
        })?;
        locate(&root, &path)
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))??;
    show(target, folder).await
}

/// Asks the file manager to show `target` (absolute, already guarded); if that fails, opens `folder` (also used for a
/// worktree outside the project, T-UX-02).
pub async fn show(target: PathBuf, folder: PathBuf) -> AppResult<()> {
    let shown = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::desktop::show_items(&file_uri(&target))
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))?;
    let Err(first) = shown else {
        return Ok(());
    };
    let opened =
        crate::platform::desktop::launch_uri(file_uri(&folder), std::time::Duration::from_secs(5))
            .await;
    opened.map_err(|second| {
        AppError::Unavailable(format!(
            "no file manager could be asked to show it ({first}; {second})"
        ))
    })
}
