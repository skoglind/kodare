//! The state of a `tasks/` folder (T-TASK-a, D-200): every task file read and checked, the backlog's order applied,
//! deterministic — for the app (the Tasks tab, widget and window) and `kodare-task` alike.
//!
//! - [`derive`] opens the folder beneath the AI workspace ([`crate::fs::beneath`]: a `tasks` link is followed only
//!   while it stays inside it) and calls [`derive_dir`]; within the folder no link is followed (a task file that is a
//!   link is `unreadable`). Only regular files are read, at most [`MAX_FILE_BYTES`] + 1 bytes each and
//!   [`MAX_FOLDER_BYTES`] in all; a FIFO never blocks the read.
//! - [`derive_entries`] works on what was read and touches no file: the valid tasks in board order — the backlog's
//!   order of the open tasks ([`super::backlog::arrange`]), then the done tasks newest first — and every task file
//!   with a problem.
//! - A task file that is invalid and younger than [`INCOMPLETE_WINDOW`] is `incomplete` (being written by hand):
//!   [`Board::recheck_after_ms`] says when to derive again.

use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{self, Read};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use super::backlog;
use super::file::{validate_task, MAX_FILE_BYTES};
use super::model::{claimed_id, Assignee, Status, Task, BACKLOG_FILE};
use crate::decisions::create::is_temp_name;
use crate::decisions::status::instant;
use crate::decisions::validate::{sha256_hex, Problem};
use crate::fs::beneath;

/// A task file that fails validation and is younger than this is `incomplete`, not invalid.
pub const INCOMPLETE_WINDOW: Duration = Duration::from_secs(2);
/// The most task-file bytes one derivation reads; the files past it are listed as `unreadable`.
pub const MAX_FOLDER_BYTES: u64 = 64 * 1024 * 1024;

/// A file's bytes as read.
#[derive(Debug, Clone)]
pub struct FileBytes {
    pub bytes: Vec<u8>,
    pub mtime: SystemTime,
}

/// One task file (or `backlog.yaml`) of the folder as read; `read` is `Err` with the sentence why not.
#[derive(Debug, Clone)]
pub struct RawEntry {
    pub name: OsString,
    pub read: Result<FileBytes, String>,
}

/// A valid task with its file's name and SHA-256 (the version a change is checked against).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskState {
    pub file: String,
    pub sha256: String,
    #[serde(flatten)]
    pub task: Task,
}

/// What is wrong with a task file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileStatus {
    Invalid,
    /// Invalid, but younger than [`INCOMPLETE_WINDOW`]: probably being written.
    Incomplete,
    /// Not a regular file, a link, unreadable, or past the folder's budget.
    Unreadable,
}

/// A task file that is not a valid task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProblem {
    pub name: String,
    pub status: FileStatus,
    pub problems: Vec<Problem>,
    /// Why it could not be read.
    pub detail: Option<String>,
}

/// The derived state of a `tasks/` folder.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    /// The valid tasks: the open ones in the backlog's order, then the done ones newest first (`updated_at`).
    pub tasks: Vec<TaskState>,
    /// The open tasks' IDs in order (what `backlog.yaml` says, completed).
    pub order: Vec<String>,
    /// Task files with a problem, by name.
    pub files: Vec<FileProblem>,
    /// Problems of `backlog.yaml` (its usable entries still count).
    pub backlog_problems: Vec<Problem>,
    /// Whether `backlog.yaml` exists.
    pub has_backlog: bool,
    /// Set when a file is `incomplete`: derive again after this many milliseconds.
    pub recheck_after_ms: Option<u64>,
}

impl Board {
    pub fn task(&self, id: &str) -> Option<&TaskState> {
        self.tasks.iter().find(|t| t.task.id == id)
    }

    /// The next task: the top todo task of the backlog.
    pub fn next(&self) -> Option<&TaskState> {
        self.tasks.iter().find(|t| t.task.status == Status::Todo)
    }

    /// The tasks in progress assigned to `who` (WIP 1 per agent).
    pub fn in_progress_of(&self, who: Assignee) -> impl Iterator<Item = &TaskState> {
        self.tasks
            .iter()
            .filter(move |t| t.task.status == Status::InProgress && t.task.assignee == who)
    }

    /// The highest task number among the valid tasks and the task-file names with a problem.
    pub fn highest_number(&self) -> u32 {
        self.tasks
            .iter()
            .map(|t| t.task.id.as_str())
            .chain(self.files.iter().filter_map(|f| claimed_id(&f.name)))
            .filter_map(super::model::number_of)
            .max()
            .unwrap_or(0)
    }

    /// Whether any task file has a problem (incomplete files do not count).
    pub fn has_invalid(&self) -> bool {
        self.files
            .iter()
            .any(|f| f.status != FileStatus::Incomplete)
    }
}

/// Reads one file of `dir` without following a link, when its size fits in `left` (of the folder's `budget`).
pub(crate) fn read_file(
    dir: BorrowedFd,
    name: &OsString,
    left: u64,
    budget: u64,
) -> Result<FileBytes, String> {
    let fd = beneath::open_child(dir, name, sys::O_RDONLY | sys::O_NONBLOCK | sys::O_NOCTTY)
        .map_err(|e| match e.raw_os_error() {
            Some(sys::ELOOP) => "a link is not followed in the tasks folder".to_owned(),
            _ => e.to_string(),
        })?;
    let st = beneath::fstat(fd.as_fd()).map_err(|e| e.to_string())?;
    if st.st_mode & sys::S_IFMT != sys::S_IFREG {
        return Err("not a regular file".into());
    }
    let size = u64::try_from(st.st_size)
        .unwrap_or(0)
        .min(MAX_FILE_BYTES as u64 + 1);
    if size > left {
        return Err(format!(
            "not read: the tasks folder holds more than {} MiB of task files",
            budget >> 20
        ));
    }
    let mtime = UNIX_EPOCH
        + Duration::new(
            u64::try_from(st.st_mtime).unwrap_or(0),
            u32::try_from(st.st_mtime_nsec).unwrap_or(0),
        );
    let mut bytes = Vec::new();
    std::fs::File::from(fd)
        .take((MAX_FILE_BYTES as u64 + 1).min(left))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(FileBytes { bytes, mtime })
}

/// Whether a folder entry is read: a task file's name, or `backlog.yaml`.
fn wanted(name: &str) -> bool {
    !is_temp_name(name) && (name == BACKLOG_FILE || claimed_id(name).is_some())
}

/// Reads the task files and `backlog.yaml` of the open folder `dir` (in name order, so the same files are read each
/// time the budget runs out).
pub fn read_dir(dir: BorrowedFd) -> io::Result<Vec<RawEntry>> {
    let mut names: Vec<OsString> = beneath::list(dir)?
        .into_iter()
        .filter(|n| n.to_str().is_some_and(wanted))
        .collect();
    names.sort();
    let mut left = MAX_FOLDER_BYTES;
    Ok(names
        .into_iter()
        .map(|name| {
            let read = read_file(dir, &name, left, MAX_FOLDER_BYTES);
            if let Ok(f) = &read {
                left = left.saturating_sub(f.bytes.len() as u64);
            }
            RawEntry { name, read }
        })
        .collect())
}

/// [`read_dir`] then [`derive_entries`] for the open folder `dir`.
pub fn derive_dir(dir: BorrowedFd, now: SystemTime) -> io::Result<Board> {
    Ok(derive_entries(read_dir(dir)?, now))
}

/// The state of the `tasks/` folder `rel` (relative to `root`, the AI workspace) at `now`.
pub fn derive(root: &Path, rel: &Path, now: SystemTime) -> io::Result<Board> {
    let root_fd = beneath::open_root(root)?;
    let dir = beneath::open_at(root_fd.as_fd(), rel, sys::O_RDONLY | sys::O_DIRECTORY, 0)?;
    derive_dir(dir.as_fd(), now)
}

fn young_left(mtime: SystemTime, now: SystemTime) -> Option<Duration> {
    let age = now.duration_since(mtime).unwrap_or(Duration::ZERO);
    INCOMPLETE_WINDOW.checked_sub(age).filter(|d| !d.is_zero())
}

/// The state of what was read, at `now`.
pub fn derive_entries(entries: Vec<RawEntry>, now: SystemTime) -> Board {
    let mut board = Board::default();
    let mut tasks: Vec<TaskState> = Vec::new();
    let mut listed: Vec<String> = Vec::new();
    let mut recheck: Option<Duration> = None;
    for entry in entries {
        let name = entry.name.to_string_lossy().into_owned();
        if name == BACKLOG_FILE {
            board.has_backlog = true;
            match entry.read {
                Ok(f) => {
                    let order = backlog::parse(&f.bytes);
                    listed = order.ids;
                    board.backlog_problems = order.problems;
                }
                Err(detail) => board.backlog_problems.push(Problem {
                    code: crate::decisions::validate::Code::WrongType,
                    path: String::new(),
                    message: format!("{BACKLOG_FILE} cannot be read: {detail}"),
                    line: None,
                    column: None,
                }),
            }
            continue;
        }
        match entry.read {
            Err(detail) => board.files.push(FileProblem {
                name,
                status: FileStatus::Unreadable,
                problems: Vec::new(),
                detail: Some(detail),
            }),
            Ok(f) => match validate_task(&name, &f.bytes) {
                Ok(task) => tasks.push(TaskState {
                    file: name,
                    sha256: sha256_hex(&f.bytes),
                    task,
                }),
                Err(problems) => {
                    let young = young_left(f.mtime, now);
                    if let Some(left) = young {
                        recheck = Some(recheck.map_or(left, |r| r.min(left)));
                    }
                    board.files.push(FileProblem {
                        name,
                        status: if young.is_some() {
                            FileStatus::Incomplete
                        } else {
                            FileStatus::Invalid
                        },
                        problems,
                        detail: None,
                    });
                }
            },
        }
    }
    board.order = backlog::arrange(tasks.iter().map(|t| &t.task), &listed);
    let rank: HashMap<&str, usize> = board
        .order
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut open: Vec<TaskState> = Vec::new();
    let mut done: Vec<TaskState> = Vec::new();
    for t in tasks {
        if t.task.status == Status::Done {
            done.push(t);
        } else {
            open.push(t);
        }
    }
    open.sort_by_key(|t| rank.get(t.task.id.as_str()).copied().unwrap_or(usize::MAX));
    done.sort_by(|a, b| {
        (instant(&b.task.updated_at), &b.task.id).cmp(&(instant(&a.task.updated_at), &a.task.id))
    });
    board.tasks = open.into_iter().chain(done).collect();
    board.recheck_after_ms = recheck.map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    board
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(id: &str, status: &str, created: &str, updated: &str) -> String {
        let reason = if status == "blocked" { "waits" } else { "null" };
        format!(
            "---\nschema_version: 1\nid: {id}\ntitle: T {id}\nstatus: {status}\ncreated_at: {created}\n\
             updated_at: {updated}\ncreated_by: user\nassignee: claude\nlabels: []\nblocked_reason: {reason}\n\
             refs: []\n---\n\n## Description\n\n## Done when\n\n## Log\n"
        )
    }

    fn entry(name: &str, text: &str, mtime: SystemTime) -> RawEntry {
        RawEntry {
            name: name.into(),
            read: Ok(FileBytes {
                bytes: text.as_bytes().to_vec(),
                mtime,
            }),
        }
    }

    #[test]
    fn a_folder_derived() {
        let old = UNIX_EPOCH + Duration::from_secs(1_000);
        let now = UNIX_EPOCH + Duration::from_secs(2_000);
        let t = "2026-11-29T10:00:00+01:00";
        let entries = vec![
            entry(
                "TASK-000001.md",
                &file("TASK-000001", "todo", "2026-11-29T09:00:00+01:00", t),
                old,
            ),
            entry(
                "TASK-000002.md",
                &file("TASK-000002", "done", t, "2026-11-29T11:00:00+01:00"),
                old,
            ),
            entry(
                "TASK-000003.md",
                &file("TASK-000003", "done", t, "2026-11-29T12:00:00+01:00"),
                old,
            ),
            entry(
                "TASK-000004.md",
                &file("TASK-000004", "in_progress", t, t),
                old,
            ),
            entry("TASK-000005.md", "---\nnot: valid\n---\n", old),
            entry("TASK-000006.md", "---\nbeing: written\n", now),
            RawEntry {
                name: "TASK-000007.md".into(),
                read: Err("not a regular file".into()),
            },
            entry(
                BACKLOG_FILE,
                "order: [TASK-000004, TASK-000003, TASK-000099]\n",
                old,
            ),
        ];
        let board = derive_entries(entries, now);
        let ids: Vec<&str> = board.tasks.iter().map(|t| t.task.id.as_str()).collect();
        assert_eq!(
            ids,
            ["TASK-000004", "TASK-000001", "TASK-000003", "TASK-000002"]
        );
        assert_eq!(board.order, ["TASK-000004", "TASK-000001"]);
        assert_eq!(board.next().unwrap().task.id, "TASK-000001");
        assert_eq!(board.in_progress_of(Assignee::Claude).count(), 1);
        assert_eq!(board.in_progress_of(Assignee::User).count(), 0);
        let statuses: Vec<(&str, FileStatus)> = board
            .files
            .iter()
            .map(|f| (f.name.as_str(), f.status))
            .collect();
        assert_eq!(
            statuses,
            [
                ("TASK-000005.md", FileStatus::Invalid),
                ("TASK-000006.md", FileStatus::Incomplete),
                ("TASK-000007.md", FileStatus::Unreadable),
            ]
        );
        assert_eq!(board.recheck_after_ms, Some(2_000));
        assert_eq!(board.highest_number(), 7);
        assert!(board.has_backlog);
        assert!(board.has_invalid());
        assert_eq!(board.tasks[0].sha256.len(), 64);
    }

    #[test]
    fn read_from_disk_without_following_links() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let dir = aiws.join("tasks");
        std::fs::create_dir(&dir).unwrap();
        let t = "2026-11-29T10:00:00+01:00";
        std::fs::write(
            dir.join("TASK-000001.md"),
            file("TASK-000001", "todo", t, t),
        )
        .unwrap();
        std::fs::write(dir.join("README.md"), "# not a task").unwrap();
        std::fs::write(dir.join("notes.txt"), "ignored").unwrap();
        std::fs::write(aiws.join("outside.md"), file("TASK-000002", "todo", t, t)).unwrap();
        crate::platform::os::symlink(aiws.join("outside.md"), dir.join("TASK-000002.md")).unwrap();
        let board = derive(&aiws, Path::new("tasks"), SystemTime::now()).unwrap();
        assert_eq!(board.tasks.len(), 1);
        assert_eq!(board.files.len(), 1);
        assert_eq!(board.files[0].status, FileStatus::Unreadable);
        assert!(!board.has_backlog);
        assert_eq!(
            derive(&aiws, Path::new("none"), SystemTime::now())
                .unwrap_err()
                .raw_os_error(),
            Some(sys::ENOENT)
        );
    }
}
