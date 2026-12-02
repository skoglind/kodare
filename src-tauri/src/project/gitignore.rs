//! The project's `.kodare/.gitignore` and the shareable `config.json` (Q2, D-132): the Tauri command. The status and
//! the change live in [`kodare_core::project::gitignore`] (T-DEC-01) and are re-exported here.

pub use kodare_core::project::gitignore::*;

use crate::error::AppResult;

/// Adds the `config.json` exception to project `id`'s `.kodare/.gitignore` after the user confirmed the preview from
/// `settings_load` (`current`: the text shown; null: there was no file). Changes nothing else.
#[tauri::command(async)]
pub fn project_gitignore_share(
    registry: tauri::State<'_, super::registry::Registry>,
    id: String,
    current: Option<String>,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    share(&root, current.as_deref())
}

/// Shares exactly the items `shared` of project `id`'s `.kodare/` in Git (the Kodare layout, TASK-000078, DEC-000025):
/// rewrites `.kodare/.gitignore` after the user saw `current` (null: there was no file). Returns the status after it.
#[tauri::command(async)]
pub fn project_layout_share(
    registry: tauri::State<'_, super::registry::Registry>,
    id: String,
    shared: Vec<String>,
    current: Option<String>,
) -> AppResult<kodare_core::project::layout::ShareStatus> {
    let root = registry.root(&id)?;
    kodare_core::project::layout::share(&root, &shared, current.as_deref())
}
