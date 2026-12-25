//! The state of a `tasks/` folder, deterministic, for the app and `kodare-task` alike. Untrusted:
//! opened beneath the AI workspace, no link followed within it, only regular files read and those
//! bounded. A file that is invalid but young is `incomplete`, probably being written by hand.

use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::backlog;
use super::file::{read_task, two_tasks};
use super::model::{
    claimed_id, file_name, id_of, Assignee, Status, Task, BACKLOG_FILE, MAX_NUMBER,
};
use crate::fs::beneath;
use crate::hex::sha256_hex;
use crate::records::check::Problem;
use crate::records::create::is_temp_name;
use crate::records::folder::young_left;
use crate::records::folder::{mtime, read_open};
use crate::sync::lock;
use crate::time::instant;
use crate::time::ms;

/// For one derivation; the files past it are listed as `unreadable`.
pub use crate::records::folder::MAX_FOLDER_BYTES;

#[derive(Debug, Clone)]
pub struct FileBytes {
    pub bytes: Vec<u8>,
    pub mtime: SystemTime,
    stamp: Stamp,
}

/// `read` is `Err` with the sentence why not.
#[derive(Debug, Clone)]
pub struct Entry {
    pub name: String,
    pub read: Result<Arc<Parsed>, String>,
}

/// A file as it was understood, whatever the time is.
#[derive(Debug)]
pub struct Parsed {
    mtime: SystemTime,
    size: u64,
    content: Content,
}

#[derive(Debug)]
enum Content {
    Backlog(backlog::Order),
    Task {
        sha256: String,
        /// See [`read_task`].
        task: Result<(Box<Task>, Vec<Problem>), Vec<Problem>>,
    },
}

impl Parsed {
    pub fn of(name: &str, bytes: &[u8], mtime: SystemTime) -> Self {
        let content = if name == BACKLOG_FILE {
            Content::Backlog(backlog::parse(bytes))
        } else {
            Content::Task {
                sha256: sha256_hex(bytes),
                task: read_task(name, bytes).map(|(task, unwritable)| (Box::new(task), unwritable)),
            }
        };
        Parsed {
            mtime,
            size: bytes.len() as u64,
            content,
        }
    }
}

/// While it is the same the file is: which file, its size, and when it was written and changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    file: u64,
    size: i64,
    written: (i64, i64),
    changed: (i64, i64),
}

impl Stamp {
    #[allow(clippy::unnecessary_cast, clippy::useless_conversion)] // The fields' types differ by system.
    fn of(st: &sys::stat) -> Self {
        Stamp {
            file: st.st_ino as u64,
            size: st.st_size as i64,
            written: (st.st_mtime as i64, st.st_mtime_nsec as i64),
            changed: sys::changed(st),
        }
    }

    /// Whether the file can be written again within the same tick of a coarse clock (2 s on FAT).
    fn is_settled(&self, now: SystemTime) -> bool {
        self.written.0.max(self.changed.0) + 2 < ms(now) / 1000
    }
}

/// What was read of a folder, by name.
type Kept = HashMap<OsString, (Stamp, Arc<Parsed>)>;

/// By folder (device and file). Emptied when a further one would be too many.
static KEPT: LazyLock<Mutex<HashMap<(u64, u64), Kept>>> = LazyLock::new(Mutex::default);
const MAX_KEPT: usize = 16;

/// The SHA-256 of its file is the version a change is checked against.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskState {
    pub file: String,
    pub sha256: String,
    #[serde(flatten)]
    pub task: Task,
    /// See [`read_task`].
    #[serde(skip)]
    pub unwritable: Vec<Problem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileStatus {
    Invalid,
    /// Invalid, but young: probably being written.
    Incomplete,
    /// Not a regular file, a link, unreadable, or past the folder's budget.
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProblem {
    pub name: String,
    pub status: FileStatus,
    pub problems: Vec<Problem>,
    /// Why it could not be read.
    pub detail: Option<String>,
}

/// Derived.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    /// The open ones in the backlog's order, then the done ones newest first.
    pub tasks: Vec<TaskState>,
    /// What `backlog.yaml` says, completed.
    pub order: Vec<String>,
    /// By name.
    pub files: Vec<FileProblem>,
    /// Of `backlog.yaml`, whose usable entries still count.
    pub backlog_problems: Vec<Problem>,
    pub has_backlog: bool,
    /// Listed in `backlog.yaml`, but the task file has a problem: the order cannot be rewritten
    /// without losing them.
    #[serde(skip)]
    pub listed_broken: Vec<String>,
    /// Set when a file is `incomplete`: derive again after this many milliseconds.
    pub recheck_after_ms: Option<u64>,
}

/// `agents`: [`super::agents_of`].
pub fn is_one_of(agent: &str, agents: &[String]) -> bool {
    agents.iter().any(|a| a == agent)
}

impl Board {
    pub fn task(&self, id: &str) -> Option<&TaskState> {
        self.tasks.iter().find(|t| t.task.id == id)
    }

    /// The top todo task of the backlog.
    pub fn next(&self) -> Option<&TaskState> {
        self.tasks.iter().find(|t| t.task.status == Status::Todo)
    }

    pub fn in_progress_of(&self, who: Assignee) -> impl Iterator<Item = &TaskState> {
        self.tasks
            .iter()
            .filter(move |t| t.task.status == Status::InProgress && t.task.assignee == who)
    }

    /// Claude Code's in progress that count for `agent`, or for the main session (None), which also has those of an agent
    /// that is not among `agents` any more.
    pub fn in_progress_for<'a>(
        &'a self,
        agent: Option<&'a str>,
        agents: &'a [String],
    ) -> impl Iterator<Item = &'a TaskState> {
        self.in_progress_of(Assignee::Claude)
            .filter(move |t| t.task.agent().filter(|a| is_one_of(a, agents)) == agent)
    }

    /// Among the valid tasks and the names of task files with a problem.
    pub fn highest_number(&self) -> u32 {
        self.tasks
            .iter()
            .map(|t| t.task.id.as_str())
            .chain(self.files.iter().filter_map(|f| claimed_id(&f.name)))
            .filter_map(super::model::number_of)
            .max()
            .unwrap_or(0)
    }

    /// Incomplete files do not count.
    pub fn has_invalid(&self) -> bool {
        self.files
            .iter()
            .any(|f| f.status != FileStatus::Incomplete)
    }
}

/// Without following a link, when its size fits in `left` (of the folder's `budget`).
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
    let (bytes, st) = read_open(fd, left, budget, ("tasks", "task")).map_err(|e| e.to_string())?;
    Ok(FileBytes {
        bytes,
        mtime: mtime(&st),
        stamp: Stamp::of(&st),
    })
}

/// A task file's name, or `backlog.yaml`.
fn wanted(name: &str) -> bool {
    !is_temp_name(name) && (name == BACKLOG_FILE || claimed_id(name).is_some())
}

/// In name order, so the same files are read each time the budget runs out. A file that is as `kept` has it is not read;
/// `kept` is then what was found.
fn read_dir(dir: BorrowedFd, kept: &mut Kept, now: SystemTime) -> io::Result<Vec<Entry>> {
    let mut names: Vec<OsString> = beneath::list(dir)?
        .into_iter()
        .filter(|n| n.to_str().is_some_and(wanted))
        .collect();
    names.sort();
    let mut left = MAX_FOLDER_BYTES;
    let mut before = std::mem::take(kept);
    Ok(names
        .into_iter()
        .map(|file| {
            let name = file.to_string_lossy().into_owned();
            let same = before.remove(&file).filter(|(stamp, parsed)| {
                parsed.size <= left
                    && beneath::lstat_at(dir, &file).is_ok_and(|st| Stamp::of(&st) == *stamp)
            });
            let read = match same {
                Some(same) => Ok(same),
                None => read_file(dir, &file, left, MAX_FOLDER_BYTES)
                    .map(|f| (f.stamp, Arc::new(Parsed::of(&name, &f.bytes, f.mtime)))),
            };
            let read = read.map(|(stamp, parsed)| {
                left = left.saturating_sub(parsed.size);
                if stamp.is_settled(now) {
                    kept.insert(file, (stamp, Arc::clone(&parsed)));
                }
                parsed
            });
            Entry { name, read }
        })
        .collect())
}

/// Reads every file: for a change, which is checked against what is on disk.
pub fn derive_dir(dir: BorrowedFd, now: SystemTime) -> io::Result<Board> {
    derive_kept(dir, now, &mut Kept::new())
}

fn derive_kept(dir: BorrowedFd, now: SystemTime, kept: &mut Kept) -> io::Result<Board> {
    let mut board = derive_entries(read_dir(dir, kept, now)?, now);
    name_free_numbers(dir, &mut board);
    Ok(board)
}

/// Each task file that holds two tasks says which number one of them can get.
fn name_free_numbers(dir: BorrowedFd, board: &mut Board) {
    let unnamed = two_tasks(None);
    let mut two: Vec<&mut Problem> = Vec::new();
    let highest = board.highest_number();
    for file in &mut board.files {
        two.extend(file.problems.iter_mut().filter(|p| p.message == unnamed));
    }
    if two.is_empty() {
        return;
    }
    let Ok(retired) = super::archive::retired_highest(dir) else {
        return;
    };
    for (p, number) in two.into_iter().zip(highest.max(retired) + 1..=MAX_NUMBER) {
        p.message = two_tasks(Some(&id_of(number)));
    }
}

/// To show: reads only the files that have changed since the last time. `rel` is relative to `root`, the AI workspace.
pub fn derive(root: &Path, rel: &Path, now: SystemTime) -> io::Result<Board> {
    let root_fd = beneath::open_root(root)?;
    let dir = beneath::open_at(root_fd.as_fd(), rel, sys::O_RDONLY | sys::O_DIRECTORY, 0)?;
    let st = beneath::fstat(dir.as_fd())?;
    #[allow(clippy::unnecessary_cast)] // The fields' types differ by system.
    let folder = (st.st_dev as u64, st.st_ino as u64);
    // Not held while reading: another reader meanwhile reads everything.
    let mut kept = lock(&KEPT).remove(&folder).unwrap_or_default();
    let board = derive_kept(dir.as_fd(), now, &mut kept)?;
    let mut all = lock(&KEPT);
    if all.len() >= MAX_KEPT {
        all.clear();
    }
    all.insert(folder, kept);
    Ok(board)
}

pub fn derive_entries(entries: Vec<Entry>, now: SystemTime) -> Board {
    let mut board = Board::default();
    let mut tasks: Vec<TaskState> = Vec::new();
    let mut listed: Vec<String> = Vec::new();
    let mut recheck: Option<Duration> = None;
    for Entry { name, read } in entries {
        let parsed = match read {
            Ok(parsed) => parsed,
            Err(detail) if name == BACKLOG_FILE => {
                board.has_backlog = true;
                board.backlog_problems.push(Problem {
                    code: crate::records::check::Code::WrongType,
                    path: String::new(),
                    message: format!("{BACKLOG_FILE} cannot be read: {detail}"),
                    line: None,
                    column: None,
                });
                continue;
            }
            Err(detail) => {
                board.files.push(FileProblem {
                    name,
                    status: FileStatus::Unreadable,
                    problems: Vec::new(),
                    detail: Some(detail),
                });
                continue;
            }
        };
        match &parsed.content {
            Content::Backlog(order) => {
                board.has_backlog = true;
                listed.clone_from(&order.ids);
                board.backlog_problems.clone_from(&order.problems);
            }
            Content::Task {
                sha256,
                task: Ok((task, unwritable)),
            } => tasks.push(TaskState {
                file: name,
                sha256: sha256.clone(),
                task: Task::clone(task),
                unwritable: unwritable.clone(),
            }),
            Content::Task {
                task: Err(problems),
                ..
            } => {
                let young = young_left(parsed.mtime, now);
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
                    problems: problems.clone(),
                    detail: None,
                });
            }
        }
    }
    board.listed_broken = listed
        .iter()
        .filter(|id| board.files.iter().any(|f| f.name == file_name(id)))
        .cloned()
        .collect();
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

    const T: &str = "2026-11-29T10:00:00+01:00";

    fn file(n: u32, status: &str, created: &str) -> String {
        format!(
            "---\nschema_version: 1\nid: {}\ntitle: T\nstatus: {status}\ncreated_at: {created}\n\
             updated_at: {T}\ncreated_by: user\nassignee: claude\nlabels: []\nblocked_reason: null\n\
             refs: []\n---\n\n## Description\n\n## Done when\n\n## Log\n",
            id_of(n)
        )
    }

    fn ids(board: &Board) -> Vec<&str> {
        board.tasks.iter().map(|t| t.task.id.as_str()).collect()
    }

    /// What was read before is kept, by the size and the time of the file.
    #[test]
    fn a_kept_file_that_changed_went_or_became_a_link_is_seen() {
        let tmp = tempfile::tempdir().unwrap();
        let path = |n: u32| tmp.path().join(format!("{}.md", id_of(n)));
        for n in 1..=4 {
            std::fs::write(path(n), file(n, "todo", T)).unwrap();
        }
        let dir = beneath::open_root(tmp.path()).unwrap();
        let mut kept = Kept::new();
        // Just written: it can be written again without a sign of it.
        derive_kept(dir.as_fd(), SystemTime::now(), &mut kept).unwrap();
        assert!(kept.is_empty());
        let later = SystemTime::now() + Duration::from_secs(10);
        derive_kept(dir.as_fd(), later, &mut kept).unwrap();
        let before = kept.clone();

        // Of the same size, and a moment later.
        let was = std::fs::metadata(path(1)).unwrap().modified().unwrap();
        std::fs::write(path(1), file(1, "done", T)).unwrap();
        let changed = std::fs::File::options().write(true).open(path(1)).unwrap();
        changed
            .set_modified(was + Duration::from_millis(1))
            .unwrap();
        std::fs::remove_file(path(2)).unwrap();
        std::fs::rename(path(3), tmp.path().join("outside.md")).unwrap();
        crate::platform::os::symlink("outside.md", path(3)).unwrap();
        let board = derive_kept(dir.as_fd(), later, &mut kept).unwrap();
        assert_eq!(ids(&board), [id_of(4), id_of(1)]);
        assert_eq!(board.files[0].status, FileStatus::Unreadable);
        assert_eq!(board, derive_dir(dir.as_fd(), later).unwrap());
        // The one that did not change was not read again.
        let name = path(4).file_name().unwrap().to_owned();
        assert!(Arc::ptr_eq(&kept[&name].1, &before[&name].1));
    }
}
