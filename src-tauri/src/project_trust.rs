//! Project trust: the Tauri commands.

use kodare_core::platform::os::Canonical;
use tauri::State;

pub use kodare_core::project_trust::*;

use crate::error::AppResult;
use crate::project::registry::Registry;
use crate::terminal_gate::{self, TerminalGate};

#[tauri::command(async)]
pub fn project_trust_status(registry: State<'_, Registry>, id: String) -> AppResult<ProjectTrust> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    Ok(status_at(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
    ))
}

/// The user's explicit action, for the root the project has now. Once it is trusted Kodare may write in the folder:
/// its own record of the project is made at once, and nothing else. A revoke also forgets the folder for the
/// terminal gate: its next open asks before the terminals start.
#[tauri::command(async)]
pub fn project_trust_set(
    registry: State<'_, Registry>,
    gate: State<'_, TerminalGate>,
    documents_window: State<'_, crate::documents_window::DocumentsWindowHub>,
    id: String,
    trusted: bool,
) -> AppResult<ProjectTrust> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    let config = crate::paths::config_dir();
    let mut after = set_at(config.as_deref(), &project, &root, trusted)?;
    if after.trusted && after.held {
        after.notices = registry.let_go(&id)?;
        after.held = false;
        let at = crate::aiws::At::here(&after.root, project);
        after.notices.extend(crate::aiws::open_at(&at));
    }
    documents_window.trust_changed(&id, after.trusted);
    if !trusted {
        let canonical = root.canonical().unwrap_or(root);
        gate.stop(&canonical);
        if let Some(dir) = config.as_deref() {
            terminal_gate::forget(dir, &canonical)?;
        }
    }
    Ok(after)
}
