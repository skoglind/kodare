//! The write gate of an AI workspace (H9, AIWS-W, REQ-AIW-07, T-M5-06, D-136): one AI workspace serves one project.
//! Kodare writes into it (the worklog's files, Create's owner marker, Initialize structure) only when both hold:
//!
//! - **Owner**: its owner record ([`super::marker`]) names this project, or there is none yet (it is written then), or
//!   it names this project's own folder with another id (the project's `.kodare/project.json` was deleted or could
//!   not be read: one folder holds one project, so nothing is shared). Another project's record, or one that cannot
//!   be read, blocks every write until the user takes ownership.
//! - **Lock**: Kodare holds `<aiws>/.kodare/lock` with `flock(LOCK_EX | LOCK_NB)` for the project while the project is
//!   open ([`Locks`]). A second project — in this Kodare or another Kodare process — cannot take it, so two open
//!   projects never both write one AI workspace. `flock` belongs to the open file: the kernel drops it when the
//!   process ends (also on a crash), so a lock is never stale; the file stays, holding the last holder's
//!   `{ projectId, projectRoot, pid }`, which is read only to name a current holder in the notice. The file is opened
//!   close-on-exec, so Claude Code and the shells Kodare starts never inherit it.
//!
//! Claude Code writes into the worklog itself; Kodare cannot stop that, but a project that is refused gets no resume
//! line (and no save line) naming that AI workspace.
//!
//! `kodare-decision` (T-M6-03, AC-M5-15) cannot hold the lock Kodare holds for an open project, and creates nothing
//! outside `decisions/`: its gate ([`gate_external`], [`gate_external_folder`]) reads the owner record, and takes the
//! lock (shared, for one write) only where the lock file exists and is free; held by a living Kodare for this same
//! project also passes. Tauri-free: [`Locks::global`] is the process's set, tests make
//! their own (each one acts like another Kodare process).

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};

use super::marker::{self, Owner};
use super::resolve::State;
use super::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::project::registry::{prepare_records_dir, records_dir, records_rel};

/// `<aiws>/.kodare/lock`.
pub const LOCK_FILE: &str = "lock";
/// The largest holder record read.
const MAX_HOLDER_BYTES: u64 = 4096;

/// Who holds the lock (written into the lock file by its holder).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub project_id: uuid::Uuid,
    pub project_root: String,
    pub pid: u32,
}

/// Who holds an AI workspace's lock when it is not this project (`AiwsStatus.heldBy`, T-M5-08): shown so the user
/// knows which project to close. `this_project`: the same project, open in another Kodare process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBy {
    /// The holder's project root; None when its record cannot be read (an older Kodare, a failed write).
    pub project_root: Option<String>,
    /// The root's last name, for the text.
    pub name: Option<String>,
    /// The Kodare process holding it; None when unknown.
    pub pid: Option<u32>,
    pub this_project: bool,
}

fn last_name(root: &str) -> String {
    Path::new(root)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_owned())
}

/// One held lock: the AI workspace (canonical) and the open file the `flock` belongs to.
struct Held {
    aiws: PathBuf,
    file: File,
}

impl Drop for Held {
    /// Unlocks before the file closes. Closing alone frees the `flock` only when no other descriptor of the open file
    /// is left, and a child process being started by another thread (`git`, a terminal, a test's `flock(1)`) holds
    /// a copy of every descriptor between its fork and its exec (close-on-exec acts only then): the lock would stay
    /// held for that moment, and a project reopened at once would find its own AI workspace busy. `LOCK_UN` frees
    /// it for every copy at once.
    fn drop(&mut self) {
        // SAFETY: the descriptor is open and owned by `self.file` for the call.
        unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_UN) };
    }
}

/// The AI workspace locks one Kodare process holds, one per open project (by its canonical root).
#[derive(Default)]
pub struct Locks {
    held: Mutex<HashMap<PathBuf, Held>>,
}

static GLOBAL: LazyLock<Locks> = LazyLock::new(Locks::default);

/// Why Kodare does not write into an AI workspace for a project.
#[derive(Debug)]
pub enum Refusal {
    /// The folder cannot be written now (missing, unconfirmed, read-only, …): the error says why.
    State(AppError),
    /// Its owner record names another project, or cannot be read (said at project open, `aiws::on_open`).
    Owner(String),
    /// Another open project holds its lock.
    Held(String),
}

impl Refusal {
    pub fn message(&self) -> String {
        match self {
            Refusal::State(e) => e.to_string(),
            Refusal::Owner(m) | Refusal::Held(m) => m.clone(),
        }
    }

    pub fn into_error(self) -> AppError {
        match self {
            Refusal::State(e) => e,
            Refusal::Owner(m) | Refusal::Held(m) => AppError::Unavailable(m),
        }
    }
}

/// What [`Locks::acquire`] found.
enum Taken {
    Now,
    Busy(Option<Holder>),
}

fn holder_of(file: &mut File) -> Option<Holder> {
    let mut bytes = Vec::new();
    file.take(MAX_HOLDER_BYTES).read_to_end(&mut bytes).ok()?;
    let holder: Holder = serde_json::from_slice(&bytes).ok()?;
    let usable = Path::new(&holder.project_root).is_absolute()
        && holder.project_root.len() <= 4096
        && !holder.project_root.chars().any(char::is_control);
    // A record whose process is gone is left from an earlier holder: whoever holds the lock now did not write it.
    let pid = libc::pid_t::try_from(holder.pid).ok().filter(|p| *p > 0)?;
    // SAFETY: signal 0 only checks that the process exists.
    let alive = unsafe { libc::kill(pid, 0) } == 0
        || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM);
    (usable && alive).then_some(holder)
}

impl Locks {
    /// The lock set of this Kodare process.
    pub fn global() -> &'static Locks {
        &GLOBAL
    }

    /// The AI workspace (canonical) whose lock the project at `root` holds.
    pub fn held_by(&self, root: &Path) -> Option<PathBuf> {
        let held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        held.get(root).map(|h| h.aiws.clone())
    }

    /// Who holds the lock of the AI workspace at `aiws` (canonical) when the project at `root` does not: another
    /// project of this process (from the set), or one of another process (the record names a living other process
    /// and a shared `flock` probe fails). The probe runs under the set's mutex, so it never races this process's own
    /// [`Self::acquire`]; it takes no lock it keeps and creates nothing.
    pub fn holder_other(
        &self,
        root: &Path,
        project_id: &uuid::Uuid,
        aiws: &Path,
    ) -> Option<HeldBy> {
        let held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if held.get(root).is_some_and(|h| h.aiws == aiws) {
            return None;
        }
        if let Some((other, _)) = held
            .iter()
            .find(|(r, h)| r.as_path() != root && h.aiws == aiws)
        {
            let other = other.to_string_lossy().into_owned();
            return Some(HeldBy {
                name: Some(last_name(&other)),
                project_root: Some(other),
                pid: Some(std::process::id()),
                this_project: false,
            });
        }
        let path = lock_path(aiws);
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
            .ok()?;
        if !file.metadata().ok()?.is_file() {
            return None;
        }
        // Only a record naming a living process is worth the probe (a lock is held only by a living process; this
        // process's own holders were found in the set above, so the probe never races its own `acquire`).
        let holder = holder_of(&mut file)?;
        // SAFETY: the descriptor is open and owned by `file` for the call.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } == 0 {
            // SAFETY: as above; the probe's shared lock is dropped at once (closing the file would drop it too).
            unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
            return None;
        }
        if std::io::Error::last_os_error().raw_os_error() != Some(libc::EWOULDBLOCK) {
            return None;
        }
        Some(HeldBy {
            name: Some(last_name(&holder.project_root)),
            this_project: holder.project_id == *project_id,
            project_root: Some(holder.project_root),
            pid: Some(holder.pid),
        })
    }

    /// Releases the lock the project at `root` holds (project close, or its AI workspace is refused).
    pub fn release(&self, root: &Path) {
        let mut held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        held.remove(root);
    }

    /// Releases the lock the project at `root` holds on an AI workspace other than `aiws` (canonical): its AI
    /// workspace changed (a setting, a revoked trust), so the folder it used before is free for another project at
    /// once, also when the new one cannot be written (F-M5-02).
    pub fn release_other(&self, root: &Path, aiws: &Path) {
        let mut held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if held.get(root).is_some_and(|h| h.aiws != aiws) {
            held.remove(root);
        }
    }

    /// Takes the lock of the AI workspace at `aiws` (canonical, an existing, writable folder) for the project at
    /// `root`; a lock it held on another AI workspace is released. Already held by this project: nothing changes.
    fn acquire(&self, root: &Path, project_id: &uuid::Uuid, aiws: &Path) -> AppResult<Taken> {
        let mut held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if held.get(root).is_some_and(|h| h.aiws == aiws) {
            return Ok(Taken::Now);
        }
        held.remove(root);
        prepare_records_dir(aiws)?;
        let path = records_dir(aiws).join(LOCK_FILE);
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o644)
            // A link in its place is refused; std opens close-on-exec.
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
            .map_err(|e| AppError::io_at(&path, e))?;
        let meta = file.metadata().map_err(|e| AppError::io_at(&path, e))?;
        if !meta.is_file() {
            return Err(AppError::NotWritable(format!(
                "{} is not a regular file",
                path.display()
            )));
        }
        // The holder record truncates the file: a hard link there would truncate another file too (F-M5-03).
        if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
            return Err(AppError::NotWritable(format!(
                "{} has other hard links; it is not used as the lock",
                path.display()
            )));
        }
        // SAFETY: the descriptor is open and owned by `file` for the call.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() == Some(libc::EWOULDBLOCK) {
                return Ok(Taken::Busy(holder_of(&mut file)));
            }
            return Err(AppError::io_at(&path, e));
        }
        let me = Holder {
            project_id: *project_id,
            project_root: root.to_string_lossy().into_owned(),
            pid: std::process::id(),
        };
        let json = serde_json::to_vec(&me).map_err(|e| AppError::Io(e.to_string()))?;
        // The record only names the holder; a failure to write it leaves the lock held.
        let _ = file.set_len(0).and_then(|()| file.write_all(&json));
        held.insert(
            root.to_owned(),
            Held {
                aiws: aiws.to_owned(),
                file,
            },
        );
        Ok(Taken::Now)
    }
}

/// The notice for an AI workspace another project's record names (AC-M5-06, H9).
pub fn owner_text(status: &AiwsStatus, name: &str, project_root: &str) -> String {
    format!(
        "The AI workspace {} is already used by the project {name} ({project_root}), which its owner record ({}) \
         names. One AI workspace serves one project (their worklog, decisions and resumption would collide): Kodare \
         writes nothing there for this project and starts Claude Code without the resume line. Give this project \
         its own AI workspace, or take ownership if {name} no longer uses it.",
        status.path,
        marker::owner_path(Path::new(&status.path)).display()
    )
}

/// Who holds the lock, for a notice: this project (in another Kodare), another project, or unknown.
fn holder_who(holder: Option<&Holder>, project_id: Option<&uuid::Uuid>) -> String {
    match holder {
        Some(h) if Some(&h.project_id) == project_id => {
            format!("this project, open in another Kodare (process {})", h.pid)
        }
        Some(h) => {
            let name = last_name(&h.project_root);
            format!(
                "the project {name} ({}), open in Kodare (process {})",
                h.project_root, h.pid
            )
        }
        None => "another project open in Kodare".into(),
    }
}

fn held_text(status: &AiwsStatus, holder: Option<&Holder>, project_id: &uuid::Uuid) -> String {
    format!(
        "The AI workspace {} is in use by {}. One AI workspace serves one open project: Kodare writes nothing \
         there for this project and starts Claude Code without the resume line until that project is closed.",
        status.path,
        holder_who(holder, Some(project_id))
    )
}

/// Whether the owner record lets this project write (see the module documentation); the refusal otherwise.
fn owner_allows(owner: Option<&Owner>, status: &AiwsStatus, root: &Path) -> Result<(), Refusal> {
    match owner {
        None => Err(Refusal::State(AppError::Invalid(format!(
            "the AI workspace {} is or contains the project folder; Kodare writes nothing there",
            status.path
        )))),
        Some(Owner::Unowned | Owner::Own | Owner::Moved { .. }) => Ok(()),
        Some(Owner::Other { project_root, .. }) if Path::new(project_root) == root => Ok(()),
        Some(Owner::Other {
            project_root, name, ..
        }) => Err(Refusal::Owner(owner_text(status, name, project_root))),
        Some(Owner::Unreadable { reason }) => Err(Refusal::Owner(format!(
            "The owner record of the AI workspace {} cannot be used ({reason}): Kodare writes nothing there and starts \
             Claude Code without the resume line until you take ownership of it.",
            status.path
        ))),
    }
}

/// Only an AI workspace in state `ok` is written: the refusal for any other state.
fn state_allows(status: &AiwsStatus) -> Result<(), Refusal> {
    match status.state {
        State::Ok => Ok(()),
        State::NotWritable => Err(Refusal::State(AppError::NotWritable(format!(
            "the AI workspace {} is read-only",
            status.path
        )))),
        state => Err(Refusal::State(AppError::Unavailable(format!(
            "the AI workspace {} cannot be used ({})",
            status.path,
            match (state, status.caution.as_deref()) {
                (State::Refused, Some(why)) => why,
                _ => marker::state_text(state),
            }
        )))),
    }
}

/// The AI workspace's path must still lead where it was resolved (and confirmed, D-112) before anything is written.
fn unchanged(status: &AiwsStatus) -> Result<(), Refusal> {
    match status.abs.canonicalize() {
        Ok(c) if c == status.canonical => Ok(()),
        _ => Err(Refusal::State(AppError::Unavailable(format!(
            "the AI workspace {} changed while it was opened; try again",
            status.path
        )))),
    }
}

/// The gate (see the module documentation) for the project `project_id` at `root` (canonical) and its AI workspace
/// `status`, with the lock set `locks`: Ok when Kodare may write there now — the lock is then held and the owner
/// record written where D-117 says so. A refused project holds no lock on it.
pub fn gate_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<(), Refusal> {
    // A lock still held on the AI workspace used before is given up first, whatever this one's answer (F-M5-02).
    locks.release_other(root, &status.canonical);
    state_allows(status)?;
    let refuse = |r: Refusal| {
        if locks.held_by(root).as_deref() == Some(status.canonical.as_path()) {
            locks.release(root);
        }
        Err(r)
    };
    if let Err(r) = owner_allows(
        marker::inspect(status, project_id, root).as_ref(),
        status,
        root,
    ) {
        return refuse(r);
    }
    // The path must still lead where it was resolved (and confirmed, D-112) before anything is written there.
    if let Err(r) = unchanged(status) {
        return refuse(r);
    }
    match locks.acquire(root, project_id, &status.canonical) {
        Ok(Taken::Now) => {}
        Ok(Taken::Busy(holder)) => {
            return refuse(Refusal::Held(held_text(
                status,
                holder.as_ref(),
                project_id,
            )))
        }
        Err(e) => return refuse(Refusal::State(e)),
    }
    // Under the lock: the record is written when there is none (D-117), and read once more — a project that wrote
    // its record before this one took the lock wins.
    match marker::ensure(status, project_id, root) {
        Ok(outcome) => match owner_allows(outcome.owner.as_ref(), status, root) {
            Ok(()) => Ok(()),
            Err(r) => refuse(r),
        },
        Err(e) => refuse(Refusal::State(e)),
    }
}

/// Takes the AI workspace's lock for the project before "Take ownership" rewrites its owner record (T-M5-08): the
/// record is never changed under another open project that holds the lock — the user closes that project first.
/// Only the lock: the owner record is what is about to be replaced. `status` must be `ok`.
pub fn claim_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<(), Refusal> {
    unchanged(status)?;
    match locks.acquire(root, project_id, &status.canonical) {
        Ok(Taken::Now) => Ok(()),
        Ok(Taken::Busy(holder)) => Err(Refusal::Held(held_text(
            status,
            holder.as_ref(),
            project_id,
        ))),
        Err(e) => Err(Refusal::State(e)),
    }
}

/// Who else holds the lock of the AI workspace `status` (looked at only where its owner is, `ok` and `notWritable`
/// outside the project folder), with this process's locks (`aiws_status`, T-M5-08).
pub fn held_elsewhere(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> Option<HeldBy> {
    held_elsewhere_with(Locks::global(), status, project_id, root)
}

/// [`held_elsewhere`] with the lock set `locks`.
pub fn held_elsewhere_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Option<HeldBy> {
    status.owner.as_ref()?;
    locks.holder_other(root, project_id, &status.canonical)
}

/// [`gate_with`] with this process's locks.
pub fn gate(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> Result<(), Refusal> {
    gate_with(Locks::global(), status, project_id, root)
}

/// The lock file of the AI workspace at `dir` (in `dir` itself for the Kodare layout's `.kodare/`, TASK-000078).
pub fn lock_path(dir: &Path) -> PathBuf {
    records_dir(dir).join(LOCK_FILE)
}

// The gate of a writer that is not Kodare (T-M6-03, AC-M5-15): `kodare-decision`. It cannot hold the `flock` Kodare
// holds for an open project and must create nothing outside `decisions/` (not `.kodare/`, not the lock file, not the
// owner record: J7), so it reads the owner record and the lock and takes the lock only where it already exists.

/// How the CLI's gate ([`gate_external`], [`gate_external_folder`]) found the lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalAccess {
    /// The lock was free: the CLI holds it, shared, until the [`ExternalHold`] is dropped. Shared, so two CLI runs
    /// for the same project do not refuse each other, while Kodare's exclusive lock (any project) cannot be taken
    /// meanwhile.
    Taken,
    /// A living Kodare process holds it for this project (its holder record names it): the project is open there,
    /// and that Kodare's gate covers the AI workspace.
    HeldByThisProject { pid: u32 },
    /// There is no lock file (no Kodare has written into this AI workspace yet): there is nothing to take, and the
    /// CLI creates none.
    NoLockFile,
}

/// What the CLI's gate holds for one write; the lock (when taken) is released when it is dropped.
#[derive(Debug)]
pub struct ExternalHold {
    file: Option<File>,
    pub access: ExternalAccess,
}

impl Drop for ExternalHold {
    fn drop(&mut self) {
        if let Some(file) = &self.file {
            // SAFETY: the descriptor is open and owned by `file` for the call.
            unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
        }
    }
}

/// How often a lock held without a readable holder record is looked at again: its holder may have taken it a moment
/// ago and not written its record yet (Kodare truncates the file, then writes).
const HOLDER_TRIES: u32 = 5;
const HOLDER_WAIT: std::time::Duration = std::time::Duration::from_millis(20);

fn external_held_text(
    path: &str,
    holder: Option<&Holder>,
    project_id: Option<&uuid::Uuid>,
) -> String {
    format!(
        "The AI workspace {path} is in use by {}. One AI workspace serves one open project: kodare-decision writes \
         nothing there until that project is closed.",
        holder_who(holder, project_id)
    )
}

fn external_owner_text(path: &str, name: &str, project_root: &str) -> String {
    format!(
        "The AI workspace {path} is used by the project {name} ({project_root}), which its owner record ({}) names. \
         One AI workspace serves one project: kodare-decision writes nothing there for this project. Give this project \
         its own AI workspace, or take ownership in Kodare if {name} no longer uses it.",
        marker::owner_path(Path::new(path)).display()
    )
}

fn external_unreadable_text(path: &str, reason: &str) -> String {
    format!(
        "The owner record of the AI workspace {path} cannot be used ({reason}): kodare-decision writes nothing there \
         until you take ownership of it in Kodare."
    )
}

/// Takes the lock of the AI workspace at `aiws` (canonical; `shown` names it) for the CLI, read-only: the lock file
/// is opened beneath the folder without being created or followed, and locked shared. `project`: the project the
/// writer acts for (None: nobody is known, so only a free lock passes).
fn take_external(
    aiws: &Path,
    shown: &str,
    project: Option<&uuid::Uuid>,
) -> Result<ExternalHold, Refusal> {
    let rel = records_rel(aiws).join(LOCK_FILE);
    let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK;
    let mut file = match crate::fs::beneath::open(aiws, &rel, flags, 0) {
        Ok(fd) => File::from(fd),
        Err(e) if e.raw_os_error() == Some(libc::ENOENT) => {
            return Ok(ExternalHold {
                file: None,
                access: ExternalAccess::NoLockFile,
            })
        }
        Err(e) => return Err(Refusal::State(AppError::io_at(&aiws.join(&rel), e))),
    };
    match file.metadata() {
        Ok(m) if m.is_file() => {}
        Ok(_) => {
            return Err(Refusal::State(AppError::NotWritable(format!(
                "{} is not a regular file",
                aiws.join(&rel).display()
            ))))
        }
        Err(e) => return Err(Refusal::State(AppError::io_at(&aiws.join(&rel), e))),
    }
    let mut tries = 0;
    loop {
        // SAFETY: the descriptor is open and owned by `file` for the call.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } == 0 {
            return Ok(ExternalHold {
                file: Some(file),
                access: ExternalAccess::Taken,
            });
        }
        let e = std::io::Error::last_os_error();
        if e.raw_os_error() != Some(libc::EWOULDBLOCK) {
            return Err(Refusal::State(AppError::io_at(&aiws.join(&rel), e)));
        }
        let holder = std::io::Seek::rewind(&mut file)
            .ok()
            .and_then(|()| holder_of(&mut file));
        match holder {
            Some(h) if Some(&h.project_id) == project => {
                return Ok(ExternalHold {
                    file: None,
                    access: ExternalAccess::HeldByThisProject { pid: h.pid },
                })
            }
            Some(h) => return Err(Refusal::Held(external_held_text(shown, Some(&h), project))),
            None if tries + 1 < HOLDER_TRIES => {
                tries += 1;
                std::thread::sleep(HOLDER_WAIT);
            }
            None => return Err(Refusal::Held(external_held_text(shown, None, project))),
        }
    }
}

/// Whether the owner record lets the CLI write for this project (as [`owner_allows`], with the CLI's texts).
fn owner_allows_external(
    owner: Option<&Owner>,
    status: &AiwsStatus,
    root: &Path,
) -> Result<(), Refusal> {
    match owner {
        Some(Owner::Other {
            project_root, name, ..
        }) if Path::new(project_root) != root => Err(Refusal::Owner(external_owner_text(
            &status.path,
            name,
            project_root,
        ))),
        Some(Owner::Unreadable { reason }) => Err(Refusal::Owner(external_unreadable_text(
            &status.path,
            reason,
        ))),
        other => owner_allows(other, status, root),
    }
}

/// The CLI's gate for the project `project_id` at `root` (canonical) — its id read without creating anything
/// (`project::lookup`) — and its AI workspace `status` (T-M6-03, AC-M5-15): Ok when `kodare-decision` may write there
/// now. The folder must be in state `ok`; its owner record must name this project (or this project's folder) or be
/// absent; and its lock must be free — then the CLI holds it, shared, for as long as the returned hold lives — or held
/// by a living Kodare process whose holder record names this project (Kodare has the project open). Another project's
/// record or holder refuses. Creates and writes nothing (the owner record is not written: that is Kodare's, D-117).
pub fn gate_external(
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<ExternalHold, Refusal> {
    state_allows(status)?;
    owner_allows_external(
        marker::inspect(status, project_id, root).as_ref(),
        status,
        root,
    )?;
    unchanged(status)?;
    let hold = take_external(&status.canonical, &status.path, Some(project_id))?;
    // Under the lock: a project that wrote its record before the lock was taken wins.
    owner_allows_external(
        marker::inspect(status, project_id, root).as_ref(),
        status,
        root,
    )?;
    Ok(hold)
}

/// The CLI's gate for an AI workspace named without a project (`kodare-decision --dir <folder>/decisions`, or
/// `$KODARE_AIWS` from a Kodare terminal): `aiws` is the folder holding `decisions/`. The project it acts for is the
/// one its owner record names: an unusable record refuses; the lock must be free (then taken, shared, as in
/// [`gate_external`]) or held by a living Kodare process for the record's project. Without a record only a free lock
/// passes. Creates and writes nothing.
pub fn gate_external_folder(aiws: &Path) -> Result<ExternalHold, Refusal> {
    let shown = aiws.display().to_string();
    let canonical = match aiws.canonicalize() {
        Ok(c) if c.is_dir() => c,
        Ok(_) => {
            return Err(Refusal::State(AppError::Unavailable(format!(
                "the AI workspace {shown} is not a folder"
            ))))
        }
        Err(e) => {
            return Err(Refusal::State(AppError::Unavailable(format!(
                "the AI workspace {shown} cannot be used ({e})"
            ))))
        }
    };
    let owner = |dir: &Path| match marker::read_record(dir) {
        Ok(record) => Ok(record.map(|r| r.project_id)),
        Err(reason) => Err(Refusal::Owner(external_unreadable_text(&shown, &reason))),
    };
    let project = owner(&canonical)?;
    let hold = take_external(&canonical, &shown, project.as_ref())?;
    // Under the lock: the record must still name the project the lock was judged for.
    if owner(&canonical)? != project {
        return Err(Refusal::State(AppError::Unavailable(format!(
            "the owner record of the AI workspace {shown} changed while it was read; try again"
        ))));
    }
    Ok(hold)
}

#[cfg(test)]
mod tests {
    use super::*;

    // T-P10-07 (a flaky `a_project_with_a_new_id_at_the_same_root_keeps_writing`): a copy of the lock's descriptor
    // (a child process between fork and exec holds one) must not keep the lock after the project released it.
    #[test]
    fn a_released_lock_is_free_although_a_copy_of_its_descriptor_lives() {
        let t = tempfile::tempdir().unwrap();
        let base = t.path().canonicalize().unwrap();
        let (root, aiws) = (base.join("proj"), base.join("ai"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&aiws).unwrap();
        let id = uuid::Uuid::new_v4();
        let locks = Locks::default();
        assert!(matches!(locks.acquire(&root, &id, &aiws), Ok(Taken::Now)));
        let copy = {
            let held = locks.held.lock().unwrap();
            // SAFETY: duplicates an open descriptor; the copy is closed below.
            unsafe { libc::dup(held[&root].file.as_raw_fd()) }
        };
        assert!(copy >= 0);
        locks.release(&root);
        let again = Locks::default();
        let taken = again.acquire(&root, &uuid::Uuid::new_v4(), &aiws);
        // SAFETY: the copy made above, closed once.
        unsafe { libc::close(copy) };
        assert!(matches!(taken, Ok(Taken::Now)), "the copy kept the lock");
    }
}
