//! The write gate of `decisions/` (T-M6-03, REQ-DEC-07, REQ-AIW-07 (H9), AC-M5-15): every file Kodare's UI or
//! `kodare-decision` creates there passes one of these gates and is then created with
//! [`super::create::create_exclusive`] on the folder descriptor the gate opened ([`Writable::create`]).
//!
//! - **Kodare** ([`gate`] / [`gate_with`]): the AI workspace's own gate ([`crate::aiws::lock::gate_with`]) as it is
//!   — state `ok`, the owner record this project's (or none, then written), its lock held by this project — and
//!   `decisions/` must exist: Kodare does not create it implicitly (Initialize structure does, with its README).
//! - **The CLI** ([`gate_external`] for a project, [`gate_external_folder`] for `--dir` / `$KODARE_AIWS`): the
//!   read-only gate of [`crate::aiws::lock::gate_external`]; it never creates `.kodare/`, the lock file or the owner
//!   record, and `decisions/` must exist too.
//!
//! The folder is opened beneath the AI workspace (`fs::beneath`): a `decisions` link is followed only while it stays
//! inside the AI workspace, and the descriptor keeps naming the folder that was checked.

use crate::platform::sys;
use crate::platform::sys::{AsFd, OwnedFd};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::create::{create_exclusive, CreateError};
use crate::aiws::lock::{self, ExternalHold, Locks, Refusal};
use crate::aiws::AiwsStatus;
use crate::error::AppError;
use crate::fs::beneath;

/// The decisions folder in an AI workspace.
pub const DECISIONS_DIR: &str = "decisions";

/// A decisions folder the gate let through: create files in it with [`Self::create`]. For the CLI it also holds the
/// AI workspace's lock (when it took it) until it is dropped.
#[derive(Debug)]
pub struct Writable {
    dir: OwnedFd,
    path: PathBuf,
    hold: Option<ExternalHold>,
}

impl Writable {
    /// The folder (absolute, through the AI workspace's canonical path), for messages.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// How the CLI's gate found the lock (None for Kodare's gate, which holds its own lock).
    pub fn access(&self) -> Option<lock::ExternalAccess> {
        self.hold.as_ref().map(|h| h.access)
    }

    /// The folder's descriptor (Kodare's archive move, [`super::archive`]).
    pub(crate) fn fd(&self) -> crate::platform::sys::BorrowedFd<'_> {
        self.dir.as_fd()
    }

    /// Creates `name` in the folder with exactly `bytes`, never replacing anything ([`create_exclusive`]).
    pub fn create(&self, name: &OsStr, bytes: &[u8]) -> Result<(), CreateError> {
        create_exclusive(self.dir.as_fd(), name, bytes)
    }
}

/// The refusal for a missing decisions folder (provisional D-173: nothing creates it on demand).
fn missing_text(path: &Path) -> String {
    format!(
        "The decisions folder {} does not exist. Run \"Initialize structure\" for the AI workspace in Kodare: it \
         creates the folder with its README (the protocol) and schemas. Nothing was written.",
        path.display()
    )
}

/// Opens `name` in the AI workspace at `aiws` (canonical) beneath it, as a folder.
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

/// Kodare's gate for the project `project_id` at `root` (canonical) and its AI workspace `status`, with the lock set
/// `locks`: the AI workspace's gate, then the decisions folder opened (it must exist).
pub fn gate_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Writable, Refusal> {
    lock::gate_with(locks, status, project_id, root)?;
    open(&status.canonical, OsStr::new(DECISIONS_DIR), None)
}

/// [`gate_with`] with this process's locks.
pub fn gate(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Writable, Refusal> {
    gate_with(Locks::global(), status, project_id, root)
}

/// The CLI's gate for the project `project_id` at `root` (canonical, its id read with `project::lookup`) and its AI
/// workspace `status` ([`lock::gate_external`]); the decisions folder must exist. Creates nothing.
pub fn gate_external(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Writable, Refusal> {
    let hold = lock::gate_external(status, project_id, root)?;
    open(&status.canonical, OsStr::new(DECISIONS_DIR), Some(hold))
}

/// The CLI's gate for a decisions folder named without a project (`--dir`, `$KODARE_AIWS/decisions`): its parent is
/// the AI workspace ([`lock::gate_external_folder`]); the folder must exist. Creates nothing.
pub fn gate_external_folder(decisions: &Path) -> Result<Writable, Refusal> {
    let (Some(aiws), Some(name)) = (decisions.parent(), decisions.file_name()) else {
        return Err(Refusal::State(AppError::Invalid(format!(
            "{} is not a decisions folder inside an AI workspace",
            decisions.display()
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
    open(&canonical, name, Some(hold))
}
