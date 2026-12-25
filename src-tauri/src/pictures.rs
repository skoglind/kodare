//! The commands of the project's pictures ([`kodare_core::pictures`]).

use std::time::SystemTime;

use tauri::{AppHandle, State};

pub use kodare_core::pictures::*;

use crate::error::{AppError, AppResult};
use crate::fs::relpath;
use crate::platform::trash;
use crate::proc::blocking_result;
use crate::project::registry::Registry;

#[tauri::command]
pub async fn pictures_list(registry: State<'_, Registry>, id: String) -> AppResult<PictureList> {
    let root = registry.root(&id)?;
    blocking_result(move || list(&root)).await
}

#[tauri::command]
pub async fn pictures_keep(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    keep: bool,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    blocking_result(move || kodare_core::pictures::keep(&root, &rel, keep)).await
}

/// Saves the clipboard's picture; its path.
#[tauri::command]
pub async fn pictures_paste(
    app: AppHandle,
    registry: State<'_, Registry>,
    id: String,
) -> AppResult<String> {
    let root = registry.root(&id)?;
    blocking_result(move || {
        let png = crate::clipboard::picture(&app)?
            .ok_or_else(|| AppError::NotFound("the clipboard has no picture".into()))?;
        save(&root, "pasted", &png, SystemTime::now())
    })
    .await
}

/// For how long they are kept is the backend's to read. Returns how many went to the trash.
#[tauri::command]
pub async fn pictures_sweep(registry: State<'_, Registry>, id: String) -> AppResult<usize> {
    let root = registry.root(&id)?;
    blocking_result(move || {
        let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), None);
        let data_home = trash::data_home()
            .ok_or_else(|| AppError::Unavailable("no home directory for the trash".into()))?;
        let swept = sweep(
            &root,
            loaded.settings.pictures.keep_days,
            SystemTime::now(),
            &|rel| trash::trash(&root, rel, &data_home),
        );
        if let Err(e) = &swept {
            crate::diag_warn!("pictures", "kodare: old pictures were not removed: {e}");
        }
        swept
    })
    .await
}
