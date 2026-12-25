//! The fs commands: a project `id`, a wire path relative to its root or, with `root:
//! "aiWorkspace"`, to its AI workspace outside it. Every path goes through the guard. The file work
//! runs on the blocking pool, so no window or command waits for a slow file system.

use std::path::{Path, PathBuf};

use tauri::State;

use super::change::Writable;
use crate::error::{AppError, AppResult};
use crate::fs::exclude::Exclude;
use crate::fs::guard::{self, Access, RootKind};
use crate::fs::list::{self, DirListing};
use crate::fs::ops::Copied;
use crate::fs::read::{self, FileContent, FileStat};
use crate::fs::relpath;
use crate::fs::walk::{self, FileList};
use crate::fs::write::{ExpectedBaseline, WriteOutcome};
use crate::fs::{backup, editorconfig};
use crate::platform::trash;
use crate::proc::blocking_result;
use crate::project::registry::Registry;
use kodare_core::decisions::protect::{is_protocol_name, Protected};

struct Place {
    /// The registry's canonical root.
    project: PathBuf,
    project_id: uuid::Uuid,
    kind: RootKind,
}

impl Place {
    /// The root to read under; a change goes through [`Self::writable`]. Touches the disk (the AI
    /// workspace is resolved now), so call it on the blocking pool.
    fn root(&self) -> AppResult<PathBuf> {
        crate::aiws::select_root(&self.project, self.kind, Access::Read, || {
            crate::aiws::resolve_for(&self.project, &self.project_id)
        })
    }

    fn writable(&self) -> AppResult<Writable> {
        let status = crate::aiws::resolve_for(&self.project, &self.project_id);
        Writable::of(&self.project, self.kind, &status, backup::Store::system())
    }
}

/// `root` absent: the project. The path is decoded.
fn locate(
    registry: &Registry,
    id: &str,
    root: Option<RootKind>,
    path: &str,
) -> AppResult<(Place, PathBuf)> {
    let place = Place {
        project: registry.root(id)?,
        project_id: registry.project_id(id)?,
        kind: root.unwrap_or_default(),
    };
    Ok((place, relpath::decode(path)?))
}

/// The folder a move or copy goes to, decoded. The two roots have their own guards and possibly
/// their own file systems: nothing is moved or copied between them.
pub fn target_dir(
    root: Option<RootKind>,
    to_root: Option<RootKind>,
    to_dir: &str,
) -> AppResult<PathBuf> {
    if root.unwrap_or_default() != to_root.unwrap_or_default() {
        return Err(AppError::Invalid(
            "files cannot be moved or copied between the project and the AI workspace outside it"
                .into(),
        ));
    }
    relpath::decode(to_dir)
}

/// For search and quick open. Read per call, so changed settings apply to the next one. `root` is
/// always the project's: its patterns apply in the AI workspace too.
pub fn exclude_for(root: &Path) -> std::sync::Arc<Exclude> {
    let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), Some(root));
    Exclude::shared(&loaded.settings.explorer.search_patterns())
}

/// For the Explorer: the project's `.kodare/` shows. That of an AI workspace outside it holds only
/// Kodare's records and does not.
pub fn listing_exclude(root: &Path, kind: RootKind) -> std::sync::Arc<Exclude> {
    if !kind.is_project() {
        return exclude_for(root);
    }
    let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), Some(root));
    Exclude::shared(&loaded.settings.explorer.exclude)
}

#[tauri::command]
pub async fn fs_list_dir(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<DirListing> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || {
        let root = place.root()?;
        list::list_dir(&root, &rel, &listing_exclude(&place.project, place.kind))
    })
    .await
}

#[tauri::command]
pub async fn fs_read_file(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    as_text: Option<bool>,
    known_sha256: Option<String>,
) -> AppResult<FileContent> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let as_text = as_text.unwrap_or(false);
    blocking_result(move || {
        let root = place.root()?;
        let content = read::read_file_as(&root, &rel, as_text)?;
        // Only a file whose real name is a protocol file's costs resolving the AI workspace.
        let candidate = guard::resolve_in_root(&root, &rel)
            .ok()
            .and_then(|p| p.file_name().map(is_protocol_name))
            .unwrap_or(false);
        if !candidate {
            return Ok(read::without_known_text(content, known_sha256.as_deref()));
        }
        let status = crate::aiws::resolve_for(&place.project, &place.project_id);
        let protected = Protected::of(&place.project, place.kind, &status);
        Ok(read::mark_protocol(content, &root, &rel, &protected))
    })
    .await
}

/// Raw bytes: an `ArrayBuffer` in the frontend.
#[tauri::command]
pub async fn fs_read_image(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<tauri::ipc::Response> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let bytes = blocking_result(move || read::read_image(&place.root()?, &rel)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn fs_stat(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<FileStat> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || read::stat(&place.root()?, &rel)).await
}

/// `expected`: the baseline the document was read or last saved with. `no_backup`: for the one save
/// the user confirmed after a backup failed.
#[tauri::command]
// A Tauri command's arguments are its IPC message fields.
#[allow(clippy::too_many_arguments)]
pub async fn fs_write_file(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    content: String,
    expected: Option<ExpectedBaseline>,
    force: bool,
    no_backup: Option<bool>,
) -> AppResult<WriteOutcome> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || {
        let no_backup = no_backup == Some(true);
        place
            .writable()?
            .write_file(&rel, &content, expected.as_ref(), force, no_backup)
    })
    .await
}

/// Read before every save too, so a changed `.editorconfig` applies to the next one; `path` need
/// not exist yet.
#[tauri::command]
pub async fn fs_editorconfig(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<editorconfig::EditorConfig> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || editorconfig::for_file(&place.root()?, &rel)).await
}

#[tauri::command]
pub async fn fs_backups(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<Vec<backup::BackupInfo>> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    // By the canonical root actually used: an AI workspace's files have their own series.
    blocking_result(move || {
        let root = place.root()?;
        backup::Store::system().list(&backup::project_scope(&root), &rel)
    })
    .await
}

/// Text to load into the file's tab as unsaved changes.
#[tauri::command]
pub async fn fs_backup_read(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || {
        let root = place.root()?;
        let bytes = backup::Store::system().read(&backup::project_scope(&root), &rel, &name)?;
        String::from_utf8(bytes).map_err(|_| {
            AppError::Binary(format!("the backup of {}", crate::fs::guard::shown(&rel)))
        })
    })
    .await
}

/// An empty file `name` in folder `path`; returns its path.
#[tauri::command]
pub async fn fs_create_file(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || place.writable()?.create_file(&rel, &name)).await
}

/// A folder `name` in folder `path`; returns its path.
#[tauri::command]
pub async fn fs_create_dir(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || place.writable()?.create_dir(&rel, &name)).await
}

/// Within its folder; returns the new path.
#[tauri::command]
pub async fn fs_rename(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    new_name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || place.writable()?.rename(&rel, &new_name)).await
}

#[tauri::command]
pub async fn fs_trash(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<()> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let data_home = trash::data_home()
        .ok_or_else(|| AppError::Unavailable("no home directory for the trash".into()))?;
    blocking_result(move || place.writable()?.trash(&rel, &data_home)).await
}

/// Into the folder `toDir`, which `toRoot` must share with `root`; returns the new path.
#[tauri::command]
pub async fn fs_move(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    to_dir: String,
    to_root: Option<RootKind>,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let to_dir = target_dir(root, to_root, &to_dir)?;
    blocking_result(move || place.writable()?.move_to(&rel, &to_dir)).await
}

/// Into the folder `toDir`, which `toRoot` must share with `root`.
#[tauri::command]
pub async fn fs_copy(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    to_dir: String,
    to_root: Option<RootKind>,
) -> AppResult<Copied> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let to_dir = target_dir(root, to_root, &to_dir)?;
    blocking_result(move || place.writable()?.copy_to(&rel, &to_dir)).await
}

/// Next to it, under a free name.
#[tauri::command]
pub async fn fs_duplicate(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<Copied> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking_result(move || place.writable()?.duplicate(&rel)).await
}

/// For Ctrl+P: the project only, not the AI workspace.
#[tauri::command]
pub async fn fs_list_files(registry: State<'_, Registry>, id: String) -> AppResult<FileList> {
    let root = registry.root(&id)?;
    blocking_result(move || {
        let exclude = exclude_for(&root);
        Ok(walk::list_files(&root, &exclude, walk::MAX_FILES))
    })
    .await
}
