//! The Tauri commands for the project's `.kodare/.gitignore`.

pub use kodare_core::project::gitignore::*;

use crate::error::AppResult;

/// Adds the `config.json` exception after the user confirmed the preview. `current`: the text
/// shown; null: there was no file.
#[tauri::command(async)]
pub fn project_gitignore_share(
    registry: tauri::State<'_, super::registry::Registry>,
    id: String,
    current: Option<String>,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    kodare_core::project::held::check(&root)?;
    share(&root, current.as_deref())
}

/// Shares exactly the items `shared` in Git, in the Kodare layout, after the user saw `current`
/// (null: there was no file).
#[tauri::command(async)]
pub fn project_layout_share(
    registry: tauri::State<'_, super::registry::Registry>,
    id: String,
    shared: Vec<String>,
    current: Option<String>,
) -> AppResult<kodare_core::project::layout::ShareStatus> {
    let root = registry.root(&id)?;
    kodare_core::project::held::check(&root)?;
    kodare_core::project::layout::share(&root, &shared, current.as_deref())
}
