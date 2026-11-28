//! Project trust (D-135): the Tauri commands. The record and its readers live in [`kodare_core::project_trust`]
//! (T-DEC-01) and are re-exported here.

use tauri::State;

pub use kodare_core::project_trust::*;

use crate::error::AppResult;
use crate::project::registry::Registry;

/// Whether the user trusts the open project `id` (D-135).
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

/// Trusts (or stops trusting) the open project `id` at its current root: the user's explicit action in the notice or
/// in Settings › Project (D-135).
#[tauri::command(async)]
pub fn project_trust_set(
    registry: State<'_, Registry>,
    id: String,
    trusted: bool,
) -> AppResult<ProjectTrust> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    set_at(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
        trusted,
    )
}
