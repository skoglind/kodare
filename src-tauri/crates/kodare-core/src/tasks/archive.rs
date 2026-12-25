//! The archive of done tasks, `tasks/archive/<year>/TASK-NNNNNN.md`, and `deleted.yaml`, the IDs of
//! deleted ones; no new task takes an ID of either. A file moves unchanged and never over another,
//! under the folder's lock; the next pass finishes an interrupted move. Archived tasks are only
//! read, and the board never reads them.

use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd, OwnedFd};
use std::ffi::OsStr;
use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::backlog::{self, Order};
use super::board::{read_file, Board, FileProblem, FileStatus, TaskState};
use super::file::validate_task;
use super::model::{claimed_id, file_name, is_task_id, number_of, Status, SCHEMA_VERSION};
use crate::fs::beneath;
use crate::hex::sha256_hex;
use crate::records::folder::{
    self, due_after, is_year, same_file, sorted_names, until_next, years,
};
use crate::time::instant;
use crate::time::nanos;

/// In `tasks/`.
pub use crate::records::folder::ARCHIVE_DIR;
/// In `tasks/`.
pub const DELETED_FILE: &str = "deleted.yaml";
/// For one read of the whole archive; the files past it are left out.
pub const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;

/// `archive/<year>/<id>.md`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Archived {
    pub id: String,
    pub year: String,
}

impl Archived {
    /// Relative to the tasks folder.
    pub fn file(&self) -> String {
        format!("{ARCHIVE_DIR}/{}/{}", self.year, file_name(&self.id))
    }
}

/// The year as written.
pub fn year_of(created_at: &str) -> Option<&str> {
    created_at.get(..4).filter(|y| is_year(y))
}

fn is_file_at(dir: BorrowedFd, name: &OsStr) -> bool {
    beneath::lstat_at(dir, name).is_ok_and(|st| st.st_mode & sys::S_IFMT == sys::S_IFREG)
}

/// Never through a link; None when it is missing.
fn open_dir(dir: BorrowedFd, name: &OsStr) -> io::Result<Option<OwnedFd>> {
    match beneath::open_child(dir, name, sys::O_RDONLY | sys::O_DIRECTORY) {
        Ok(fd) => Ok(Some(fd)),
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => Ok(None),
        Err(e) => Err(e),
    }
}

/// By name only: no file is read. By year, then ID. No `archive/` is an empty index; a link is
/// never followed.
pub fn index_at(dir: BorrowedFd) -> io::Result<Vec<Archived>> {
    let Some(archive) = open_dir(dir, OsStr::new(ARCHIVE_DIR))? else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for (y, year_fd) in years(archive.as_fd())? {
        for name in sorted_names(year_fd.as_fd())? {
            let Some(id) = name.to_str().and_then(claimed_id).filter(|i| is_task_id(i)) else {
                continue;
            };
            if is_file_at(year_fd.as_fd(), &name) {
                out.push(Archived {
                    id: id.to_owned(),
                    year: y.clone(),
                });
            }
        }
    }
    Ok(out)
}

/// Beneath the AI workspace `root`.
fn open_tasks(root: &Path, rel: &Path) -> io::Result<OwnedFd> {
    let root_fd = beneath::open_root(root)?;
    beneath::open_at(root_fd.as_fd(), rel, sys::O_RDONLY | sys::O_DIRECTORY, 0)
}

/// [`index_at`] for the tasks folder `rel` of the AI workspace `root`.
pub fn index(root: &Path, rel: &Path) -> io::Result<Vec<Archived>> {
    index_at(open_tasks(root, rel)?.as_fd())
}

/// `Err`: why it is no valid task.
fn read_one(dir: BorrowedFd, a: &Archived, left: u64) -> Result<(TaskState, u64), String> {
    let year = open_dir(dir, OsStr::new(ARCHIVE_DIR))
        .and_then(|d| {
            d.map(|d| open_dir(d.as_fd(), OsStr::new(&a.year)))
                .transpose()
                .map(Option::flatten)
        })
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("{} is not in the archive", a.id))?;
    let name = std::ffi::OsString::from(file_name(&a.id));
    let f = read_file(year.as_fd(), &name, left, MAX_ARCHIVE_BYTES)?;
    let task = validate_task(&file_name(&a.id), &f.bytes).map_err(|problems| {
        problems
            .first()
            .map_or_else(|| "not a valid task".to_owned(), ToString::to_string)
    })?;
    let state = TaskState {
        file: a.file(),
        sha256: sha256_hex(&f.bytes),
        task,
        unwritable: Vec::new(),
    };
    Ok((state, f.bytes.len() as u64))
}

/// Newest change first, within [`MAX_ARCHIVE_BYTES`], and a problem for each file that is no valid
/// task. `rel`: the tasks folder in the AI workspace `root`.
pub fn archived(root: &Path, rel: &Path) -> io::Result<(Vec<TaskState>, Vec<FileProblem>)> {
    let dir = open_tasks(root, rel)?;
    let mut left = MAX_ARCHIVE_BYTES;
    let mut out: Vec<TaskState> = Vec::new();
    let mut problems = Vec::new();
    for a in index_at(dir.as_fd())? {
        if out.iter().any(|t| t.task.id == a.id) {
            continue;
        }
        match read_one(dir.as_fd(), &a, left) {
            Ok((t, size)) => {
                left = left.saturating_sub(size);
                out.push(t);
            }
            Err(why) => problems.push(FileProblem {
                name: a.file(),
                status: FileStatus::Invalid,
                problems: Vec::new(),
                detail: Some(why),
            }),
        }
    }
    out.sort_by(|a, b| {
        (instant(&b.task.updated_at), &b.task.id).cmp(&(instant(&a.task.updated_at), &a.task.id))
    });
    Ok((out, problems))
}

/// `Ok(None)`: the archive does not hold it. `Err`: its file is not a valid task.
pub fn archived_task(
    root: &Path,
    rel: &Path,
    id: &str,
) -> io::Result<Option<Result<TaskState, String>>> {
    let dir = open_tasks(root, rel)?;
    let Some(a) = index_at(dir.as_fd())?.into_iter().find(|a| a.id == id) else {
        return Ok(None);
    };
    Ok(Some(
        read_one(dir.as_fd(), &a, MAX_ARCHIVE_BYTES).map(|(t, _)| t),
    ))
}

/// Lenient: its usable IDs count.
pub fn parse_deleted(bytes: &[u8]) -> Order {
    backlog::parse_ids(bytes, "deleted", DELETED_FILE)
}

/// One ID per line, LF, a final newline.
pub fn emit_deleted(ids: &[String]) -> String {
    let mut out = String::from(
        "# The IDs of deleted tasks: no new task takes one of them again. Kept by Kodare and kodare-task.\n",
    );
    out.push_str(&format!("schema_version: {SCHEMA_VERSION}\n"));
    if ids.is_empty() {
        out.push_str("deleted: []\n");
    } else {
        out.push_str("deleted:\n");
        for id in ids {
            out.push_str(&format!("  - {id}\n"));
        }
    }
    out
}

/// None when `deleted.yaml` is missing; an error when it is broken, so a deleted ID is never
/// counted as free.
pub fn deleted_at(dir: BorrowedFd) -> io::Result<Vec<String>> {
    let name = std::ffi::OsString::from(DELETED_FILE);
    match beneath::lstat_at(dir, &name) {
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => return Ok(Vec::new()),
        Err(e) => return Err(e),
        Ok(_) => {}
    }
    let f = read_file(dir, &name, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_BYTES)
        .map_err(|why| io::Error::other(format!("{DELETED_FILE} cannot be read: {why}")))?;
    let parsed = parse_deleted(&f.bytes);
    if let Some(p) = parsed.problems.first() {
        return Err(io::Error::other(format!(
            "{DELETED_FILE} has a problem ({p}); fix the file first (kodare-task validate)"
        )));
    }
    Ok(parsed.ids)
}

/// Of the archived and the deleted IDs (0: none). What cannot be read is an error: a number is
/// never guessed.
pub fn retired_highest(dir: BorrowedFd) -> io::Result<u32> {
    let archived = index_at(dir)?;
    let deleted = deleted_at(dir)?;
    Ok(archived
        .iter()
        .map(|a| a.id.as_str())
        .chain(deleted.iter().map(String::as_str))
        .filter_map(number_of)
        .max()
        .unwrap_or(0))
}

fn due_at(t: &TaskState, after_days: u32) -> Option<i128> {
    Some(due_after(instant(&t.task.updated_at)?, after_days))
}

/// Oldest change first.
pub fn candidates(board: &Board, now: SystemTime, after_days: u32) -> Vec<String> {
    let now = nanos(now);
    let mut due: Vec<(i128, &str)> = board
        .tasks
        .iter()
        .filter(|t| t.task.status == Status::Done)
        .filter_map(|t| Some((due_at(t, after_days)?, t.task.id.as_str())))
        .filter(|(at, _)| *at <= now)
        .collect();
    due.sort();
    due.into_iter().map(|(_, id)| id.to_owned()).collect()
}

/// None: none waits.
pub fn next_due(board: &Board, now: SystemTime, after_days: u32) -> Option<Duration> {
    let done = board.tasks.iter().filter(|t| t.task.status == Status::Done);
    until_next(done.filter_map(|t| due_at(t, after_days)), now)
}

fn ensure_dir(dir: BorrowedFd, name: &OsStr) -> io::Result<OwnedFd> {
    folder::ensure_dir(dir, name, sys::O_RDONLY | sys::O_DIRECTORY)
}

/// Never over anything. `Err` leaves the folder as it was, or, after a hard link whose removal
/// failed, the same file under both names.
pub(crate) fn move_into(dir: BorrowedFd, id: &str, year: &str) -> io::Result<()> {
    let archive = ensure_dir(dir, OsStr::new(ARCHIVE_DIR))?;
    let year_fd = ensure_dir(archive.as_fd(), OsStr::new(year))?;
    move_file(dir, year_fd.as_fd(), id)
}

/// The other way, as [`move_into`]; `AlreadyExists` when the folder has a file of that name.
pub(crate) fn move_back(dir: BorrowedFd, a: &Archived) -> io::Result<()> {
    let gone = || io::Error::from(io::ErrorKind::NotFound);
    let archive = open_dir(dir, OsStr::new(ARCHIVE_DIR))?.ok_or_else(gone)?;
    let year_fd = open_dir(archive.as_fd(), OsStr::new(&a.year))?.ok_or_else(gone)?;
    move_file(year_fd.as_fd(), dir, &a.id)
}

fn move_file(from: BorrowedFd, to: BorrowedFd, id: &str) -> io::Result<()> {
    let name = std::ffi::OsString::from(file_name(id));
    beneath::move_new(from, &name, to, &name)?;
    let _ = beneath::sync_dir(to);
    let _ = beneath::sync_dir(from);
    Ok(())
}

/// The caller has recorded the ID as deleted.
pub(crate) fn remove_task(dir: BorrowedFd, id: &str) -> io::Result<()> {
    beneath::unlink_at(dir, OsStr::new(&file_name(id)))?;
    let _ = beneath::sync_dir(dir);
    Ok(())
}

/// Removes the folder's name of each task that the archive holds as the same file. Answers their
/// IDs.
pub(crate) fn finish_interrupted(
    dir: BorrowedFd,
    board: &Board,
    index: &[Archived],
) -> Vec<String> {
    let mut finished = Vec::new();
    for t in &board.tasks {
        let Some(a) = index.iter().find(|a| a.id == t.task.id) else {
            continue;
        };
        let name = std::ffi::OsString::from(file_name(&a.id));
        let archived = open_dir(dir, OsStr::new(ARCHIVE_DIR))
            .ok()
            .flatten()
            .and_then(|d| open_dir(d.as_fd(), OsStr::new(&a.year)).ok().flatten())
            .and_then(|y| beneath::lstat_at(y.as_fd(), &name).ok());
        let here = beneath::lstat_at(dir, &name).ok();
        if let (Some(a_st), Some(h_st)) = (archived, here) {
            if same_file(&a_st, &h_st) && beneath::unlink_at(dir, &name).is_ok() {
                finished.push(t.task.id.clone());
            }
        }
    }
    if !finished.is_empty() {
        let _ = beneath::sync_dir(dir);
    }
    finished
}
