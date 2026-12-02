//! The fs commands (AC-M3-09): each takes the project `id` and a wire `path` relative to that project's root — or,
//! with `root: "aiWorkspace"`, to the project's AI workspace outside it (D-114, T-M5-02; absent = the project); the
//! backend looks the root up and every path goes through the guard. The file work runs on the blocking thread pool,
//! so neither the window nor other commands wait for a large read or a slow file system (REQ-DOC-13,
//! F-T-M3-01-05).

use std::path::{Path, PathBuf};

use tauri::State;

use super::exclude::Exclude;
use super::guard::{self, Access, RootKind};
use super::list::{self, DirListing};
use super::read::{self, FileContent, FileStat};
use super::relpath;
use super::walk::{self, FileList};
use super::write::{self, ExpectedBaseline, WriteOutcome};
use super::{backup, editorconfig, ops};
use crate::activity::{Activity, FileAction};
use crate::error::{AppError, AppResult};
use crate::platform::trash;
use crate::project::registry::Registry;
use kodare_core::decisions::protect::{is_protocol_name, Protected};

/// Where a command's paths live: an open project and which of its roots (D-114).
struct Place {
    /// The project's canonical root (the registry's).
    project: PathBuf,
    project_id: uuid::Uuid,
    kind: RootKind,
}

impl Place {
    /// The canonical root the paths are guarded against. The AI workspace is resolved now (its settings, its state
    /// and the user's confirmation, T-M5-01) — called on the blocking pool, as it touches the disk.
    fn root(&self, access: Access) -> AppResult<PathBuf> {
        guard::select_root(&self.project, self.kind, access, || {
            crate::aiws::resolve_for(&self.project, &self.project_id)
        })
    }

    /// The root for a change, with the decisions folder its protocol files are protected in (T-M6-08, F-M6-03): the
    /// AI workspace is resolved once for both.
    fn write_root(&self) -> AppResult<(PathBuf, Protected)> {
        let status = crate::aiws::resolve_for(&self.project, &self.project_id);
        let root = guard::select_root(&self.project, self.kind, Access::Write, || status.clone())?;
        let protected = Protected::of(&self.project, self.kind, &status);
        Ok((root, protected))
    }

    /// Records an Explorer action that succeeded in the project's Activity (T-INV-54).
    fn record(
        &self,
        activity: &Activity,
        action: FileAction,
        path: &str,
        to: Option<&str>,
        folder: bool,
    ) {
        crate::activity::record_file_action(
            activity,
            &self.project,
            self.kind,
            action,
            path,
            to,
            folder,
        );
    }
}

/// The project and root `root` names (absent = the project) and the decoded relative path.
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

/// Refuses moving or copying between the project and its outside AI workspace (D-116): the two roots have their own
/// guards and possibly their own file systems.
pub fn same_root(root: Option<RootKind>, to_root: Option<RootKind>) -> AppResult<()> {
    if root.unwrap_or_default() != to_root.unwrap_or_default() {
        return Err(AppError::Invalid(
            "files cannot be moved or copied between the project and the AI workspace outside it"
                .into(),
        ));
    }
    Ok(())
}

/// Runs file work on the blocking pool.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Io(format!("file operation failed: {e}")))?
}

/// The project's effective exclude globs (global + project settings, and `.kodare/` unless `explorer.showKodareFolder`,
/// TASK-000078; their notices are shown by `settings_load`).
/// Read per call, so a changed settings file applies to the next listing (T-M4-05); compiled once per pattern list.
/// `root` is always the project's: its patterns apply under the AI workspace too (T-M5-02).
pub fn exclude_for(root: &Path) -> std::sync::Arc<Exclude> {
    let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), Some(root));
    Exclude::shared(&loaded.settings.explorer.patterns())
}

/// What search and Ctrl+P leave out besides `showExcluded`: the exclude globs as [`exclude_for`], and whether the
/// project includes Git-ignored files (`search.includeIgnored`, D-137; read per call like the globs).
pub fn search_filter_for(root: &Path) -> (std::sync::Arc<Exclude>, bool) {
    let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), Some(root));
    (
        Exclude::shared(&loaded.settings.explorer.patterns()),
        loaded.settings.search.include_ignored,
    )
}

#[tauri::command]
pub async fn fs_list_dir(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    show_excluded: bool,
) -> AppResult<DirListing> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking(move || {
        let root = place.root(Access::Read)?;
        list::list_dir(&root, &rel, &exclude_for(&place.project), show_excluded)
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
) -> AppResult<FileContent> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let as_text = as_text.unwrap_or(false);
    blocking(move || {
        let root = place.root(Access::Read)?;
        let content = read::read_file_as(&root, &rel, as_text)?;
        // Only a file whose real name is a protocol file's costs resolving the AI workspace (T-M6-08, F-M6-03).
        let candidate = guard::resolve_in_root(&root, &rel)
            .ok()
            .and_then(|p| p.file_name().map(is_protocol_name))
            .unwrap_or(false);
        if !candidate {
            return Ok(content);
        }
        let status = crate::aiws::resolve_for(&place.project, &place.project_id);
        let protected = Protected::of(&place.project, place.kind, &status);
        Ok(read::mark_protocol(content, &root, &rel, &protected))
    })
    .await
}

/// Raw image bytes (an `ArrayBuffer` in the frontend, shown through a `blob:` URL).
#[tauri::command]
pub async fn fs_read_image(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<tauri::ipc::Response> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let bytes = blocking(move || read::read_image(&place.root(Access::Read)?, &rel)).await?;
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
    blocking(move || read::stat(&place.root(Access::Read)?, &rel)).await
}

/// Saves a document (AC-M3-08, ADR-0004): `expected` is the baseline it was read or last saved with. The file it
/// replaces is backed up first (REQ-DOC-25); `no_backup` skips that, for the one save the user confirmed after a
/// backup failed (J15, D-144).
#[tauri::command]
// A Tauri command's arguments are its IPC message fields (T-M5-02 added `root`).
#[allow(clippy::too_many_arguments)]
pub async fn fs_write_file(
    registry: State<'_, Registry>,
    activity: State<'_, crate::activity::Activity>,
    id: String,
    path: String,
    root: Option<RootKind>,
    content: String,
    expected: Option<ExpectedBaseline>,
    force: bool,
    no_backup: Option<bool>,
) -> AppResult<WriteOutcome> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let activity = activity.inner().clone();
    blocking(move || {
        let (root, protected) = place.write_root()?;
        protected.check_write(&root, &rel)?;
        let store = backup::Store::system();
        let outcome = write::write_file_backed_up(
            &root,
            &rel,
            &content,
            expected.as_ref(),
            force,
            (no_backup != Some(true)).then_some(&store),
        )?;
        // A saved document is a Kodare event in the project's Activity (T-M12-01), also one in its AI workspace.
        crate::activity::record_write_in(&activity, &place.project, place.kind, &path, &outcome);
        Ok(outcome)
    })
    .await
}

/// What the project's `.editorconfig` files say about document `path` (T-INV-77, DOC-07, D-285): read when a tab
/// shows it and before every save, so a changed `.editorconfig` applies to the next save. Bounded and read through
/// the guard (editorconfig.rs); `path` need not exist yet (a Save as target).
#[tauri::command]
pub async fn fs_editorconfig(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<editorconfig::EditorConfig> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking(move || editorconfig::for_file(&place.root(Access::Read)?, &rel)).await
}

/// The backups of a file, newest first (REQ-DOC-25).
#[tauri::command]
pub async fn fs_backups(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<Vec<backup::BackupInfo>> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    // Backups are keyed by the canonical root actually used: an AI workspace's files have their own series (T-M5-02).
    blocking(move || {
        let root = place.root(Access::Read)?;
        backup::Store::system().list(&backup::project_scope(&root), &rel)
    })
    .await
}

/// One backup of a file as text, to load into its tab as unsaved changes (REQ-DOC-25).
#[tauri::command]
pub async fn fs_backup_read(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking(move || {
        let root = place.root(Access::Read)?;
        let bytes = backup::Store::system().read(&backup::project_scope(&root), &rel, &name)?;
        String::from_utf8(bytes)
            .map_err(|_| AppError::Binary(format!("the backup of {}", super::guard::shown(&rel))))
    })
    .await
}

/// New empty file `name` in directory `path`; returns its path (AC-M3-03).
#[tauri::command]
pub async fn fs_create_file(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking(move || {
        let (root, protected) = place.write_root()?;
        protected.check_new(&root, &rel, std::ffi::OsStr::new(&name))?;
        ops::create_file(&root, &rel, &name)
    })
    .await
}

/// New directory `name` in directory `path`; returns its path (AC-M3-03).
#[tauri::command]
pub async fn fs_create_dir(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking(move || {
        let (root, protected) = place.write_root()?;
        protected.check_new(&root, &rel, std::ffi::OsStr::new(&name))?;
        ops::create_dir(&root, &rel, &name)
    })
    .await
}

/// Renames `path` within its directory; returns the new path (AC-M3-04). Recorded in the project's Activity
/// (`file.renamed`, T-INV-54).
#[tauri::command]
pub async fn fs_rename(
    registry: State<'_, Registry>,
    activity: State<'_, Activity>,
    id: String,
    path: String,
    root: Option<RootKind>,
    new_name: String,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let activity = activity.inner().clone();
    blocking(move || {
        let (root, protected) = place.write_root()?;
        let folder = crate::activity::is_folder(&root, &rel);
        let to = ops::rename_protected(&root, &rel, &new_name, &protected)?;
        // The backups follow the new name (BL-12, F-M4-R-06).
        backup::Store::system().follow_rename(
            &backup::project_scope(&root),
            &rel,
            &relpath::decode(&to).unwrap_or_else(|_| PathBuf::from(&to)),
        );
        place.record(&activity, FileAction::Renamed, &path, Some(&to), folder);
        Ok(to)
    })
    .await
}

/// Moves `path` to the desktop trash (AC-M3-05). Recorded in the project's Activity (`file.trashed`, T-INV-54).
#[tauri::command]
pub async fn fs_trash(
    registry: State<'_, Registry>,
    activity: State<'_, Activity>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<()> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    let data_home = trash::data_home()
        .ok_or_else(|| AppError::Unavailable("no home directory for the trash".into()))?;
    let activity = activity.inner().clone();
    blocking(move || {
        let (root, protected) = place.write_root()?;
        protected.check_entry(&root, &rel)?;
        let folder = crate::activity::is_folder(&root, &rel);
        trash::trash(&root, &rel, &data_home)?;
        place.record(&activity, FileAction::Trashed, &path, None, folder);
        Ok(())
    })
    .await
}

/// Moves `path` into directory `toDir` (relative, guarded); returns the new path (AC-M3-28). `toDir` is under
/// `toRoot` (absent = the project), which must be `root` (D-116). Recorded in the project's Activity (`file.moved`,
/// T-INV-54).
#[tauri::command]
// A Tauri command's arguments are its IPC message fields.
#[allow(clippy::too_many_arguments)]
pub async fn fs_move(
    registry: State<'_, Registry>,
    activity: State<'_, Activity>,
    id: String,
    path: String,
    root: Option<RootKind>,
    to_dir: String,
    to_root: Option<RootKind>,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    same_root(root, to_root)?;
    let to_dir = relpath::decode(&to_dir)?;
    let activity = activity.inner().clone();
    blocking(move || {
        let (root, protected) = place.write_root()?;
        let folder = crate::activity::is_folder(&root, &rel);
        let to = ops::move_protected(&root, &rel, &to_dir, &protected)?;
        // The backups follow the move (BL-12, F-M4-R-06).
        backup::Store::system().follow_rename(
            &backup::project_scope(&root),
            &rel,
            &relpath::decode(&to).unwrap_or_else(|_| PathBuf::from(&to)),
        );
        place.record(&activity, FileAction::Moved, &path, Some(&to), folder);
        Ok(to)
    })
    .await
}

/// Copies `path` into directory `toDir` (relative, guarded); returns the copy's path (AC-M3-29). `toDir` is under
/// `toRoot` (absent = the project), which must be `root` (D-116).
#[tauri::command]
pub async fn fs_copy(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
    to_dir: String,
    to_root: Option<RootKind>,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    same_root(root, to_root)?;
    let to_dir = relpath::decode(&to_dir)?;
    blocking(move || {
        let (root, protected) = place.write_root()?;
        ops::copy_protected(&root, &rel, &to_dir, &protected)
    })
    .await
}

/// A copy of `path` next to it under a free name; returns its path (AC-M3-29, D-035).
#[tauri::command]
pub async fn fs_duplicate(
    registry: State<'_, Registry>,
    id: String,
    path: String,
    root: Option<RootKind>,
) -> AppResult<String> {
    let (place, rel) = locate(&registry, &id, root, &path)?;
    blocking(move || ops::duplicate(&place.root(Access::Write)?, &rel)).await
}

/// Every file under the root for Ctrl+P, breadth-first, Explorer filter, capped (AC-M3-32). Takes no path: it always
/// lists from the project root (the AI workspace is not part of Ctrl+P in M5, D-115).
#[tauri::command]
pub async fn fs_list_files(
    registry: State<'_, Registry>,
    id: String,
    show_excluded: bool,
) -> AppResult<FileList> {
    let root = registry.root(&id)?;
    blocking(move || {
        let (exclude, include_ignored) = search_filter_for(&root);
        Ok(walk::list_files(
            &root,
            walk::Filter {
                exclude: &exclude,
                show_excluded,
                include_ignored,
            },
            walk::MAX_FILES,
        ))
    })
    .await
}
