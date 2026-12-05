//! `fs_write_file` (AC-M3-08, ADR-0004, D-029): save with a baseline check, atomically, through links, never
//! overwriting what the caller has not seen.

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

/// The baseline the frontend last read or wrote (what it believes is on disk).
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
    /// Written; the new baseline describes exactly the bytes written.
    Saved { baseline: Baseline },
    /// Nothing was written: the file on disk is not the one the caller expected. `current` is what is there now
    /// (null when there is no file).
    Conflict { current: Option<Baseline> },
}

/// Links followed when a link's target is to be (re)created.
const MAX_LINK_HOPS: u32 = 40;

/// Writes `content` to `rel`.
///
/// - `expected = Some(b)`: the file must still match `b` (size + SHA-256), else `Conflict` (also when it is gone).
/// - `expected = None`: the file must not exist yet (a new or untitled document): created without replacing anything
///   that appears meanwhile, else `Conflict` (F-T-M3-02-05).
/// - `force`: written regardless (after the user confirmed overwriting, or to recreate a deleted file).
///
/// A link is written through to its target, which stays a link — also when the target is missing and recreated
/// (F-T-M3-02-04). The target's directory must exist inside the root.
pub fn write_file(
    root: &Path,
    rel: &Path,
    content: &str,
    expected: Option<&ExpectedBaseline>,
    force: bool,
) -> AppResult<WriteOutcome> {
    write_file_backed_up(root, rel, content, expected, force, None)
}

/// [`write_file`], first copying an existing file that is about to be replaced into `backups` (REQ-DOC-25). A backup
/// that cannot be made is a `BackupFailed` error: nothing is written (J15: the caller may then save with
/// `backups = None`, once the user confirmed saving without a backup).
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
            if !force {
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
            save(root, &path, content.as_bytes(), false)
        }
        None => {
            if expected.is_some() && !force {
                return Ok(WriteOutcome::Conflict { current: None });
            }
            let path = new_file_target(root, rel)?;
            save(root, &path, content.as_bytes(), true)
        }
    };
    let meta = match saved {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            // Created by someone else between the check and the save.
            let current = current_baseline(root, &resolve_in_root(root, rel)?, rel)?;
            return Ok(WriteOutcome::Conflict { current });
        }
        Err(e) => return Err(save_error(rel, e)),
    };
    Ok(WriteOutcome::Saved {
        baseline: baseline_of(content.as_bytes(), &meta),
    })
}

/// Where a missing `rel` is created: in its (existing, guarded) directory; if `rel` is a dangling link inside the
/// root, at the link's target, so the link survives.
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

/// Atomic save: a temp file in the target's directory (short fixed name, so long file names still work), the old
/// file's permission bits, fsync, then rename over the target — or, for a new file, a rename that never replaces
/// (`create_only`). The temp file is removed on failure. The directory is opened beneath `root` (J16) and every step
/// acts on its descriptor, so a directory swapped for a link since the guard's check cannot redirect the save.
/// Returns the metadata of the written file.
fn save(
    root: &Path,
    path: &Path,
    bytes: &[u8],
    create_only: bool,
) -> std::io::Result<fs::Metadata> {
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
            // fchmod with the `mode_t` itself (u32 on Linux, u16 on macOS).
            beneath::fchmod(f.as_fd(), mode)?;
        }
        f.write_all(bytes)?;
        f.sync_all()?;
        let meta = f.metadata()?;
        drop(f);
        beneath::rename_at(dir, &tmp, dir, &name, create_only)?;
        Ok(meta)
    })();
    if result.is_err() {
        let _ = beneath::unlink_at(dir, &tmp);
    } else {
        let _ = beneath::sync_dir(dir);
    }
    result
}

/// No backup of `rel` could be made (J15): `e` (from [`super::backup`]) names the backup folder when that is the
/// cause, never `rel` again (F-T-M4-07-02).
pub(crate) fn backup_failed(rel: &Path, e: &AppError) -> AppError {
    AppError::BackupFailed(format!(
        "Kodare could not make a backup of {} before saving, so nothing was saved: {e}",
        shown(rel)
    ))
}

pub(crate) fn save_error(rel: &Path, e: std::io::Error) -> AppError {
    match e.kind() {
        _ if beneath::is_escape(&e) => AppError::OutsideRoot(shown(rel)),
        std::io::ErrorKind::PermissionDenied => AppError::NotWritable(format!(
            "{}: {e} (saving needs write access to the folder)",
            shown(rel)
        )),
        _ => AppError::Io(format!("{}: {e}", shown(rel))),
    }
}

/// The baseline of the file now on disk, or `None` when it is gone (opened beneath `root`, J16).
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

/// The existing file at canonical `path`, for reading without blocking (beneath `root`, J16).
fn open_existing(root: &Path, path: &Path) -> std::io::Result<fs::File> {
    beneath::open_file(
        root,
        path,
        sys::O_RDONLY | sys::O_NONBLOCK | sys::O_NOFOLLOW,
    )
}
