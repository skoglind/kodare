//! Project trust (D-135): the Tauri commands. The record and its readers live in [`kodare_core::project_trust`]
//! (T-DEC-01) and are re-exported here.

use kodare_core::platform::os::Canonical;
use tauri::State;

pub use kodare_core::project_trust::*;

use crate::error::AppResult;
use crate::project::registry::Registry;
use crate::terminal_gate::{self, TerminalGate};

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

/// Trusts (or stops trusting) the open project `id` at its current root: the user's explicit action in the notice, the
/// terminal gate's "Trust and start" (T-INV-11) or Settings › Project (D-135). A revoke also forgets the folder as
/// known and started for the terminal gate: its next open asks before the terminals start.
#[tauri::command(async)]
pub fn project_trust_set(
    registry: State<'_, Registry>,
    gate: State<'_, TerminalGate>,
    id: String,
    trusted: bool,
) -> AppResult<ProjectTrust> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    let config = crate::paths::config_dir();
    let after = set_at(config.as_deref(), &project, &root, trusted)?;
    if !trusted {
        let canonical = root.canonical().unwrap_or(root);
        gate.stop(&canonical);
        if let Some(dir) = config.as_deref() {
            terminal_gate::forget(dir, &canonical)?;
        }
    }
    Ok(after)
}
