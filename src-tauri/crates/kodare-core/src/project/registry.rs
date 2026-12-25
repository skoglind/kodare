//! The names and the creation of `.kodare/`. A caller that must create nothing uses
//! [`super::lookup`] and never the `prepare_*` functions.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use crate::error::{AppError, AppResult};

pub use crate::paths::KODARE_DIR;
pub const PROJECT_FILE: &str = "project.json";

/// With an exception for the shareable `config.json`.
pub fn prepare_project_kodare_dir(root: &Path) -> AppResult<()> {
    prepare_kodare_dir_with(root, super::gitignore::NEW_PROJECT_GITIGNORE.as_bytes())
}

/// A `.gitignore` that keeps everything in the folder out of Git.
pub const NOTHING_SHARED: &str = "*\n";

/// Everything ignored: in the Kodare layout until the user shares something, and in the AI workspace's own `.kodare/`,
/// where `root` is the AI workspace.
pub fn prepare_kodare_dir(root: &Path) -> AppResult<()> {
    prepare_kodare_dir_with(root, NOTHING_SHARED.as_bytes())
}

/// Whether `dir` is a project's own `.kodare`, which keeps the AI workspace's records in itself. An
/// AI workspace that is merely named `.kodare` keeps them in its own `.kodare/`.
pub fn is_kodare_dir(dir: &Path) -> bool {
    dir.file_name().is_some_and(|n| n == KODARE_DIR)
        && std::fs::symlink_metadata(dir.join(PROJECT_FILE)).is_ok_and(|m| m.is_file())
}

/// Relative to `dir`: `.kodare`, or nothing for a project's own `.kodare`.
pub fn records_rel(dir: &Path) -> &'static Path {
    if is_kodare_dir(dir) {
        Path::new("")
    } else {
        Path::new(KODARE_DIR)
    }
}

/// See [`records_rel`].
pub fn records_dir(dir: &Path) -> std::path::PathBuf {
    let rel = records_rel(dir);
    if rel.as_os_str().is_empty() {
        dir.to_owned()
    } else {
        dir.join(rel)
    }
}

/// `dir` is the AI workspace.
pub fn prepare_records_dir(dir: &Path) -> AppResult<()> {
    match dir.parent() {
        Some(parent) if is_kodare_dir(dir) => prepare_kodare_dir(parent),
        _ => prepare_kodare_dir(dir),
    }
}

/// A real folder, not a symlink. A `.gitignore` that says anything is never changed; an empty one, which would offer
/// everything to Git, is written.
pub fn prepare_kodare_dir_with(root: &Path, gitignore_text: &[u8]) -> AppResult<()> {
    super::held::check(root)?;
    let dir = root.join(KODARE_DIR);
    match fs::symlink_metadata(&dir) {
        Ok(m) if m.file_type().is_symlink() => {
            return Err(AppError::NotWritable(format!(
                "{} is a symbolic link",
                dir.display()
            )))
        }
        Ok(m) if !m.is_dir() => {
            return Err(AppError::NotWritable(format!(
                "{} is not a folder",
                dir.display()
            )))
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&dir).map_err(|e| AppError::io_at(&dir, e))?
        }
        Err(e) => return Err(AppError::io_at(&dir, e)),
    }
    let gitignore = dir.join(".gitignore");
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&gitignore)
    {
        Ok(mut f) => {
            if let Err(e) = f.write_all(gitignore_text).and_then(|()| f.sync_all()) {
                // Never leave a partial file behind: it would be kept forever as "existing".
                drop(f);
                let _ = fs::remove_file(&gitignore);
                return Err(AppError::io_at(&gitignore, e));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            if fs::symlink_metadata(&gitignore).is_ok_and(|m| m.is_file() && m.len() == 0) {
                crate::persist::atomic_write(&gitignore, gitignore_text)?;
            }
        }
        Err(e) => return Err(AppError::io_at(&gitignore, e)),
    }
    Ok(())
}
