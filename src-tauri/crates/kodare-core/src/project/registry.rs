//! `.kodare/`: its names and its creation (REQ-PER-01..03, REQ-PER-09). The registry of open projects, which writes
//! `project.json` on open, is the app's (`kodare_lib::project::registry`); a caller that must create nothing (the
//! `kodare-decision` binary, AC-M6-09) uses [`super::lookup`] and never calls the `prepare_*` functions here.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use crate::error::{AppError, AppResult};

pub const KODARE_DIR: &str = ".kodare";
pub const PROJECT_FILE: &str = "project.json";

/// [`prepare_kodare_dir_with`] for a project's own `.kodare/`: a new `.gitignore` holds `*` and the exception for the
/// shareable `config.json` (Q2, D-132, [`super::gitignore::NEW_PROJECT_GITIGNORE`]).
pub fn prepare_project_kodare_dir(root: &Path) -> AppResult<()> {
    prepare_kodare_dir_with(root, super::gitignore::NEW_PROJECT_GITIGNORE.as_bytes())
}

/// [`prepare_kodare_dir_with`] with a `.gitignore` of `*` only: the AI workspace's `<aiws>/.kodare/` (T-M5-03,
/// [`crate::aiws::marker`]), where `root` is the AI workspace folder.
pub fn prepare_kodare_dir(root: &Path) -> AppResult<()> {
    prepare_kodare_dir_with(root, b"*\n")
}

/// Ensures `<root>/.kodare/` is a real directory (not a symlink) with a `.gitignore` (`gitignore` when it is new).
/// An existing `.gitignore` is never modified (AC-M1-13; Settings offers the `config.json` exception, Q2).
/// Writability is established by the write of `project.json` on open (the app's `load_project`).
fn prepare_kodare_dir_with(root: &Path, gitignore_text: &[u8]) -> AppResult<()> {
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
                // Never leave a partial file behind: it would be kept forever as "existing" (AC-M1-13).
                drop(f);
                let _ = fs::remove_file(&gitignore);
                return Err(AppError::io_at(&gitignore, e));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(AppError::io_at(&gitignore, e)),
    }
    Ok(())
}
