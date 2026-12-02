//! Tauri commands for project lifecycle. Thin wrappers over [`Registry`]. `async` so file I/O runs off the
//! main (UI) thread.

use std::path::PathBuf;

use tauri::State;

use super::registry::{OpenResult, Registry};
use super::state::ProjectState;
use crate::error::AppResult;

/// Opens a project. A newly opened one also gets its AI workspace's owner marker where D-117 says so, and the notice
/// for a moved project, a shared AI workspace or an unusable owner record (T-M5-03).
/// Its AI workspace's decisions and tasks folders are watched by the backend from here until it closes (T-DEC-06,
/// T-TASK-c), and its decisions and tasks states kept (T-M6-06, T-TASK-c).
#[tauri::command(async)]
pub fn project_open(
    registry: State<'_, Registry>,
    watches: State<'_, crate::fs::watch::Watches>,
    decisions: State<'_, crate::decisions::Decisions>,
    tasks: State<'_, crate::tasks::Tasks>,
    path: String,
) -> AppResult<OpenResult> {
    let mut result = registry.open(&PathBuf::from(path))?;
    if !result.already_open {
        // Changes another computer makes on a network file system are not seen by inotify (BL-12, gap M4-09).
        if let Some(kind) = crate::platform::filesystem::network_fs(&PathBuf::from(&result.root)) {
            result.notices.push(format!(
                "{} is on a network file system ({kind}): changes made on another computer may not show in Kodare \
                 until you refresh (F5 in the Explorer) or reopen the file.",
                result.root
            ));
        }
        result.notices.extend(crate::aiws::on_open(
            &PathBuf::from(&result.root),
            &result.project_id,
        ));
    }
    watches.sync_decisions(&registry, &result.id);
    decisions.open(&registry, &watches, &result.id);
    tasks.open(&registry, &watches, &result.id);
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

/// Releases the project (and its AI workspace's lock) and kills exactly its terminals (AC-M2-06).
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn project_close(
    registry: State<'_, Registry>,
    terminals: State<'_, crate::pty::manager::PtyManager>,
    searches: State<'_, crate::search::commands::Searches>,
    watches: State<'_, crate::fs::watch::Watches>,
    pages: State<'_, crate::page::PageTokens>,
    decisions: State<'_, crate::decisions::Decisions>,
    tasks: State<'_, crate::tasks::Tasks>,
    id: String,
) -> AppResult<()> {
    // Settings kept for this project's file are not brought back when it opens again (F-T-M4-05-07).
    if let Ok(root) = registry.root(&id) {
        crate::settings::forget(&crate::settings::project_settings_path(&root));
        crate::settings::forget(&crate::settings::shared_config_path(&root));
        // Its AI workspace is free for another project again (H9, T-M5-06).
        crate::aiws::lock::Locks::global().release(&root);
    }
    let result = registry.close(&id);
    terminals.kill_project(&id);
    searches.cancel_project(&id);
    watches.remove_project(&id);
    decisions.close(&id);
    tasks.close(&id);
    pages.forget(&id);
    result
}
