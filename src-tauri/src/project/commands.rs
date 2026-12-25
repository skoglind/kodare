//! Tauri commands for a project's life. `async` so file I/O runs off the main (UI) thread.

use std::path::PathBuf;

use tauri::{AppHandle, State};

use super::registry::{OpenResult, Registry};
use super::state::ProjectState;
use crate::error::AppResult;

/// What the rest of the app does with a project as it opens and, in order, once the registry has
/// let it go. `lib.rs` fills it in, so that a project does not depend on what is kept for it.
pub struct Lifecycle {
    pub opened: fn(&AppHandle, &str),
    pub closed: &'static [fn(&AppHandle, &Closed)],
}

/// Its session id and, when the registry knew them, its own and its folder.
pub struct Closed {
    pub id: String,
    pub project: Option<uuid::Uuid>,
    pub root: Option<std::path::PathBuf>,
}

/// The backend watches the AI workspace's decisions and tasks folders from here until the project
/// closes.
#[tauri::command(async)]
pub fn project_open(
    app: AppHandle,
    registry: State<'_, Registry>,
    lifecycle: State<'_, Lifecycle>,
    path: String,
) -> AppResult<OpenResult> {
    let config = crate::paths::config_dir();
    let mut result = registry.open_with(&PathBuf::from(path), |project, root| {
        kodare_core::project_trust::is_trusted(config.as_deref(), project, root)
            || crate::terminal_gate::is_known(config.as_deref(), root)
    })?;
    if !result.already_open {
        // inotify does not see changes another computer makes on a network file system.
        if let Some(kind) = crate::platform::filesystem::network_fs(&PathBuf::from(&result.root)) {
            result.notices.push(format!(
                "{} is on a network file system ({kind}): changes made on another computer may not show in Kodare \
                 until you refresh (F5 in the Explorer) or reopen the file.",
                result.root
            ));
        }
        let at = crate::aiws::At::here(&result.root, result.project_id);
        result.notices.extend(crate::aiws::open_at(&at));
    }
    (lifecycle.opened)(&app, &result.id);
    Ok(result)
}

#[tauri::command(async)]
pub fn project_save(
    registry: State<'_, Registry>,
    id: String,
    state: ProjectState,
) -> AppResult<()> {
    registry.save(&id, state)
}

/// Kills exactly the project's terminals.
#[tauri::command(async)]
pub fn project_close(
    app: AppHandle,
    registry: State<'_, Registry>,
    lifecycle: State<'_, Lifecycle>,
    id: String,
) -> AppResult<()> {
    let project = registry.project_id(&id).ok();
    let root = registry.root(&id).ok();
    let result = registry.close(&id);
    let closed = Closed { id, project, root };
    for after in lifecycle.closed {
        after(&app, &closed);
    }
    result
}
