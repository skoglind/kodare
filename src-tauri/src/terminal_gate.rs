//! The terminal gate (`kodare_terminals::terminal_gate`), for the page.

use std::path::PathBuf;

use kodare_core::platform::os::Canonical;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;

pub use kodare_terminals::terminal_gate::*;

fn canonical_root(registry: &Registry, id: &str) -> AppResult<(PathBuf, uuid::Uuid)> {
    let root = registry.root(id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    Ok((root, registry.project_id(id)?))
}

#[tauri::command(async)]
pub fn terminal_gate_status(
    registry: State<'_, Registry>,
    gate: State<'_, TerminalGate>,
    id: String,
) -> AppResult<GateStatus> {
    let (root, project) = canonical_root(&registry, &id)?;
    Ok(status_at(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
        &gate,
    ))
}

/// The user's click, for this session, without trusting the project: its next open asks again.
#[tauri::command(async)]
pub fn terminal_gate_start(
    registry: State<'_, Registry>,
    gate: State<'_, TerminalGate>,
    id: String,
) -> AppResult<GateStatus> {
    let (root, project) = canonical_root(&registry, &id)?;
    gate.start(&root);
    Ok(status_at(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
        &gate,
    ))
}
