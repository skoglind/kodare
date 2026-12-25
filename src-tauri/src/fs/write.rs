//! Saving: with a baseline check, atomically, through links, never overwriting what the caller has
//! not seen.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use kodare_core::platform::sys::{self, AsFd};
use serde::{Deserialize, Serialize};

use super::beneath::{self, Parent};
use super::guard::{beneath_error, resolve_in_root, shown};
use super::read::{baseline_of, Baseline, READ_MAX};
use crate::error::{AppError, AppResult};
use kodare_core::platform::os::Canonical;

/// What the frontend believes is on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpectedBaseline {
    pub mtime_ns: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WriteOutcome {
    /// Describes exactly the bytes written.
    Saved { baseline: Baseline },
    /// Nothing was written; `current` is what is there now, null when there is no file.
    Conflict { current: Option<Baseline> },
}

use kodare_core::platform::beneath::MAX_LINK_HOPS;

/// - `expected = Some(b)`: the file must still match `b`, else `Conflict`, also when it is gone.
/// - `expected = None`: a new document; nothing that appears meanwhile is replaced.
/// - `force`: written regardless, after the user confirmed.
///
/// A link is written through to its target and stays a link, also when the target is missing.
pub fn write_file(
    root: &Path,
    rel: &Path,
    content: &str,
    expected: Option<&ExpectedBaseline>,
    force: bool,
) -> AppResult<WriteOutcome> {
    write_file_backed_up(root, rel, content, expected, force, None)
}

/// Copies the file about to be replaced into `backups` first. When that fails nothing is written;
/// the caller may save with `None` once the user has confirmed it.
pub fn write_file_backed_up(
    root: &Path,
    rel: &Path,
    content: &str,
    expected: Option<&ExpectedBaseline>,
    force: bool,
    backups: Option<&super::backup::Store>,
) -> AppResult<WriteOutcome> {
    if content.len() as u64 > READ_MAX {
        return Err(AppError::TooLarge(format!("{} is too large", shown(rel))));
    }
    let existing = match resolve_in_root(root, rel) {
        Ok(path) => {
            if !path.is_file() {
                return Err(AppError::Invalid(format!(
                    "{} is not a regular file",
                    shown(rel)
                )));
            }
            Some(path)
        }
        Err(AppError::NotFound(_)) => None,
        Err(e) => return Err(e),
    };
    let saved = match existing {
        Some(path) => {
            let mut seen = None;
            if !force {
                seen = stamp_of(root, &path);
                let current = current_baseline(root, &path, rel)?;
                let matches = match (expected, &current) {
                    (Some(e), Some(c)) => c.size == e.size && c.sha256 == e.sha256,
                    _ => false,
                };
                if !matches {
                    return Ok(WriteOutcome::Conflict { current });
                }
            }
            if let Some(store) = backups {
                let source = open_existing(root, &path).map_err(|e| beneath_error(rel, e))?;
                store
                    .backup_open(&super::backup::project_scope(root), rel, source)
                    .map_err(|e| backup_failed(rel, &e))?;
            }
            save(root, &path, content.as_bytes(), Replace::Unchanged(seen))
        }
        None => {
            if expected.is_some() && !force {
                return Ok(WriteOutcome::Conflict { current: None });
            }
            let path = new_file_target(root, rel)?;
            save(root, &path, content.as_bytes(), Replace::Never)
        }
    };
    let meta = match saved {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            // By someone else, between the check and the save.
            let current = current_baseline(root, &resolve_in_root(root, rel)?, rel)?;
            return Ok(WriteOutcome::Conflict { current });
        }
        Err(e) => return Err(save_error(rel, e)),
    };
    Ok(WriteOutcome::Saved {
        baseline: baseline_of(content.as_bytes(), &meta),
    })
}

/// For a dangling link inside the root the link's target, so the link survives.
fn new_file_target(root: &Path, rel: &Path) -> AppResult<PathBuf> {
    let name = rel
        .file_name()
        .ok_or_else(|| AppError::InvalidName(shown(rel)))?;
    let parent = resolve_in_root(root, rel.parent().unwrap_or(Path::new("")))?;
    if !parent.is_dir() {
        return Err(AppError::NotFound(shown(rel)));
    }
    let mut path = parent.join(name);
    for _ in 0..MAX_LINK_HOPS {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return Ok(path);
        };
        if !meta.file_type().is_symlink() {
            return Ok(path);
        }
        let target = fs::read_link(&path).map_err(|e| AppError::io_at(&path, e))?;
        let absolute = path.parent().unwrap_or(Path::new("/")).join(target);
        let (Some(dir), Some(name)) = (absolute.parent(), absolute.file_name()) else {
            return Err(AppError::Invalid(format!(
                "{}: the link's target cannot be created",
                shown(rel)
            )));
        };
        let dir = dir
            .canonical()
            .map_err(|_| AppError::NotFound(shown(rel)))?;
        if !dir.starts_with(root) {
            return Err(AppError::OutsideRoot(shown(rel)));
        }
        path = dir.join(name);
    }
    Err(AppError::Invalid(format!(
        "{}: too many levels of symbolic links",
        shown(rel)
    )))
}

/// Inode, size, modification time: a file version without reading it.
type Stamp = (u64, i64, i64, i64);

enum Replace {
    /// The rename fails with `AlreadyExists` if a file appears.
    Never,
    /// With a stamp, only if the target still has it just before the rename, else `AlreadyExists`.
    Unchanged(Option<Stamp>),
}

fn stamp_of(root: &Path, path: &Path) -> Option<Stamp> {
    let Parent { dir, name } = beneath::parent(root, path).ok()?;
    let st = beneath::lstat_at(dir.as_fd(), &name).ok()?;
    Some(stamp(&st))
}

fn stamp(st: &sys::stat) -> Stamp {
    (st.st_ino, st.st_size, st.st_mtime, st.st_mtime_nsec)
}

/// A temporary file in the target's folder (a short fixed name, so long file names still work),
/// then a rename; the old permission bits are kept. The folder is opened beneath `root`, so a
/// swapped one cannot redirect the save.
fn save(root: &Path, path: &Path, bytes: &[u8], replace: Replace) -> std::io::Result<fs::Metadata> {
    let create_only = matches!(replace, Replace::Never);
    let Parent { dir, name } = beneath::parent(root, path)?;
    let dir = dir.as_fd();
    let tmp = std::ffi::OsString::from(format!(
        ".kodare-save-{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let mode = beneath::lstat_at(dir, &name)
        .ok()
        .filter(|st| st.st_mode & sys::S_IFMT == sys::S_IFREG)
        .map(|st| st.st_mode & 0o7777);
    let result = (|| {
        let mut f = beneath::create_new(dir, &tmp, sys::O_WRONLY, 0o666)?;
        if let Some(mode) = mode {
            // `mode_t` is u32 on Linux, u16 on macOS.
            beneath::fchmod(f.as_fd(), mode)?;
        }
        f.write_all(bytes)?;
        f.sync_all()?;
        let meta = f.metadata()?;
        drop(f);
        if let Replace::Unchanged(Some(seen)) = replace {
            let now = beneath::lstat_at(dir, &name).map(|st| stamp(&st));
            if !matches!(now, Ok(now) if now == seen) {
                return Err(std::io::ErrorKind::AlreadyExists.into());
            }
        }
        if create_only {
            beneath::move_new(dir, &tmp, dir, &name)?;
        } else {
            beneath::rename_at(dir, &tmp, dir, &name, false)?;
        }
        Ok(meta)
    })();
    if result.is_err() {
        let _ = beneath::unlink_at(dir, &tmp);
    } else {
        let _ = beneath::sync_dir(dir);
    }
    result
}

/// `e` never names `rel` again.
fn backup_failed(rel: &Path, e: &AppError) -> AppError {
    AppError::BackupFailed(format!(
        "Kodare could not make a backup of {} before saving, so nothing was saved: {e}",
        shown(rel)
    ))
}

fn save_error(rel: &Path, e: std::io::Error) -> AppError {
    match e.kind() {
        _ if beneath::is_escape(&e) => AppError::OutsideRoot(shown(rel)),
        std::io::ErrorKind::PermissionDenied => AppError::NotWritable(format!(
            "{}: {e} (saving needs write access to the folder)",
            shown(rel)
        )),
        _ => AppError::Io(format!("{}: {e}", shown(rel))),
    }
}

/// `None` when the file is gone.
fn current_baseline(root: &Path, path: &Path, rel: &Path) -> AppResult<Option<Baseline>> {
    use std::io::Read;
    let file = match open_existing(root, path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(beneath_error(rel, e)),
    };
    let meta = file
        .metadata()
        .map_err(|e| AppError::Io(format!("{}: {e}", shown(rel))))?;
    if !meta.is_file() {
        return Err(AppError::Invalid(format!(
            "{} is not a regular file",
            shown(rel)
        )));
    }
    let mut bytes = Vec::new();
    file.take(READ_MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| AppError::Io(format!("{}: {e}", shown(rel))))?;
    Ok(Some(baseline_of(&bytes, &meta)))
}

/// `path` is canonical; opened beneath `root`, without blocking.
fn open_existing(root: &Path, path: &Path) -> std::io::Result<fs::File> {
    beneath::open_file(
        root,
        path,
        sys::O_RDONLY | sys::O_NONBLOCK | sys::O_NOFOLLOW,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_after_the_check_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let file = root.join("a.txt");
        fs::write(&file, "one\n").unwrap();
        let seen = stamp_of(&root, &file);
        assert!(seen.is_some());

        fs::write(&file, "two, written by someone else\n").unwrap();
        let err = save(&root, &file, b"mine\n", Replace::Unchanged(seen)).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&file).unwrap(), b"two, written by someone else\n");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1, "temp file left");

        let seen = stamp_of(&root, &file);
        save(&root, &file, b"mine\n", Replace::Unchanged(seen)).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"mine\n");
    }
}
