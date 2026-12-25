//! The write gate of `decisions/`: every file created there passes the AI workspace's own gate
//! ([`crate::aiws::lock`]), Kodare's or the CLI's read-only one. The folder must exist: neither
//! creates it. It is opened beneath the AI workspace, and the descriptor keeps naming the folder
//! that was checked.

use crate::platform::sys;
use crate::platform::sys::{AsFd, OwnedFd};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use crate::aiws::lock::{self, ExternalHold, Locks, Refusal};
use crate::aiws::AiwsStatus;
use crate::error::AppError;
use crate::fs::beneath;
use crate::records::create::{create_exclusive, CreateError};
use crate::records::folder;

/// In an AI workspace.
pub const DECISIONS_DIR: &str = "decisions";

/// For the CLI it also holds the AI workspace's lock, when it took it, until it is dropped.
#[derive(Debug)]
pub struct Writable {
    dir: OwnedFd,
    path: PathBuf,
    hold: Option<ExternalHold>,
}

impl Writable {
    /// For messages: absolute, through the AI workspace's canonical path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// None for Kodare's gate, which holds its own lock.
    pub fn access(&self) -> Option<lock::ExternalAccess> {
        self.hold.as_ref().map(|h| h.access)
    }

    pub(crate) fn fd(&self) -> crate::platform::sys::BorrowedFd<'_> {
        self.dir.as_fd()
    }

    /// Never replaces anything ([`create_exclusive`]).
    pub fn create(&self, name: &OsStr, bytes: &[u8]) -> Result<(), CreateError> {
        create_exclusive(self.dir.as_fd(), name, bytes)
    }
}

fn missing_text(path: &Path) -> String {
    format!(
        "The decisions folder {} does not exist. Choose \"Create folders\" in Kodare (Settings › Project): it \
         creates the folder with its README (the protocol) and schemas. Nothing was written.",
        path.display()
    )
}

/// Beneath the AI workspace at `aiws` (canonical).
fn open(aiws: &Path, name: &OsStr, hold: Option<ExternalHold>) -> Result<Writable, Refusal> {
    let path = aiws.join(name);
    let flags = beneath::O_PATH | sys::O_DIRECTORY;
    let opened = beneath::open_root(aiws)
        .and_then(|root| beneath::open_at(root.as_fd(), Path::new(name), flags, 0));
    match opened {
        Ok(dir) => Ok(Writable { dir, path, hold }),
        Err(e) => Err(Refusal::State(match e.raw_os_error() {
            Some(sys::ENOENT) => AppError::Unavailable(missing_text(&path)),
            Some(sys::ENOTDIR) => AppError::NotADirectory(path.display().to_string()),
            _ if beneath::is_escape(&e) => AppError::Unavailable(format!(
                "the decisions folder {} leads outside its AI workspace; nothing was written",
                path.display()
            )),
            _ => AppError::io_at(&path, e),
        })),
    }
}

/// Kodare's gate; `root` is canonical. The folder must exist.
pub fn gate_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Writable, Refusal> {
    lock::gate_with(locks, status, project_id, root)?;
    open(&status.canonical, OsStr::new(DECISIONS_DIR), None)
}

pub fn gate(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Writable, Refusal> {
    gate_with(Locks::global(), status, project_id, root)
}

/// The CLI's gate, with the id read by `project::lookup`. The folder must exist; creates nothing.
pub fn gate_external(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Writable, Refusal> {
    let hold = lock::gate_external(status, project_id, root)?;
    open(&status.canonical, OsStr::new(DECISIONS_DIR), Some(hold))
}

/// The CLI's gate for a folder named without a project: its parent is the AI workspace. The folder
/// must exist; creates nothing.
pub fn gate_external_folder(decisions: &Path) -> Result<Writable, Refusal> {
    folder::gate_external_folder(decisions, "decisions", |aiws, name, hold| {
        open(aiws, name, Some(hold))
    })
}
