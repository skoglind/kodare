//! The project's AI workspace (REQ-AIW-01..07, ADR-0007, M5): the resolver, owner record, write gate and lock live in
//! [`kodare_core::aiws`] (T-DEC-01) and are re-exported here, so `crate::aiws::…` names them; the app adds what
//! creates folders and templates ([`create`], [`init`]) and the Tauri commands.

pub mod create;
pub mod init;

use std::path::Path;

use tauri::State;

pub use kodare_core::aiws::*;

use crate::error::{AppError, AppResult};
use crate::fs::watch::Watches;
use crate::project::registry::Registry;

/// "Create" (T-M5-04, REQ-AIW-05): creates the missing AI workspace at `path` — which must be the path the project
/// resolves to now (`Changed` otherwise) — and writes its owner marker (D-117; best effort: the next open tries
/// again). Refused, with the state, unless it is `missing`. Returns the status after it.
pub fn create_at(
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<AiwsStatus> {
    let now = current(root, project_id, path, config_dir, home, "created")?;
    create::create(&now, root)?;
    // The new folder is this project's: its lock and owner record (D-117, H9; best effort, the next write tries
    // again).
    let created = resolve_at(root, project_id, config_dir, home);
    let _ = lock::gate(&created, project_id, root);
    Ok(status_at(root, project_id, config_dir, home))
}

/// "Initialize structure" (T-M5-05, REQ-AIW-09, AC-M5-10): creates the standard folders and Kodare's templates where
/// missing in the AI workspace at `path` — which must be the path the project resolves to now (`Changed` otherwise)
/// and be `ok` — then writes its owner marker (D-117, D-128; best effort, as after Create, D-129). Returns the report.
pub fn init_structure_at(
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<init::InitReport> {
    let now = current(root, project_id, path, config_dir, home, "created")?;
    // The write gate (H9): another project's AI workspace, or one another open project holds, is not written.
    // Other states are refused by `init_structure` with its own words.
    if now.state == resolve::State::Ok {
        lock::gate(&now, project_id, root).map_err(lock::Refusal::into_error)?;
    }
    let report = init::init_structure(&now, root)?;
    let _ = marker::ensure(&now, project_id, root);
    Ok(report)
}

/// The project's effective AI workspace: value, source, path and state (REQ-AIW-04, T-M5-01), and the location in
/// use before the setting changed (T-M5-04). Creates nothing.
///
/// The frontend asks again whenever the settings were read again (D-136): the project's decisions watch follows the
/// AI workspace here too (T-DEC-06).
#[tauri::command]
pub async fn aiws_status(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
) -> AppResult<AiwsStatus> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let status = tauri::async_runtime::spawn_blocking(move || {
        status_at(
            &root,
            &project_id,
            crate::paths::config_dir().as_deref(),
            resolve::home().as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("AI workspace: {e}")))?;
    watches.sync_decisions(&registry, &id);
    Ok(status)
}

/// One of the `*_at` functions that act on the AI workspace at a path the user saw.
type AtPath = fn(&Path, &uuid::Uuid, &str, Option<&Path>, Option<&Path>) -> AppResult<AiwsStatus>;

/// Runs `f` (one of the `*_at` functions) off the main thread with Kodare's config directory and `$HOME`, then
/// places the project's decisions watch on the AI workspace as it is now (T-DEC-06).
async fn with_project(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
    f: AtPath,
) -> AppResult<AiwsStatus> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let done = tauri::async_runtime::spawn_blocking(move || {
        f(
            &root,
            &project_id,
            &path,
            crate::paths::config_dir().as_deref(),
            resolve::home().as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("AI workspace: {e}")))?;
    watches.sync_decisions(&registry, &id);
    done
}

/// Creates the project's missing AI workspace at `path` (as `aiws_status` returned it): the only way it is created
/// (T-M5-04, AC-M5-04). The user's explicit action.
#[tauri::command]
pub async fn aiws_create(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    with_project(registry, watches, id, path, create_at).await
}

/// "Initialize structure" in the project's AI workspace at `path` (as `aiws_status` returned it; it must be `ok`):
/// creates the missing standard folders and templates, never overwriting anything (T-M5-05). The user's explicit
/// action.
#[tauri::command]
pub async fn aiws_init_structure(
    registry: State<'_, Registry>,
    id: String,
    path: String,
) -> AppResult<init::InitReport> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        init_structure_at(
            &root,
            &project_id,
            &path,
            crate::paths::config_dir().as_deref(),
            resolve::home().as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("AI workspace: {e}")))?
}

/// Dismisses the previous AI workspace location `path` (as `aiws_status`'s `previous` named it, D-119): Kodare's
/// record forgets it; the folder is not touched.
#[tauri::command]
pub async fn aiws_dismiss_previous(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    with_project(registry, watches, id, path, dismiss_previous_at).await
}

/// Confirms the project's AI workspace at `path` (D-112): the user accepted a path its settings name outside the
/// root. `path` must be the one `aiws_status` returned.
#[tauri::command]
pub async fn aiws_confirm(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    with_project(registry, watches, id, path, confirm_at).await
}

/// Takes ownership of the project's AI workspace at `path` (as `aiws_status` returned it): its owner record names
/// this project from now on (T-M5-03). The user's explicit action, after a sharing warning or an unusable record.
#[tauri::command]
pub async fn aiws_take_ownership(
    registry: State<'_, Registry>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        take_ownership_at(
            &root,
            &project_id,
            &path,
            crate::paths::config_dir().as_deref(),
            resolve::home().as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("AI workspace: {e}")))?
}
