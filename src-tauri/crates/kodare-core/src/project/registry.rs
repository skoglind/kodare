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

/// [`prepare_kodare_dir_with`] for a new project in the Kodare layout (TASK-000078, D-321): a `.gitignore` of `*`
/// only — `config.json` too stays out of Git until the user shares it (DEC-000025).
pub fn prepare_new_kodare_layout_dir(root: &Path) -> AppResult<()> {
    prepare_kodare_dir_with(root, b"*\n")
}

/// [`prepare_kodare_dir_with`] with a `.gitignore` of `*` only: the AI workspace's `<aiws>/.kodare/` (T-M5-03,
/// [`crate::aiws::marker`]), where `root` is the AI workspace folder.
pub fn prepare_kodare_dir(root: &Path) -> AppResult<()> {
    prepare_kodare_dir_with(root, b"*\n")
}

/// Whether `dir` is a project's own `.kodare` folder — named `.kodare` and holding that project's `project.json` —
/// the AI workspace of the Kodare layout (TASK-000078, D-321), which keeps its own records (owner, lock) in itself,
/// never in a `.kodare/.kodare/`. An AI workspace elsewhere that is merely named `.kodare` keeps its records in its
/// own `.kodare/` as before.
pub fn is_kodare_dir(dir: &Path) -> bool {
    dir.file_name().is_some_and(|n| n == KODARE_DIR)
        && std::fs::symlink_metadata(dir.join(PROJECT_FILE)).is_ok_and(|m| m.is_file())
}

/// Where the AI workspace at `dir` keeps its own records (`owner.json`, `lock`), relative to `dir`: `.kodare`, or
/// nothing for a `.kodare` folder ([`is_kodare_dir`]).
pub fn records_rel(dir: &Path) -> &'static Path {
    if is_kodare_dir(dir) {
        Path::new("")
    } else {
        Path::new(KODARE_DIR)
    }
}

/// The folder holding the AI workspace's own records: `<dir>/.kodare/`, or `dir` itself ([`records_rel`]).
pub fn records_dir(dir: &Path) -> std::path::PathBuf {
    let rel = records_rel(dir);
    if rel.as_os_str().is_empty() {
        dir.to_owned()
    } else {
        dir.join(rel)
    }
}

/// [`prepare_kodare_dir`] for the AI workspace at `dir`: its [`records_dir`] is a real folder with a `.gitignore`
/// (`*` when it is new; an existing one, the project's own included, is never changed).
pub fn prepare_records_dir(dir: &Path) -> AppResult<()> {
    match dir.parent() {
        Some(parent) if is_kodare_dir(dir) => prepare_kodare_dir(parent),
        _ => prepare_kodare_dir(dir),
    }
}

/// Ensures `<root>/.kodare/` is a real directory (not a symlink) with a `.gitignore` (`gitignore` when it is new).
/// An existing `.gitignore` is never modified (AC-M1-13; Settings offers the `config.json` exception, Q2).
/// Writability is established by the write of `project.json` on open (the app's `load_project`).
pub fn prepare_kodare_dir_with(root: &Path, gitignore_text: &[u8]) -> AppResult<()> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_projects_own_kodare_folder_keeps_its_records_in_itself() {
        // TASK-000078 (M8 review): an AI workspace merely named `.kodare` keeps them in its own `.kodare/`.
        let tmp = tempfile::tempdir().unwrap();
        let mine = tmp.path().join("p/.kodare");
        let other = tmp.path().join("ai/.kodare");
        fs::create_dir_all(&mine).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(mine.join(PROJECT_FILE), "{}").unwrap();
        assert!(is_kodare_dir(&mine));
        assert_eq!(records_dir(&mine), mine);
        assert!(!is_kodare_dir(&other));
        assert_eq!(records_dir(&other), other.join(KODARE_DIR));
    }
}
