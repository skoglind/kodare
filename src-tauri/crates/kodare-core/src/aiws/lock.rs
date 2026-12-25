//! The write gate of an AI workspace: one AI workspace serves one project. Kodare writes there only
//! when the owner record ([`super::marker`]) allows it and Kodare holds the lock, a `flock` on
//! `<aiws>/.kodare/lock` that the kernel drops when the process ends, so it is never stale. The
//! CLIs create nothing outside their folder and use [`gate_external`] and [`gate_external_folder`].
//! A test's own [`Locks`] acts like another Kodare process.

use crate::platform::os;
use crate::platform::sys::{self, AsFd};
use crate::sync::lock;
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};

use super::marker::{self, Owner};
use super::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::fs::guard::Access;
use crate::project::registry::{prepare_records_dir, records_dir, records_rel};

/// In the AI workspace's records folder.
pub const LOCK_FILE: &str = "lock";
const MAX_HOLDER_BYTES: u64 = 4096;

/// Written into the lock file by its holder, only to name it in a notice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub project_id: uuid::Uuid,
    pub project_root: String,
    pub pid: u32,
}

/// The holder when it is not this project, so the user knows which project to close.
/// `this_project`: the same project, open in another Kodare process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBy {
    /// None when its record cannot be read (an older Kodare, a failed write).
    pub project_root: Option<String>,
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

struct Held {
    aiws: PathBuf,
    file: File,
}

impl Drop for Held {
    /// Closing alone frees the `flock` only when no other copy of the descriptor is left, and a
    /// child process being started by another thread holds one between its fork and its exec
    /// (close-on-exec acts only then). `LOCK_UN` frees it for every copy at once.
    fn drop(&mut self) {
        os::unlock(&self.file);
    }
}

/// One per open project, by its canonical root.
#[derive(Default)]
pub struct Locks {
    held: Mutex<HashMap<PathBuf, Held>>,
}

static GLOBAL: LazyLock<Locks> = LazyLock::new(Locks::default);

#[derive(Debug)]
pub enum Refusal {
    /// The folder cannot be written now: the error says why.
    State(AppError),
    /// Its owner record names another project, or cannot be read.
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
    // A record whose process is gone is from an earlier holder: whoever holds the lock now did not
    // write it.
    let alive = os::process_alive(holder.pid);
    (usable && alive).then_some(holder)
}

impl Locks {
    pub fn global() -> &'static Locks {
        &GLOBAL
    }

    pub fn held_by(&self, root: &Path) -> Option<PathBuf> {
        let held = lock(&self.held);
        held.get(root).map(|h| h.aiws.clone())
    }

    /// Another project of this process, or of another process: its record names a living one and a
    /// shared `flock` probe fails. The probe runs under the set's mutex, so it never races this
    /// process's own [`Self::acquire`]; it keeps no lock and creates nothing.
    pub fn holder_other(
        &self,
        root: &Path,
        project_id: &uuid::Uuid,
        aiws: &Path,
    ) -> Option<HeldBy> {
        let held = lock(&self.held);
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
        let mut file = os::nofollow(OpenOptions::new().read(true), 0o644)
            .open(&path)
            .ok()?;
        if !file.metadata().ok()?.is_file() {
            return None;
        }
        // Only a record naming a living process is worth the probe: a lock is held only by one.
        let holder = holder_of(&mut file)?;
        match os::try_lock(&file, false) {
            // Free: the probe's shared lock is dropped at once.
            Ok(true) => {
                os::unlock(&file);
                return None;
            }
            Ok(false) => {}
            Err(_) => return None,
        }
        Some(HeldBy {
            name: Some(last_name(&holder.project_root)),
            this_project: holder.project_id == *project_id,
            project_root: Some(holder.project_root),
            pid: Some(holder.pid),
        })
    }

    pub fn release(&self, root: &Path) {
        let mut held = lock(&self.held);
        held.remove(root);
    }

    /// Its AI workspace changed (a setting, a revoked trust), so the folder it used before is free
    /// for another project at once, also when the new one cannot be written.
    pub fn release_other(&self, root: &Path, aiws: &Path) {
        let mut held = lock(&self.held);
        if held.get(root).is_some_and(|h| h.aiws != aiws) {
            held.remove(root);
        }
    }

    /// `aiws`: canonical, existing and writable. A lock the project held on another AI workspace is
    /// released.
    fn acquire(&self, root: &Path, project_id: &uuid::Uuid, aiws: &Path) -> AppResult<Taken> {
        let mut held = lock(&self.held);
        if held.get(root).is_some_and(|h| h.aiws == aiws) {
            return Ok(Taken::Now);
        }
        held.remove(root);
        prepare_records_dir(aiws)?;
        let path = records_dir(aiws).join(LOCK_FILE);
        // A link in its place is refused.
        let mut file = os::nofollow(
            OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false),
            0o644,
        )
        .open(&path)
        .map_err(|e| AppError::io_at(&path, e))?;
        let meta = file.metadata().map_err(|e| AppError::io_at(&path, e))?;
        if !meta.is_file() {
            return Err(AppError::NotWritable(format!(
                "{} is not a regular file",
                path.display()
            )));
        }
        // The holder record truncates the file: a hard link there would truncate another file too.
        let links = crate::fs::beneath::fstat(file.as_fd())
            .map_err(|e| AppError::io_at(&path, e))?
            .st_nlink;
        if links != 1 {
            return Err(AppError::NotWritable(format!(
                "{} has other hard links; it is not used as the lock",
                path.display()
            )));
        }
        if !os::try_lock(&file, true).map_err(|e| AppError::io_at(&path, e))? {
            return Ok(Taken::Busy(holder_of(&mut file)));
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

/// For an AI workspace another project's record names.
pub fn owner_text(status: &AiwsStatus, name: &str, project_root: &str) -> String {
    format!(
        "The AI workspace {} belongs to the project {name} ({project_root}). Kodare writes nothing there for this \
         project. Give this project its own folder, or take ownership if {name} no longer uses it.",
        status.path
    )
}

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
        "The AI workspace {} is in use by {}. Kodare writes nothing there for this project until that one is \
         closed.",
        status.path,
        holder_who(holder, Some(project_id))
    )
}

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
            "Kodare writes nothing in the AI workspace {}: it cannot read which project the folder belongs to \
             ({reason}). Take ownership if it is this project's.",
            status.path
        ))),
    }
}

fn state_allows(status: &AiwsStatus) -> Result<(), Refusal> {
    status.usable(Access::Write).map_err(Refusal::State)
}

/// The path must still lead where it was resolved and confirmed before anything is written.
fn unchanged(status: &AiwsStatus) -> Result<(), Refusal> {
    status.still_there().map_err(Refusal::State)
}

/// Ok when Kodare may write there now: the lock is then held and the owner record written. A
/// refused project holds no lock on it.
pub fn gate_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<(), Refusal> {
    // Given up first, whatever this one's answer.
    locks.release_other(root, &status.canonical);
    crate::project::held::check(root).map_err(Refusal::State)?;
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
    // Checked before the lock file is made there.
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
    // Read again under the lock: a project that wrote its record before this one took the lock
    // wins.
    match marker::ensure(status, project_id, root) {
        Ok(outcome) => match owner_allows(outcome.owner.as_ref(), status, root) {
            Ok(()) => Ok(()),
            Err(r) => refuse(r),
        },
        Err(e) => refuse(Refusal::State(e)),
    }
}

/// Only the lock, before "Take ownership" replaces the owner record: a record is never changed
/// under another open project that holds the lock. `status` must be `ok`.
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

/// Looked at only where its owner is: `ok` and `notWritable`, outside the project folder.
pub fn held_elsewhere_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Option<HeldBy> {
    status.owner.as_ref()?;
    locks.holder_other(root, project_id, &status.canonical)
}

pub fn gate(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> Result<(), Refusal> {
    gate_with(Locks::global(), status, project_id, root)
}

/// In `dir` itself for the Kodare layout's `.kodare/`.
pub fn lock_path(dir: &Path) -> PathBuf {
    records_dir(dir).join(LOCK_FILE)
}

/// How the CLI's gate found the lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalAccess {
    /// Held by the CLI, shared, until the [`ExternalHold`] is dropped: two CLI runs do not refuse
    /// each other, and Kodare's exclusive lock cannot be taken meanwhile.
    Taken,
    /// The project is open in a living Kodare, whose gate covers the AI workspace.
    HeldByThisProject { pid: u32 },
    /// No Kodare has written here yet. The CLI creates no lock file.
    NoLockFile,
}

#[derive(Debug)]
pub struct ExternalHold {
    file: Option<File>,
    pub access: ExternalAccess,
}

impl Drop for ExternalHold {
    fn drop(&mut self) {
        if let Some(file) = &self.file {
            os::unlock(file);
        }
    }
}

/// How often a lock without a readable holder record is looked at again: its holder may have taken
/// it a moment ago and not written its record yet.
const HOLDER_TRIES: u32 = 5;
const HOLDER_WAIT: std::time::Duration = std::time::Duration::from_millis(20);

fn external_held_text(
    path: &str,
    holder: Option<&Holder>,
    project_id: Option<&uuid::Uuid>,
) -> String {
    format!(
        "The AI workspace {path} is in use by {}. Nothing is written there until that project is \
         closed.",
        holder_who(holder, project_id)
    )
}

fn external_owner_text(path: &str, name: &str, project_root: &str) -> String {
    format!(
        "The AI workspace {path} belongs to the project {name} ({project_root}). Nothing is written there \
         for this project. Give this project its own folder, or take ownership in Kodare if {name} no longer uses it."
    )
}

fn external_unreadable_text(path: &str, reason: &str) -> String {
    format!(
        "Nothing is written in the AI workspace {path}: it cannot be read which project the folder belongs to \
         ({reason}). Take ownership in Kodare if it is this project's."
    )
}

/// Takes the lock shared, without creating the file or following a link. `aiws`: canonical; `shown`
/// names it. `project`: the one the writer acts for; None: only a free lock passes.
fn take_external(
    aiws: &Path,
    shown: &str,
    project: Option<&uuid::Uuid>,
) -> Result<ExternalHold, Refusal> {
    let rel = records_rel(aiws).join(LOCK_FILE);
    let flags = sys::O_RDONLY | sys::O_NOFOLLOW | sys::O_NONBLOCK;
    let mut file = match crate::fs::beneath::open(aiws, &rel, flags, 0) {
        Ok(fd) => File::from(fd),
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => {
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
        match os::try_lock(&file, false) {
            Ok(true) => {
                return Ok(ExternalHold {
                    file: Some(file),
                    access: ExternalAccess::Taken,
                })
            }
            Ok(false) => {}
            Err(e) => return Err(Refusal::State(AppError::io_at(&aiws.join(&rel), e))),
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

/// The CLI's gate: the folder must be `ok`, its owner record must name this project or be absent,
/// and its lock must be free or held by a living Kodare for this project. Creates and writes
/// nothing, not even the owner record.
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

/// The CLI's gate for an AI workspace named without a project: it acts for the one the owner record
/// names. Without a record only a free lock passes. Creates and writes nothing.
pub fn gate_external_folder(aiws: &Path) -> Result<ExternalHold, Refusal> {
    let shown = aiws.display().to_string();
    let canonical = match crate::platform::os::canonicalize(aiws) {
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

    // A child process between fork and exec holds such a copy.
    #[test]
    fn a_released_lock_is_free_although_a_copy_of_its_descriptor_lives() {
        let t = tempfile::tempdir().unwrap();
        let base = crate::platform::os::canonicalize(t.path()).unwrap();
        let (root, aiws) = (base.join("proj"), base.join("ai"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&aiws).unwrap();
        let id = uuid::Uuid::new_v4();
        let locks = Locks::default();
        assert!(matches!(locks.acquire(&root, &id, &aiws), Ok(Taken::Now)));
        let copy = {
            let held = locks.held.lock().unwrap();
            held[&root].file.try_clone().unwrap()
        };
        locks.release(&root);
        let again = Locks::default();
        let taken = again.acquire(&root, &uuid::Uuid::new_v4(), &aiws);
        drop(copy);
        assert!(matches!(taken, Ok(Taken::Now)), "the copy kept the lock");
    }
}
