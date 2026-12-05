//! The archive of done tasks and the record of deleted ones (TASK-000050, modelled on the decisions' archive, D-246).
//!
//! - **The archive**: a done task's file moves, unchanged, from `tasks/` to `tasks/archive/<year>/TASK-NNNNNN.md`
//!   (`<year>`: the year of its `created_at` as written). By hand — Kodare's task menu and task document, and
//!   `kodare-task archive <id>` — and by Kodare once the task has been done for `tasks.archiveAfterDays` days (its
//!   `updated_at`: the newest change; Settings, `0` = never). Every move holds the folder's `flock`
//!   ([`super::folder::Folder::lock`]), so Kodare's pass, Kodare's buttons and the CLI never interleave.
//! - **Atomic, nothing lost**: one `renameat2(RENAME_NOREPLACE)` into the year's folder (same file system, one step);
//!   where the file system lacks it, a hard link into the archive then the folder's name removed. A crash between
//!   those two leaves the same file under both names, which the next pass resolves (the folder's name goes,
//!   [`same_file`]). Nothing is ever moved over an existing file.
//! - **Read-only**: archived tasks are read ([`archived`], [`archived_task`]) for the Tasks tab's Archived list, the
//!   task document and `kodare-task show` / `list --archived`; nothing changes them. The board never reads the archive
//!   (no task in it counts as open, done or in the order).
//! - **Deleted**: `tasks/deleted.yaml` lists the IDs of the deleted tasks ([`parse_deleted`], [`emit_deleted`]) so no
//!   new task ever takes one of them, as the archived IDs ([`retired_highest`]).

use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd, OwnedFd};
use std::ffi::OsStr;
use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use super::backlog::{self, Order};
use super::board::{read_file, Board, TaskState};
use super::file::validate_task;
use super::model::{claimed_id, file_name, is_task_id, number_of, Status, SCHEMA_VERSION};
use crate::decisions::status::instant;
use crate::decisions::validate::sha256_hex;
use crate::fs::beneath;

/// The archive folder in `tasks/`.
pub const ARCHIVE_DIR: &str = "archive";
/// The record of deleted task IDs in `tasks/`.
pub const DELETED_FILE: &str = "deleted.yaml";
/// Mode of the folders the archive creates.
const DIR_MODE: sys::mode_t = 0o755;
const DAY_NANOS: i128 = 86_400 * 1_000_000_000;
/// The most bytes one read of the whole archive takes (the files past it are left out).
pub const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;

/// One archived task: `archive/<year>/<id>.md`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Archived {
    pub id: String,
    pub year: String,
}

impl Archived {
    /// Its file relative to the tasks folder: `archive/2026/TASK-000012.md`.
    pub fn file(&self) -> String {
        format!("{ARCHIVE_DIR}/{}/{}", self.year, file_name(&self.id))
    }
}

/// A year folder's name: four digits.
pub fn is_year(name: &str) -> bool {
    name.len() == 4 && name.bytes().all(|b| b.is_ascii_digit())
}

/// The archive folder's year for `created_at` (the year as written), when it has one.
pub fn year_of(created_at: &str) -> Option<&str> {
    created_at.get(..4).filter(|y| is_year(y))
}

fn sorted_names(dir: BorrowedFd) -> io::Result<Vec<std::ffi::OsString>> {
    let mut names = beneath::list(dir)?;
    names.sort();
    Ok(names)
}

fn is_dir_at(dir: BorrowedFd, name: &OsStr) -> bool {
    beneath::lstat_at(dir, name).is_ok_and(|st| st.st_mode & sys::S_IFMT == sys::S_IFDIR)
}

fn is_file_at(dir: BorrowedFd, name: &OsStr) -> bool {
    beneath::lstat_at(dir, name).is_ok_and(|st| st.st_mode & sys::S_IFMT == sys::S_IFREG)
}

/// Opens folder `name` of `dir` (never through a link); `None` when it is missing.
fn open_dir(dir: BorrowedFd, name: &OsStr) -> io::Result<Option<OwnedFd>> {
    match beneath::open_child(dir, name, sys::O_RDONLY | sys::O_DIRECTORY) {
        Ok(fd) => Ok(Some(fd)),
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The archive of the open tasks folder `dir`, by name only (no file is read): every `archive/<year>/TASK-NNNNNN.md`
/// that is a regular file, by year then ID. No `archive/` is an empty index; a link is never followed.
pub fn index_at(dir: BorrowedFd) -> io::Result<Vec<Archived>> {
    let Some(archive) = open_dir(dir, OsStr::new(ARCHIVE_DIR))? else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for year in sorted_names(archive.as_fd())? {
        let Some(y) = year.to_str().filter(|y| is_year(y)) else {
            continue;
        };
        if !is_dir_at(archive.as_fd(), &year) {
            continue;
        }
        let Ok(Some(year_fd)) = open_dir(archive.as_fd(), &year) else {
            continue;
        };
        for name in sorted_names(year_fd.as_fd())? {
            let Some(id) = name.to_str().and_then(claimed_id).filter(|i| is_task_id(i)) else {
                continue;
            };
            if is_file_at(year_fd.as_fd(), &name) {
                out.push(Archived {
                    id: id.to_owned(),
                    year: y.to_owned(),
                });
            }
        }
    }
    Ok(out)
}

/// Opens the tasks folder `rel` of the AI workspace `root` beneath it.
fn open_tasks(root: &Path, rel: &Path) -> io::Result<OwnedFd> {
    let root_fd = beneath::open_root(root)?;
    beneath::open_at(root_fd.as_fd(), rel, sys::O_RDONLY | sys::O_DIRECTORY, 0)
}

/// [`index_at`] for the tasks folder `rel` of the AI workspace `root`.
pub fn index(root: &Path, rel: &Path) -> io::Result<Vec<Archived>> {
    index_at(open_tasks(root, rel)?.as_fd())
}

/// Reads and checks the archived task `a` of the tasks folder `dir` (`Err`: the sentence why it is no valid task).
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
    };
    Ok((state, f.bytes.len() as u64))
}

/// Every valid archived task of the tasks folder `rel` (of the AI workspace `root`), newest change first, within
/// [`MAX_ARCHIVE_BYTES`]; a file that is not a valid task is left out.
pub fn archived(root: &Path, rel: &Path) -> io::Result<Vec<TaskState>> {
    let dir = open_tasks(root, rel)?;
    let mut left = MAX_ARCHIVE_BYTES;
    let mut out: Vec<TaskState> = Vec::new();
    for a in index_at(dir.as_fd())? {
        if out.iter().any(|t| t.task.id == a.id) {
            continue;
        }
        if let Ok((t, size)) = read_one(dir.as_fd(), &a, left) {
            left = left.saturating_sub(size);
            out.push(t);
        }
    }
    out.sort_by(|a, b| {
        (instant(&b.task.updated_at), &b.task.id).cmp(&(instant(&a.task.updated_at), &a.task.id))
    });
    Ok(out)
}

/// The archived task `id` of the tasks folder `rel` (of the AI workspace `root`): `Ok(None)` when the archive does
/// not hold it, `Err` (the sentence) when its file is not a valid task.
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

// ---- Deleted IDs ----------------------------------------------------------------------------------------------------

/// Reads `deleted.yaml`'s bytes (lenient: its usable IDs count).
pub fn parse_deleted(bytes: &[u8]) -> Order {
    backlog::parse_ids(bytes, "deleted", DELETED_FILE)
}

/// The bytes of `deleted.yaml` for `ids`: one ID per line, LF, a final newline.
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

/// The deleted IDs of the open tasks folder `dir` (none when `deleted.yaml` is missing).
pub fn deleted_at(dir: BorrowedFd) -> io::Result<Vec<String>> {
    let name = std::ffi::OsString::from(DELETED_FILE);
    match beneath::lstat_at(dir, &name) {
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => return Ok(Vec::new()),
        Err(e) => return Err(e),
        Ok(_) => {}
    }
    let f = read_file(dir, &name, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_BYTES)
        .map_err(|why| io::Error::other(format!("{DELETED_FILE} cannot be read: {why}")))?;
    Ok(parse_deleted(&f.bytes).ids)
}

/// The highest task number no new task may take besides the folder's own: the archived and the deleted IDs of the
/// open tasks folder `dir` (0 when there are none). An archive or a `deleted.yaml` that cannot be read is an error:
/// a number is never guessed.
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

// ---- Which tasks are due ---------------------------------------------------------------------------------------------

fn nanos(t: SystemTime) -> i128 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    }
}

/// When done task `t` is due by age: its newest change plus `after_days`.
fn due_at(t: &TaskState, after_days: u32) -> Option<i128> {
    Some(instant(&t.task.updated_at)? + i128::from(after_days) * DAY_NANOS)
}

/// The done tasks of `board` due for the archive at `now` with archiving after `after_days` days (`0`: none), oldest
/// change first.
pub fn candidates(board: &Board, now: SystemTime, after_days: u32) -> Vec<String> {
    if after_days == 0 {
        return Vec::new();
    }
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

/// How long until the next done task of `board` becomes due (`None`: none waits, or archiving is off).
pub fn next_due(board: &Board, now: SystemTime, after_days: u32) -> Option<Duration> {
    if after_days == 0 {
        return None;
    }
    let now = nanos(now);
    board
        .tasks
        .iter()
        .filter(|t| t.task.status == Status::Done)
        .filter_map(|t| due_at(t, after_days))
        .filter(|&t| t > now)
        .min()
        .map(|t| Duration::from_nanos(u64::try_from(t - now).unwrap_or(u64::MAX)))
}

// ---- Moving -----------------------------------------------------------------------------------------------------------

/// What one archive pass did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveReport {
    /// Tasks moved into the archive.
    pub moved: Vec<String>,
    /// Tasks whose interrupted move was finished (the folder's second name removed).
    pub finished: Vec<String>,
    /// Tasks not moved, with the reason (nothing of them changed).
    pub failed: Vec<(String, String)>,
}

impl ArchiveReport {
    /// Whether the pass changed the folder.
    pub fn changed(&self) -> bool {
        !self.moved.is_empty() || !self.finished.is_empty()
    }
}

/// Creates folder `name` in `dir` when missing and opens it (never through a link).
fn ensure_dir(dir: BorrowedFd, name: &OsStr) -> io::Result<OwnedFd> {
    match beneath::mkdir_at(dir, name, DIR_MODE) {
        Ok(()) => {
            let _ = beneath::sync_dir(dir);
        }
        Err(e) if e.raw_os_error() == Some(sys::EEXIST) => {}
        Err(e) => return Err(e),
    }
    beneath::open_child(dir, name, sys::O_RDONLY | sys::O_DIRECTORY)
}

/// Whether `a` and `b` are the same file.
pub fn same_file(a: &sys::stat, b: &sys::stat) -> bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino
}

/// Moves `TASK-NNNNNN.md` of `id` from the tasks folder `dir` to `archive/<year>/`, never over anything. `Err` leaves
/// the folder as it was (or, after a hard link whose removal failed, the same file under both names).
pub(crate) fn move_into(dir: BorrowedFd, id: &str, year: &str) -> io::Result<()> {
    let archive = ensure_dir(dir, OsStr::new(ARCHIVE_DIR))?;
    let year_fd = ensure_dir(archive.as_fd(), OsStr::new(year))?;
    let name = std::ffi::OsString::from(file_name(id));
    match beneath::rename_at(dir, &name, year_fd.as_fd(), &name, true) {
        Err(e) if e.raw_os_error() == Some(sys::EINVAL) => {
            // No RENAME_NOREPLACE here: a hard link never replaces anything; then the folder's name goes.
            beneath::link_at(dir, &name, year_fd.as_fd(), &name)?;
            let _ = beneath::sync_dir(year_fd.as_fd());
            beneath::unlink_at(dir, &name)?;
        }
        other => other?,
    }
    let _ = beneath::sync_dir(year_fd.as_fd());
    let _ = beneath::sync_dir(dir);
    Ok(())
}

/// Removes task `id`'s file from the tasks folder `dir` (a deletion; the caller recorded the ID first).
pub(crate) fn remove_task(dir: BorrowedFd, id: &str) -> io::Result<()> {
    beneath::unlink_at(dir, OsStr::new(&file_name(id)))?;
    let _ = beneath::sync_dir(dir);
    Ok(())
}

/// Removes from the tasks folder `dir` the name of each task of `board` that the archive `index` holds as the same
/// file (a move interrupted between its link and its removal). Answers the IDs whose name was removed.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn years_and_deleted_ids() {
        assert!(is_year("2026"));
        for bad in ["26", "20266", "20x6", ""] {
            assert!(!is_year(bad), "{bad}");
        }
        assert_eq!(year_of("2026-11-30T10:00:00+01:00"), Some("2026"));
        assert_eq!(year_of("x"), None);
        let ids = vec!["TASK-000003".to_owned(), "TASK-000012".to_owned()];
        assert_eq!(parse_deleted(emit_deleted(&ids).as_bytes()).ids, ids);
        assert!(parse_deleted(emit_deleted(&[]).as_bytes()).ids.is_empty());
        let bad = parse_deleted(b"deleted: [TASK-000001, nope]\norder: []\n");
        assert_eq!(bad.ids, ["TASK-000001"]);
        assert_eq!(bad.problems.len(), 2);
        assert_eq!(
            Archived {
                id: "TASK-000012".into(),
                year: "2026".into()
            }
            .file(),
            "archive/2026/TASK-000012.md"
        );
    }
}
