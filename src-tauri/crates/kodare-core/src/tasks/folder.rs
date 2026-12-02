//! The write side of a `tasks/` folder (T-TASK-a): its gates — Kodare's and the CLI's, as for `decisions/`
//! ([`crate::decisions::gate`]) — and its writes, all on the folder's descriptor opened beneath the AI workspace.
//!
//! - **Kodare** ([`gate_with`]): the AI workspace's own gate ([`lock::gate_with`]), then the folder.
//! - **The CLI** ([`gate_external`] for a project, [`gate_external_folder`] for `--dir` / `$KODARE_AIWS`): the
//!   read-only gate of [`lock::gate_external`]; it never creates `.kodare/`, the lock file or the owner record.
//! - The folder must exist, except where `create` is set (a new task, from `kodare-task new` or Kodare's quick-add):
//!   then a missing `tasks/` is made (`mkdirat` beneath the AI workspace, mode 0755) — only the folder; its README is
//!   Kodare's ("Initialize structure", and the app's `tasks::ensure_readme` where the folder came without it).
//! - Every read-modify-write holds the folder's `flock` ([`Folder::lock`]), so Kodare and `kodare-task` never
//!   interleave their changes to one task or to `backlog.yaml`.
//! - A new task file is created exclusively ([`create_exclusive`]); a changed one replaces the old atomically
//!   ([`Locked::replace`]: a temporary file, `fsync`, `renameat`, the folder `fsync`ed). Readers see the old file or
//!   the new one, never a mix.

use std::ffi::{OsStr, OsString};
use std::io::{self, Write};
use std::os::fd::{AsFd, AsRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::board::{derive_dir, Board};
use super::model::TASKS_DIR;
use crate::aiws::lock::{self, ExternalAccess, ExternalHold, Locks, Refusal};
use crate::aiws::AiwsStatus;
use crate::decisions::create::{create_exclusive, CreateError, FILE_MODE};
use crate::error::AppError;
use crate::fs::beneath;

/// A tasks folder a gate let through. For the CLI it also holds the AI workspace's lock (when it took it) until it is
/// dropped.
#[derive(Debug)]
pub struct Folder {
    dir: OwnedFd,
    path: PathBuf,
    hold: Option<ExternalHold>,
}

/// The folder's `flock`, held while it lives.
#[derive(Debug)]
pub struct Locked<'a> {
    folder: &'a Folder,
}

impl Drop for Locked<'_> {
    fn drop(&mut self) {
        // SAFETY: the descriptor is open for the folder's lifetime.
        unsafe { libc::flock(self.folder.dir.as_raw_fd(), libc::LOCK_UN) };
    }
}

impl Folder {
    /// The folder (absolute, through the AI workspace's canonical path), for messages.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// How the CLI's gate found the lock (None for Kodare's gate, which holds its own lock).
    pub fn access(&self) -> Option<ExternalAccess> {
        self.hold.as_ref().map(|h| h.access)
    }

    /// Takes the folder's exclusive `flock` (waits for another writer's change to end).
    pub fn lock(&self) -> io::Result<Locked<'_>> {
        loop {
            // SAFETY: the descriptor is open for the folder's lifetime.
            let r = unsafe { libc::flock(self.dir.as_raw_fd(), libc::LOCK_EX) };
            if r == 0 {
                return Ok(Locked { folder: self });
            }
            let e = io::Error::last_os_error();
            if e.raw_os_error() != Some(libc::EINTR) {
                return Err(e);
            }
        }
    }
}

impl Locked<'_> {
    /// The folder's descriptor (for the archive's moves, made under this lock).
    pub(crate) fn dir(&self) -> std::os::fd::BorrowedFd<'_> {
        self.folder.dir.as_fd()
    }

    /// The folder's state now.
    pub fn board(&self, now: SystemTime) -> io::Result<Board> {
        derive_dir(self.folder.dir.as_fd(), now)
    }

    /// Creates `name` with exactly `bytes`, never replacing anything.
    pub fn create(&self, name: &str, bytes: &[u8]) -> Result<(), CreateError> {
        create_exclusive(self.folder.dir.as_fd(), OsStr::new(name), bytes)
    }

    /// Replaces `name` (or creates it) with `bytes` atomically: a temporary file in the folder (exclusive, 0644,
    /// `fsync`ed) renamed over it. A link at `name` is replaced, not followed.
    pub fn replace(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        let dir = self.folder.dir.as_fd();
        let temp: OsString = format!(".{name}.tmp-{}", uuid::Uuid::new_v4().simple()).into();
        let mut file = beneath::create_new(dir, &temp, libc::O_WRONLY, 0o600)?;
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

/// The refusal for a missing tasks folder.
fn missing_text(path: &Path) -> String {
    format!(
        "The tasks folder {} does not exist. Create the first task with \"kodare-task new\" (it creates the folder), \
         or run \"Initialize structure\" for the AI workspace in Kodare. Nothing was written.",
        path.display()
    )
}

/// Opens the folder `name` in the AI workspace `aiws` (canonical) beneath it, made first when missing and `create`.
fn open(
    aiws: &Path,
    name: &OsStr,
    hold: Option<ExternalHold>,
    create: bool,
) -> Result<Folder, Refusal> {
    let path = aiws.join(name);
    let refusal = |e: io::Error| {
        Refusal::State(match e.raw_os_error() {
            Some(libc::ENOENT) => AppError::Unavailable(missing_text(&path)),
            Some(libc::ENOTDIR) => AppError::NotADirectory(path.display().to_string()),
            _ if beneath::is_escape(&e) => AppError::Unavailable(format!(
                "the tasks folder {} leads outside its AI workspace; nothing was written",
                path.display()
            )),
            _ => AppError::io_at(&path, e),
        })
    };
    let root = beneath::open_root(aiws).map_err(refusal)?;
    let flags = libc::O_RDONLY | libc::O_DIRECTORY;
    let dir = match beneath::open_at(root.as_fd(), Path::new(name), flags, 0) {
        Err(e) if create && e.raw_os_error() == Some(libc::ENOENT) => {
            match beneath::mkdir_at(root.as_fd(), name, 0o755) {
                Ok(()) => {}
                Err(e) if e.raw_os_error() == Some(libc::EEXIST) => {}
                Err(e) => return Err(refusal(e)),
            }
            beneath::open_at(root.as_fd(), Path::new(name), flags, 0)
        }
        other => other,
    }
    .map_err(refusal)?;
    Ok(Folder { dir, path, hold })
}

/// Kodare's gate for the project `project_id` at `root` (canonical) and its AI workspace `status`, with the lock set
/// `locks`: the AI workspace's gate, then the tasks folder (made when missing and `create`).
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

/// The CLI's gate for the project `project_id` at `root` (canonical) and its AI workspace `status`
/// ([`lock::gate_external`]). Creates nothing but a missing tasks folder when `create`.
pub fn gate_external(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
    create: bool,
) -> Result<Folder, Refusal> {
    let hold = lock::gate_external(status, project_id, root)?;
    open(&status.canonical, OsStr::new(TASKS_DIR), Some(hold), create)
}

/// The CLI's gate for a tasks folder named without a project (`--dir`, `$KODARE_AIWS/tasks`): its parent is the AI
/// workspace ([`lock::gate_external_folder`]).
pub fn gate_external_folder(tasks: &Path, create: bool) -> Result<Folder, Refusal> {
    let (Some(aiws), Some(name)) = (tasks.parent(), tasks.file_name()) else {
        return Err(Refusal::State(AppError::Invalid(format!(
            "{} is not a tasks folder inside an AI workspace",
            tasks.display()
        ))));
    };
    let aiws = if aiws.as_os_str().is_empty() {
        Path::new(".")
    } else {
        aiws
    };
    let canonical = aiws.canonicalize().map_err(|e| {
        Refusal::State(AppError::Unavailable(format!(
            "the AI workspace {} cannot be used ({e})",
            aiws.display()
        )))
    })?;
    let hold = lock::gate_external_folder(&canonical)?;
    open(&canonical, name, Some(hold), create)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replace_and_create_in_a_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = tmp.path().canonicalize().unwrap();
        let err = gate_external_folder(&aiws.join("tasks"), false).unwrap_err();
        assert!(
            err.message().contains("does not exist"),
            "{}",
            err.message()
        );
        assert!(!aiws.join("tasks").exists());
        let f = gate_external_folder(&aiws.join("tasks"), true).unwrap();
        assert_eq!(f.access(), Some(ExternalAccess::NoLockFile));
        let locked = f.lock().unwrap();
        locked.create("TASK-000001.md", b"one").unwrap();
        assert!(matches!(
            locked.create("TASK-000001.md", b"two"),
            Err(CreateError::Exists(_))
        ));
        locked.replace("TASK-000001.md", b"three").unwrap();
        assert_eq!(
            std::fs::read(aiws.join("tasks/TASK-000001.md")).unwrap(),
            b"three"
        );
        // A link is replaced, its target untouched.
        std::fs::write(aiws.join("target"), b"keep").unwrap();
        std::os::unix::fs::symlink(aiws.join("target"), aiws.join("tasks/backlog.yaml")).unwrap();
        locked.replace("backlog.yaml", b"order: []\n").unwrap();
        assert_eq!(std::fs::read(aiws.join("target")).unwrap(), b"keep");
        assert!(std::fs::symlink_metadata(aiws.join("tasks/backlog.yaml"))
            .unwrap()
            .is_file());
        let names: Vec<_> = std::fs::read_dir(aiws.join("tasks"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 2, "no temporary file left: {names:?}");
    }
}
