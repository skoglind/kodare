//! What reading, archiving and gating a `decisions/` and a `tasks/` folder have in common.

use crate::error::AppError;
use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd, OwnedFd};
use serde::Serialize;
use std::ffi::{OsStr, OsString};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::yaml::MAX_BYTES;
use crate::aiws::lock::Refusal;
use crate::aiws::lock::{self, ExternalHold};
use crate::fs::beneath;

/// In `decisions/` and in `tasks/`.
pub const ARCHIVE_DIR: &str = "archive";
/// Of a decision or a task.
pub const MAX_NUMBER: u32 = 999_999;
/// For one derivation of a folder; the files past it are listed as unreadable.
pub const MAX_FOLDER_BYTES: u64 = 64 * 1024 * 1024;
/// Of the folders an archive creates.
pub const DIR_MODE: sys::mode_t = 0o755;
/// A protocol or task file that fails validation and is younger than this is being written:
/// `incomplete`, not invalid.
pub(crate) const INCOMPLETE_WINDOW: Duration = Duration::from_secs(2);
const DAY_NANOS: i128 = 86_400 * 1_000_000_000;

/// What one pass of the archive did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveReport {
    pub moved: Vec<String>,
    /// Those whose interrupted move was finished.
    pub finished: Vec<String>,
    /// With the reason; nothing of them changed.
    pub failed: Vec<(String, String)>,
}

impl ArchiveReport {
    /// Whether the pass changed the folder.
    pub fn changed(&self) -> bool {
        !self.moved.is_empty() || !self.finished.is_empty()
    }
}

pub fn is_year(name: &str) -> bool {
    name.len() == 4 && name.bytes().all(|b| b.is_ascii_digit())
}

pub fn sorted_names(dir: BorrowedFd) -> io::Result<Vec<OsString>> {
    let mut names = beneath::list(dir)?;
    names.sort();
    Ok(names)
}

pub fn is_dir_at(dir: BorrowedFd, name: &OsStr) -> bool {
    beneath::lstat_at(dir, name).is_ok_and(|st| st.st_mode & sys::S_IFMT == sys::S_IFDIR)
}

pub fn same_file(a: &sys::stat, b: &sys::stat) -> bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino
}

/// Creates it when missing; never through a link.
pub fn ensure_dir(dir: BorrowedFd, name: &OsStr, flags: i32) -> io::Result<OwnedFd> {
    match beneath::mkdir_at(dir, name, DIR_MODE) {
        Ok(()) => {
            let _ = beneath::sync_dir(dir);
        }
        Err(e) if e.raw_os_error() == Some(sys::EEXIST) => {}
        Err(e) => return Err(e),
    }
    beneath::open_child(dir, name, flags)
}

/// When it was written.
pub fn mtime(st: &sys::stat) -> SystemTime {
    UNIX_EPOCH
        + Duration::new(
            u64::try_from(st.st_mtime).unwrap_or(0),
            u32::try_from(st.st_mtime_nsec).unwrap_or(0),
        )
}

/// `dir` is relative to `root`, the AI workspace, or absolute below it.
pub fn relative(root: &Path, dir: &Path) -> io::Result<PathBuf> {
    if dir.is_absolute() {
        dir.strip_prefix(root)
            .map(Path::to_path_buf)
            .map_err(|_| io::Error::from_raw_os_error(sys::EXDEV))
    } else {
        Ok(dir.to_path_buf())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ReadError {
    /// A directory, FIFO, device, socket, or a link to one.
    #[error("not a regular file")]
    NotRegular,
    /// Any other failure, a link leaving the AI workspace among them; the sentence is shown.
    #[error("{0}")]
    Unreadable(String),
}

/// At most [`MAX_BYTES`] + 1, so a larger file is reported as too large. `left`: what is left of the
/// folder's `budget`; `folder` and `files` name the two when it is used up.
pub(crate) fn read_open(
    fd: OwnedFd,
    left: u64,
    budget: u64,
    (folder, files): (&str, &str),
) -> Result<(Vec<u8>, sys::stat), ReadError> {
    let unreadable = |e: io::Error| ReadError::Unreadable(e.to_string());
    let st = beneath::fstat(fd.as_fd()).map_err(unreadable)?;
    if st.st_mode & sys::S_IFMT != sys::S_IFREG {
        return Err(ReadError::NotRegular);
    }
    let most = MAX_BYTES as u64 + 1;
    if u64::try_from(st.st_size).unwrap_or(0).min(most) > left {
        let shown = if budget >= 1 << 20 {
            format!("{} MiB", budget >> 20)
        } else {
            format!("{budget} bytes")
        };
        return Err(ReadError::Unreadable(format!(
            "not read: the {folder} folder holds more than {shown} of {files} files"
        )));
    }
    let mut bytes = Vec::new();
    std::fs::File::from(fd)
        .take(most.min(left))
        .read_to_end(&mut bytes)
        .map_err(unreadable)?;
    Ok((bytes, st))
}

/// The year folders of an open archive, by name; a link is never followed. One gone since the
/// listing is skipped; one that cannot be opened is an error: its IDs stay taken.
pub(crate) fn years(archive: BorrowedFd) -> io::Result<Vec<(String, OwnedFd)>> {
    let mut out = Vec::new();
    for name in sorted_names(archive)? {
        let Some(year) = name.to_str().filter(|y| is_year(y)) else {
            continue;
        };
        match beneath::open_child(archive, &name, beneath::O_PATH | sys::O_DIRECTORY) {
            Ok(fd) => out.push((year.to_owned(), fd)),
            Err(e) if matches!(e.raw_os_error(), Some(sys::ENOENT | sys::ENOTDIR)) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

/// Until the first of `dues` (nanoseconds) after `now`. None: none waits.
pub(crate) fn until_next(dues: impl Iterator<Item = i128>, now: SystemTime) -> Option<Duration> {
    let now = crate::time::nanos(now);
    dues.filter(|&t| t > now)
        .min()
        .map(|t| Duration::from_nanos(u64::try_from(t - now).unwrap_or(u64::MAX)))
}

/// Nanoseconds.
pub fn due_after(newest: i128, after_days: u32) -> i128 {
    newest + i128::from(after_days) * DAY_NANOS
}

/// For a folder named without a project: its parent is the AI workspace. `noun`: "decisions",
/// "tasks".
pub fn gate_external_folder<T>(
    folder: &Path,
    noun: &str,
    open: impl FnOnce(&Path, &OsStr, ExternalHold) -> Result<T, Refusal>,
) -> Result<T, Refusal> {
    let (Some(aiws), Some(name)) = (folder.parent(), folder.file_name()) else {
        return Err(Refusal::State(AppError::Invalid(format!(
            "{} is not a {noun} folder inside an AI workspace",
            folder.display()
        ))));
    };
    let aiws = if aiws.as_os_str().is_empty() {
        Path::new(".")
    } else {
        aiws
    };
    // One canonical path for the lock's checks and the folder's open.
    let canonical = crate::platform::os::canonicalize(aiws).map_err(|e| {
        Refusal::State(AppError::Unavailable(format!(
            "the AI workspace {} cannot be used ({e})",
            aiws.display()
        )))
    })?;
    let hold = lock::gate_external_folder(&canonical)?;
    open(&canonical, name, hold)
}

/// None when it is not young.
pub(crate) fn young_left(mtime: SystemTime, now: SystemTime) -> Option<Duration> {
    match now.duration_since(mtime) {
        Ok(age) => INCOMPLETE_WINDOW.checked_sub(age).filter(|d| !d.is_zero()),
        // In the future (clock skew, a copy keeping its time): young only within the window, for a
        // full window.
        Err(e) => (e.duration() < INCOMPLETE_WINDOW).then_some(INCOMPLETE_WINDOW),
    }
}
