//! The project's AI workspace: [`kodare_core::aiws`] with what creates folders and templates, and
//! the Tauri commands.

pub mod create;
pub mod init;

use tauri::State;

pub use kodare_core::aiws::*;

use crate::error::AppResult;
use crate::files::watch::Watches;
use crate::project::registry::Registry;

/// `path` must be what the project resolves to now, else `Changed`. Best effort for the owner
/// marker: the next open tries again.
pub fn create_at(at: &At<'_>, path: &str) -> AppResult<AiwsStatus> {
    let now = current(at, path, "created")?;
    create::create(&now, &at.root)?;
    // The new folder is this project's: its lock and owner record. Best effort: the next write
    // tries again.
    let _ = lock::gate_with(at.locks, &resolve_at(at), &at.project_id, &at.root);
    Ok(status_at(at))
}

/// `path` must be what the project resolves to now, else `Changed`.
pub fn init_structure_at(at: &At<'_>, path: &str) -> AppResult<init::InitReport> {
    let (root, project_id) = (&at.root, &at.project_id);
    let now = current(at, path, "created")?;
    // Another project's AI workspace is not written. Other states are refused by `init_structure`
    // with its own words.
    if now.state == resolve::State::Ok {
        lock::gate_with(at.locks, &now, project_id, root).map_err(lock::Refusal::into_error)?;
    }
    let report = init::init_structure(&now, root)?;
    let _ = marker::ensure(&now, project_id, root);
    Ok(report)
}

/// None unless the AI workspace is `ok`.
#[tauri::command]
pub async fn aiws_rule_updates(
    registry: State<'_, Registry>,
    id: String,
) -> AppResult<Vec<init::RuleUpdate>> {
    let at = registry.at(&id)?;
    crate::proc::blocking(move || {
        let status = status_at(&at);
        if status.state != resolve::State::Ok {
            return Ok(Vec::new());
        }
        init::rule_updates(&status, &at.root)
    })
    .await?
}

#[tauri::command(async)]
pub fn aiws_rule_update_render(
    registry: State<'_, Registry>,
    id: String,
    path: String,
) -> AppResult<crate::managed::init_prompt::RenderedPrompt> {
    let at = registry.at(&id)?;
    init::render_rule_update(&status_at(&at), &at.root, &path)
}

/// Creates nothing. The page asks again whenever the settings were read again: the project's
/// decisions watch follows the AI workspace here too.
#[tauri::command]
pub async fn aiws_status(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
) -> AppResult<AiwsStatus> {
    let at = registry.at(&id)?;
    let status = crate::proc::blocking(move || status_at(&at)).await?;
    watches.sync_decisions(&registry, &id);
    Ok(status)
}

type AtPath<T> = fn(&At<'_>, &str) -> AppResult<T>;

/// Off the main thread; then places the project's decisions watch on the AI workspace as it is now.
async fn with_project<T: Send + 'static>(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
    f: AtPath<T>,
) -> AppResult<T> {
    let at = registry.at(&id)?;
    kodare_core::project::held::check(&at.root)?;
    let done = crate::proc::blocking(move || f(&at, &path)).await?;
    watches.sync_decisions(&registry, &id);
    done
}

/// The only way it is created: the user's explicit action. `path` as `aiws_status` returned it.
#[tauri::command]
pub async fn aiws_create(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    with_project(registry, watches, id, path, create_at).await
}

/// The user's explicit action. `path` as `aiws_status` returned it.
#[tauri::command]
pub async fn aiws_init_structure(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<init::InitReport> {
    with_project(registry, watches, id, path, init_structure_at).await
}

/// Kodare's record forgets the previous location `path`; the folder is not touched.
#[tauri::command]
pub async fn aiws_dismiss_previous(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    with_project(registry, watches, id, path, dismiss_previous_at).await
}

/// The owner record names this project from now on: the user's explicit action after a sharing
/// warning or an unusable record.
#[tauri::command]
pub async fn aiws_take_ownership(
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    id: String,
    path: String,
) -> AppResult<AiwsStatus> {
    with_project(registry, watches, id, path, take_ownership_at).await
}
