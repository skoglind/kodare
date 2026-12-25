//! The write side of a `tasks/` folder: its gates, as for `decisions/`
//! ([`crate::decisions::gate`]), and its writes, on the folder's descriptor opened beneath the AI
//! workspace. Every read-modify-write holds the folder's lock, so Kodare and `kodare-task` never
//! interleave. Only a new task makes a missing folder.

use crate::platform::os;
use crate::platform::sys;
use crate::platform::sys::{AsFd, OwnedFd};
use std::ffi::{OsStr, OsString};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::board::{derive_dir, Board};
use super::model::TASKS_DIR;
use crate::aiws::lock::{self, ExternalAccess, ExternalHold, Locks, Refusal};
use crate::aiws::AiwsStatus;
use crate::error::AppError;
use crate::fs::beneath;
use crate::records::create::{create_exclusive, CreateError, FILE_MODE};
use crate::records::folder;

/// A change takes a few ms.
const LOCK_WAIT: Duration = Duration::from_secs(5);

/// For the CLI it also holds the AI workspace's lock, when it took it, until it is dropped.
#[derive(Debug)]
pub struct Folder {
    dir: OwnedFd,
    path: PathBuf,
    hold: Option<ExternalHold>,
}

/// Held while it lives.
pub struct Locked<'a> {
    folder: &'a Folder,
    _lock: os::DirLock<'a>,
}

impl std::fmt::Debug for Locked<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Locked")
            .field("folder", &self.folder)
            .finish_non_exhaustive()
    }
}

impl Folder {
    /// For messages: absolute, through the AI workspace's canonical path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// None for Kodare's gate, which holds its own lock.
    pub fn access(&self) -> Option<ExternalAccess> {
        self.hold.as_ref().map(|h| h.access)
    }

    /// Waits for another writer's change to end.
    pub fn lock(&self) -> io::Result<Locked<'_>> {
        self.lock_within(LOCK_WAIT)
    }

    fn lock_within(&self, wait: Duration) -> io::Result<Locked<'_>> {
        let lock = os::lock_dir(self.dir.as_fd(), wait).map_err(|e| match e.kind() {
            io::ErrorKind::TimedOut => io::Error::new(
                e.kind(),
                format!(
                    "another program holds {} and does not let go of it: Kodare, or a kodare-task that was stopped (with \
                     Ctrl+Z, for example) and is to go on or end; nothing was written",
                    self.path.display()
                ),
            ),
            _ => e,
        })?;
        Ok(Locked {
            folder: self,
            _lock: lock,
        })
    }
}

impl Locked<'_> {
    /// For the archive's moves, made under this lock.
    pub(crate) fn dir(&self) -> crate::platform::sys::BorrowedFd<'_> {
        self.folder.dir.as_fd()
    }

    pub fn board(&self, now: SystemTime) -> io::Result<Board> {
        derive_dir(self.folder.dir.as_fd(), now)
    }

    /// Never replaces anything.
    pub fn create(&self, name: &str, bytes: &[u8]) -> Result<(), CreateError> {
        create_exclusive(self.folder.dir.as_fd(), OsStr::new(name), bytes)
    }

    /// Or creates it. Atomic; a link at `name` is replaced, not followed.
    pub fn replace(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        let dir = self.folder.dir.as_fd();
        let temp: OsString = format!(".{name}.tmp-{}", uuid::Uuid::new_v4().simple()).into();
        let mut file = beneath::create_new(dir, &temp, sys::O_WRONLY, 0o600)?;
        let written = (|| {
            file.write_all(bytes)?;
            beneath::fchmod(file.as_fd(), FILE_MODE)?;
            file.sync_all()
        })();
        drop(file);
        let renamed =
            written.and_then(|()| beneath::rename_at(dir, &temp, dir, OsStr::new(name), false));
        if let Err(e) = renamed {
            let _ = beneath::unlink_at(dir, &temp);
            return Err(e);
        }
        let _ = beneath::sync_dir(dir);
        Ok(())
    }
}

fn missing_text(path: &Path) -> String {
    format!(
        "The tasks folder {} does not exist. Create the first task with \"kodare-task new\" (it creates the folder), \
         or choose \"Create folders\" in Kodare (Settings › Project). Nothing was written.",
        path.display()
    )
}

/// Beneath the AI workspace `aiws` (canonical); made when missing and `create`.
fn open(
    aiws: &Path,
    name: &OsStr,
    hold: Option<ExternalHold>,
    create: bool,
) -> Result<Folder, Refusal> {
    let path = aiws.join(name);
    let refusal = |e: io::Error| {
        Refusal::State(match e.raw_os_error() {
            Some(sys::ENOENT) => AppError::Unavailable(missing_text(&path)),
            Some(sys::ENOTDIR) => AppError::NotADirectory(path.display().to_string()),
            _ if beneath::is_escape(&e) => AppError::Unavailable(format!(
                "the tasks folder {} leads outside its AI workspace; nothing was written",
                path.display()
            )),
            _ => AppError::io_at(&path, e),
        })
    };
    let root = beneath::open_root(aiws).map_err(refusal)?;
    let flags = sys::O_RDONLY | sys::O_DIRECTORY;
    let dir = match beneath::open_at(root.as_fd(), Path::new(name), flags, 0) {
        Err(e) if create && e.raw_os_error() == Some(sys::ENOENT) => {
            match beneath::mkdir_at(root.as_fd(), name, 0o755) {
                Ok(()) => {}
                Err(e) if e.raw_os_error() == Some(sys::EEXIST) => {}
                Err(e) => return Err(refusal(e)),
            }
            beneath::open_at(root.as_fd(), Path::new(name), flags, 0)
        }
        other => other,
    }
    .map_err(refusal)?;
    Ok(Folder { dir, path, hold })
}

/// Kodare's gate; `root` is canonical. A missing folder is made when `create`.
pub fn gate_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
    create: bool,
) -> Result<Folder, Refusal> {
    lock::gate_with(locks, status, project_id, root)?;
    open(&status.canonical, OsStr::new(TASKS_DIR), None, create)
}

/// The CLI's gate. Creates nothing but a missing tasks folder when `create`.
pub fn gate_external(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
    create: bool,
) -> Result<Folder, Refusal> {
    let hold = lock::gate_external(status, project_id, root)?;
    open(&status.canonical, OsStr::new(TASKS_DIR), Some(hold), create)
}

/// The CLI's gate for a folder named without a project: its parent is the AI workspace.
pub fn gate_external_folder(tasks: &Path, create: bool) -> Result<Folder, Refusal> {
    folder::gate_external_folder(tasks, "tasks", |aiws, name, hold| {
        open(aiws, name, Some(hold), create)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_writes_at_a_time_and_a_link_is_replaced_not_followed() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let tasks = aiws.join("tasks");
        let folder = gate_external_folder(&tasks, true).unwrap();
        let locked = folder.lock().unwrap();
        let second = gate_external_folder(&tasks, false).unwrap();
        // In a thread of its own: Windows lets the one that holds the lock take it again.
        let held = std::thread::scope(|s| {
            let try_it = || second.lock_within(Duration::from_millis(50)).err();
            s.spawn(try_it).join().unwrap()
        });
        assert_eq!(held.unwrap().kind(), io::ErrorKind::TimedOut);

        locked.create("TASK-000001.md", b"one").unwrap();
        locked.create("TASK-000001.md", b"two").unwrap_err();
        assert_eq!(std::fs::read(tasks.join("TASK-000001.md")).unwrap(), b"one");
        std::fs::write(aiws.join("target"), b"keep").unwrap();
        crate::platform::os::symlink(aiws.join("target"), tasks.join("backlog.yaml")).unwrap();
        locked.replace("backlog.yaml", b"order: []\n").unwrap();
        assert_eq!(std::fs::read(aiws.join("target")).unwrap(), b"keep");
        assert!(!tasks.join("backlog.yaml").is_symlink());
        assert_eq!(std::fs::read_dir(&tasks).unwrap().count(), 2);
    }
}
