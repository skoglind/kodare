//! The archive of settled decisions (decision protocol §6a, DEC-000014 `archive`, T-INV-50, WB-20): Kodare moves a
//! decision that is done with out of the folder that every change re-reads, into
//! `decisions/archive/<year>/DEC-NNNNNN/`, every file under its own name with its bytes unchanged.
//!
//! - **When** ([`candidates`]): a decision that is answered, withdrawn or superseded (never `pending` or `invalid`,
//!   never with a file being written) once Claude has marked it used (`kodare-decision used`, a current
//!   `DEC-NNNNNN.used.yaml`), and otherwise once its newest event is `after_days` days old (Settings, `0` = never).
//!   A decision superseded through another decision's `supersedes` goes with (and before) it, so no decision left in
//!   the folder changes its status because its superseder moved.
//! - **Who**: Kodare only ([`archive`]), under its write gate and one answer write at a time
//!   ([`super::submit::WRITES`]), so an answer or correction and a move never interleave. `kodare-decision` never
//!   moves or deletes a file; it reads the archive (`show`, `list --archived`) and counts its IDs (`new`).
//! - **Atomic, nothing lost**: each file is hard-linked (`linkat`, never a copy) into a hidden staging folder
//!   `archive/<year>/.DEC-NNNNNN.tmp-<random>` and its bytes checked against the hash the derivation saw; the staging
//!   folder is then renamed to `DEC-NNNNNN` (`RENAME_NOREPLACE`, one atomic step: the commit point), and only then
//!   is each name in the folder removed — and only while it is still the same file (inode) as the archived one. A
//!   crash before the rename leaves a staging folder of second names, which the next pass removes where the folder
//!   still holds the file; a crash after it leaves second names in the folder, which every reader already treats as
//!   archived (`invalid`, `archived`) and the next pass removes ([`ArchiveReport::finished`]).
//! - **IDs**: the archived IDs are counted for the next free ID, and known as references (no `unknown_supersedes`
//!   warning). An ID is archived at most once: a decision whose ID is already in the archive is not moved.
//! - **History** ([`derive_all`]): the folder and the archive derived together, so an archived decision keeps its
//!   status, versions, closure and references; [`DecisionState::archived`] marks it (read-only: no correction).
//!   Provenance records (D-159) are keyed by the answer file's hash, which a move does not change.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{OsStr, OsString};
use std::io::{self, Read};
use std::os::fd::{AsFd, BorrowedFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use super::gate::Writable;
use super::model::{is_decision_id, FileName};
use super::seen::SeenCache;
use super::status::{
    self, instant, DecisionState, FileStatus, Inbox, RawEntry, Status, MAX_FOLDER_BYTES,
};
use super::validate::sha256_hex;
use super::yaml;
use crate::fs::beneath;

/// The archive folder in `decisions/`.
pub const ARCHIVE_DIR: &str = "archive";
/// Mode of the folders the archive creates.
const DIR_MODE: libc::mode_t = 0o755;
/// The marker between `.DEC-NNNNNN` and the random part of a staging folder's name.
const STAGING_MARK: &str = ".tmp-";
const DAY_NANOS: i128 = 86_400 * 1_000_000_000;

/// One archived decision: `archive/<year>/<id>/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Archived {
    pub id: String,
    pub year: String,
}

/// What `archive/` holds, by name only (no file is read).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArchiveIndex {
    /// Every archived decision folder, by year then ID.
    pub entries: Vec<Archived>,
    /// Staging folders left by an interrupted move: (year, name).
    pub staging: Vec<(String, String)>,
}

impl ArchiveIndex {
    /// The archived IDs.
    pub fn ids(&self) -> BTreeSet<String> {
        self.entries.iter().map(|a| a.id.clone()).collect()
    }

    /// Where `id` is archived (the first year holding it).
    pub fn year_of(&self, id: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.year.as_str())
    }

    /// The highest decision number in the archive, staging folders included (0 when empty).
    pub fn highest(&self) -> u32 {
        let numbers = self
            .entries
            .iter()
            .map(|a| a.id.as_str())
            .chain(self.staging.iter().filter_map(|(_, n)| staging_id(n)));
        numbers
            .filter_map(|id| id.strip_prefix("DEC-")?.parse::<u32>().ok())
            .max()
            .unwrap_or(0)
    }
}

/// A year folder's name: four digits.
pub fn is_year(name: &str) -> bool {
    name.len() == 4 && name.bytes().all(|b| b.is_ascii_digit())
}

/// The decision ID of a staging folder's name `.DEC-NNNNNN.tmp-<32 hex digits>`.
pub fn staging_id(name: &str) -> Option<&str> {
    let rest = name.strip_prefix('.')?;
    let (id, rand) = rest.split_once(STAGING_MARK)?;
    (is_decision_id(id) && rand.len() == 32 && rand.bytes().all(|c| c.is_ascii_hexdigit()))
        .then_some(id)
}

fn relative(root: &Path, dir: &Path) -> io::Result<PathBuf> {
    if dir.is_absolute() {
        dir.strip_prefix(root)
            .map(Path::to_path_buf)
            .map_err(|_| io::Error::from_raw_os_error(libc::EXDEV))
    } else {
        Ok(dir.to_path_buf())
    }
}

fn is_dir_at(dir: BorrowedFd, name: &OsStr) -> bool {
    beneath::lstat_at(dir, name).is_ok_and(|st| st.st_mode & libc::S_IFMT == libc::S_IFDIR)
}

fn open_dir_child(dir: BorrowedFd, name: &OsStr) -> io::Result<OwnedFd> {
    beneath::open_child(dir, name, beneath::O_PATH | libc::O_DIRECTORY)
}

fn sorted_names(dir: BorrowedFd) -> io::Result<Vec<OsString>> {
    let mut names = beneath::list(dir)?;
    names.sort();
    Ok(names)
}

/// The archive of the `decisions/` folder `dir` in the AI workspace `root`, by name (beneath `root`; links are not
/// followed inside the archive). No `archive/` is an empty index.
pub fn index(root: &Path, dir: &Path) -> io::Result<ArchiveIndex> {
    let root_fd = beneath::open_root(root)?;
    let rel = relative(root, dir)?.join(ARCHIVE_DIR);
    match beneath::open_at(
        root_fd.as_fd(),
        &rel,
        beneath::O_PATH | libc::O_DIRECTORY | libc::O_NOFOLLOW,
        0,
    ) {
        Ok(fd) => index_at(fd.as_fd()),
        Err(e) if e.raw_os_error() == Some(libc::ENOENT) => Ok(ArchiveIndex::default()),
        Err(e) => Err(e),
    }
}

/// The index of the open `archive/` folder `archive`.
fn index_at(archive: BorrowedFd) -> io::Result<ArchiveIndex> {
    let mut out = ArchiveIndex::default();
    for year in sorted_names(archive)? {
        let Some(y) = year.to_str().filter(|y| is_year(y)) else {
            continue;
        };
        let Ok(year_fd) = open_dir_child(archive, &year) else {
            continue;
        };
        let Ok(names) = sorted_names(year_fd.as_fd()) else {
            continue;
        };
        for name in names {
            let Some(n) = name.to_str() else { continue };
            if !is_dir_at(year_fd.as_fd(), &name) {
                continue;
            }
            if is_decision_id(n) {
                out.entries.push(Archived {
                    id: n.to_owned(),
                    year: y.to_owned(),
                });
            } else if staging_id(n).is_some() {
                out.staging.push((y.to_owned(), n.to_owned()));
            }
        }
    }
    Ok(out)
}

/// The folder and the archive derived together (History, `kodare-decision show` / `list --archived`): an archived
/// decision's own files are read from `archive/<year>/<id>/` (the folder's files for that ID are left out: the
/// archive's copy counts), within the one [`MAX_FOLDER_BYTES`] budget; [`DecisionState::archived`] marks it.
pub fn derive_all(
    root: &Path,
    dir: &Path,
    now: SystemTime,
    seen: Option<&SeenCache>,
) -> io::Result<Inbox> {
    let idx = index(root, dir)?;
    let ids = idx.ids();
    let id_of = |e: &RawEntry| match e.name.to_str().map(FileName::parse) {
        Some(FileName::Protocol { id, .. }) => Some(id),
        _ => None,
    };
    let read_bytes = |entries: &[RawEntry]| -> u64 {
        entries
            .iter()
            .filter_map(|e| e.read.as_ref()?.as_ref().ok())
            .map(|f| f.bytes.len() as u64)
            .sum()
    };
    let main = status::read_folder(root, dir)?;
    let mut left = MAX_FOLDER_BYTES.saturating_sub(read_bytes(&main));
    let mut entries: Vec<RawEntry> = main
        .into_iter()
        .filter(|e| id_of(e).is_none_or(|id| !ids.contains(&id)))
        .collect();
    let rel = relative(root, dir)?;
    let mut done = BTreeSet::new();
    for a in &idx.entries {
        if !done.insert(a.id.clone()) {
            continue;
        }
        let folder = rel.join(ARCHIVE_DIR).join(&a.year).join(&a.id);
        let Ok(found) = status::read_folder_within(root, &folder, left) else {
            continue;
        };
        let found: Vec<RawEntry> = found
            .into_iter()
            .filter(|e| !e.is_dir && id_of(e).as_deref() == Some(a.id.as_str()))
            .collect();
        left = left.saturating_sub(read_bytes(&found));
        entries.extend(found);
    }
    let mut inbox = status::derive_entries(entries, now, seen);
    for d in inbox.pending.iter_mut().chain(inbox.history.iter_mut()) {
        d.archived = ids.contains(&d.id);
    }
    inbox.archived = ids.into_iter().collect();
    Ok(inbox)
}

// ---- Which decisions --------------------------------------------------------------------------------------------

/// Whether `d` is settled and every file of it is readable and complete: it may be moved.
fn movable(inbox: &Inbox, d: &DecisionState) -> bool {
    matches!(
        d.status,
        Status::Answered | Status::Superseded | Status::Withdrawn
    ) && d.decision.is_some()
        && !d.archived
        && inbox
            .files
            .iter()
            .filter(|f| f.decision_id.as_deref() == Some(d.id.as_str()))
            .all(|f| f.status != FileStatus::Incomplete && f.sha256.is_some())
}

fn nanos(t: SystemTime) -> i128 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    }
}

/// When `d` is due by age: its newest event plus `after_days`.
fn due_at(d: &DecisionState, after_days: u32) -> Option<i128> {
    let t = instant(d.last_event_at.as_deref()?)?;
    Some(t + i128::from(after_days) * DAY_NANOS)
}

/// Whether `d` is due now: used (a current mark) or old enough.
fn due(d: &DecisionState, now: SystemTime, after_days: u32) -> bool {
    d.used.as_ref().is_some_and(|u| u.current)
        || due_at(d, after_days).is_some_and(|t| t <= nanos(now))
}

/// The decisions of `inbox` to archive at `now` with archiving after `after_days` days (`0`: none), in the order to
/// move them: a decision another one supersedes (through `supersedes`) comes with it and before it.
pub fn candidates(inbox: &Inbox, now: SystemTime, after_days: u32) -> Vec<String> {
    if after_days == 0 {
        return Vec::new();
    }
    let by_id: BTreeMap<&str, &DecisionState> =
        inbox.decisions().map(|d| (d.id.as_str(), d)).collect();
    let mut chosen: BTreeSet<String> = inbox
        .history
        .iter()
        .filter(|d| movable(inbox, d) && due(d, now, after_days))
        .map(|d| d.id.clone())
        .collect();
    // The closure: what a chosen decision supersedes and the folder still holds as superseded goes with it; a
    // chosen decision whose superseded one cannot move now waits.
    loop {
        let mut add = BTreeSet::new();
        let mut drop = BTreeSet::new();
        for id in &chosen {
            let Some(d) = by_id.get(id.as_str()).and_then(|d| d.decision.as_ref()) else {
                continue;
            };
            for x in &d.supersedes {
                match by_id.get(x.as_str()) {
                    Some(xd) if xd.status == Status::Superseded => {
                        if movable(inbox, xd) {
                            if !chosen.contains(x) {
                                add.insert(x.clone());
                            }
                        } else {
                            drop.insert(id.clone());
                        }
                    }
                    _ => {}
                }
            }
        }
        if add.is_empty() && drop.is_empty() {
            break;
        }
        chosen.extend(add);
        for id in drop {
            chosen.remove(&id);
        }
    }
    // Superseded before superseder; a cycle stays behind.
    let mut order = Vec::new();
    let mut placed = BTreeSet::new();
    loop {
        let next: Vec<String> = chosen
            .iter()
            .filter(|id| !placed.contains(*id))
            .filter(|id| {
                by_id
                    .get(id.as_str())
                    .and_then(|d| d.decision.as_ref())
                    .is_none_or(|d| {
                        d.supersedes
                            .iter()
                            .all(|x| !chosen.contains(x) || placed.contains(x))
                    })
            })
            .cloned()
            .collect();
        if next.is_empty() {
            break;
        }
        for id in next {
            placed.insert(id.clone());
            order.push(id);
        }
    }
    order
}

/// How long until the next decision of `inbox` becomes due by age (`None`: none waits, or archiving is off).
pub fn next_due(inbox: &Inbox, now: SystemTime, after_days: u32) -> Option<Duration> {
    if after_days == 0 {
        return None;
    }
    let now = nanos(now);
    inbox
        .history
        .iter()
        .filter(|d| movable(inbox, d))
        .filter_map(|d| due_at(d, after_days))
        .filter(|&t| t > now)
        .min()
        .map(|t| Duration::from_nanos(u64::try_from(t - now).unwrap_or(u64::MAX)))
}

// ---- Moving -----------------------------------------------------------------------------------------------------

/// What one [`archive`] pass did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveReport {
    /// Decisions moved into the archive.
    pub moved: Vec<String>,
    /// Decisions whose interrupted move was finished (second names removed from the folder).
    pub finished: Vec<String>,
    /// Decisions not moved, with the reason (nothing of them changed).
    pub failed: Vec<(String, String)>,
}

impl ArchiveReport {
    /// Whether the pass changed the folder.
    pub fn changed(&self) -> bool {
        !self.moved.is_empty() || !self.finished.is_empty()
    }
}

fn same_file(a: &libc::stat, b: &libc::stat) -> bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino
}

/// Creates folder `name` in `dir` when missing and opens it (never through a link).
fn ensure_dir(dir: BorrowedFd, name: &OsStr) -> io::Result<OwnedFd> {
    match beneath::mkdir_at(dir, name, DIR_MODE) {
        Ok(()) => {
            let _ = beneath::sync_dir(dir);
        }
        Err(e) if e.raw_os_error() == Some(libc::EEXIST) => {}
        Err(e) => return Err(e),
    }
    open_dir_child(dir, name)
}

/// The SHA-256 of regular file `name` in `dir` (None when it is not one, or too large to be a protocol file).
fn hash_at(dir: BorrowedFd, name: &OsStr) -> io::Result<Option<String>> {
    let fd = beneath::open_child(
        dir,
        name,
        libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOCTTY,
    )?;
    let st = beneath::fstat(fd.as_fd())?;
    if st.st_mode & libc::S_IFMT != libc::S_IFREG {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    std::fs::File::from(fd)
        .take(yaml::MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    Ok((bytes.len() <= yaml::MAX_BYTES).then(|| sha256_hex(&bytes)))
}

/// Removes the staging folder `staging` in `year` with the names `linked` in it (best effort: a name that cannot be
/// removed keeps the folder, which the next pass looks at again).
fn discard(year: BorrowedFd, staging: &OsStr, linked: &[OsString]) {
    if let Ok(fd) = open_dir_child(year, staging) {
        for name in linked {
            let _ = beneath::unlink_at(fd.as_fd(), name);
        }
    }
    let _ = beneath::remove_at(year, staging, true);
}

/// Moves decision `id`'s files `files` (name, SHA-256 as derived) from the folder `dec` to `archive/<year>/<id>/`
/// (see the module documentation). `Err` means the folder is as it was (at most a staging folder of second names is
/// left when even its removal failed).
fn move_one(
    dec: BorrowedFd,
    archive: BorrowedFd,
    year: &str,
    id: &str,
    files: &[(String, String)],
) -> Result<(), String> {
    let year_fd = ensure_dir(archive, OsStr::new(year))
        .map_err(|e| format!("archive/{year} cannot be used: {e}"))?;
    let year_fd = year_fd.as_fd();
    if beneath::lstat_at(year_fd, OsStr::new(id)).is_ok() {
        return Err(format!("archive/{year}/{id} exists already"));
    }
    let staging = OsString::from(format!(
        ".{id}{STAGING_MARK}{}",
        uuid::Uuid::new_v4().simple()
    ));
    beneath::mkdir_at(year_fd, &staging, DIR_MODE)
        .map_err(|e| format!("the staging folder cannot be created: {e}"))?;
    let mut linked: Vec<OsString> = Vec::new();
    let staged = (|| -> Result<(), String> {
        let st = open_dir_child(year_fd, &staging).map_err(|e| e.to_string())?;
        for (name, sha) in files {
            let name = OsString::from(name);
            beneath::link_at(dec, &name, st.as_fd(), &name).map_err(|e| {
                format!(
                    "{} cannot be linked into the archive: {e}",
                    name.to_string_lossy()
                )
            })?;
            linked.push(name.clone());
            let got = hash_at(st.as_fd(), &name).map_err(|e| e.to_string())?;
            if got.as_deref() != Some(sha.as_str()) {
                return Err(format!(
                    "{} changed since it was read; it is left where it is",
                    name.to_string_lossy()
                ));
            }
        }
        beneath::sync_dir(st.as_fd()).map_err(|e| e.to_string())
    })();
    if let Err(why) = staged {
        discard(year_fd, &staging, &linked);
        return Err(why);
    }
    // The commit point: the staging folder becomes the decision's folder in one step, never over anything.
    let renamed = match beneath::rename_at(year_fd, &staging, year_fd, OsStr::new(id), true) {
        Err(e) if e.raw_os_error() == Some(libc::EINVAL) => {
            // No RENAME_NOREPLACE here: a plain rename of a folder fails over a non-empty folder or a file and only
            // replaces an empty folder, so nothing can be lost; check first all the same.
            if beneath::lstat_at(year_fd, OsStr::new(id)).is_ok() {
                Err(io::Error::from_raw_os_error(libc::EEXIST))
            } else {
                beneath::rename_at(year_fd, &staging, year_fd, OsStr::new(id), false)
            }
        }
        other => other,
    };
    if let Err(e) = renamed {
        discard(year_fd, &staging, &linked);
        return Err(format!("archive/{year}/{id} cannot be created: {e}"));
    }
    let _ = beneath::sync_dir(year_fd);
    remove_second_names(dec, year_fd, id, files.iter().map(|(n, _)| n.as_str()));
    Ok(())
}

/// Removes from the folder `dec` each of `names` that is still the same file as `archive/<year>/<id>/<name>`.
/// Returns how many were removed.
fn remove_second_names<'a>(
    dec: BorrowedFd,
    year: BorrowedFd,
    id: &str,
    names: impl Iterator<Item = &'a str>,
) -> usize {
    let Ok(target) = open_dir_child(year, OsStr::new(id)) else {
        return 0;
    };
    let mut removed = 0;
    for name in names {
        let name = OsStr::new(name);
        let (Ok(a), Ok(b)) = (
            beneath::lstat_at(dec, name),
            beneath::lstat_at(target.as_fd(), name),
        ) else {
            continue;
        };
        if same_file(&a, &b) && beneath::unlink_at(dec, name).is_ok() {
            removed += 1;
        }
    }
    if removed > 0 {
        let _ = beneath::sync_dir(dec);
    }
    removed
}

/// Removes what an interrupted pass left: second names in the folder of archived decisions, and staging folders
/// whose names the folder or the archived decision still holds as the same file.
fn recover(dec: BorrowedFd, archive: BorrowedFd, idx: &ArchiveIndex, inbox: &Inbox) -> Vec<String> {
    let mut finished = Vec::new();
    let mut left: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for f in &inbox.files {
        if let Some(id) = f.decision_id.as_deref() {
            if f.reasons.contains(&status::FileReason::Archived) {
                left.entry(id).or_default().push(f.name.as_str());
            }
        }
    }
    for (id, names) in left {
        let Some(year) = idx.year_of(id) else {
            continue;
        };
        let Ok(year_fd) = open_dir_child(archive, OsStr::new(year)) else {
            continue;
        };
        if remove_second_names(dec, year_fd.as_fd(), id, names.into_iter()) > 0 {
            finished.push(id.to_owned());
        }
    }
    for (year, name) in &idx.staging {
        let Some(id) = staging_id(name) else { continue };
        let Ok(year_fd) = open_dir_child(archive, OsStr::new(year)) else {
            continue;
        };
        let Ok(st) = open_dir_child(year_fd.as_fd(), OsStr::new(name)) else {
            continue;
        };
        let target = open_dir_child(year_fd.as_fd(), OsStr::new(id)).ok();
        for entry in sorted_names(st.as_fd()).unwrap_or_default() {
            let Ok(staged) = beneath::lstat_at(st.as_fd(), &entry) else {
                continue;
            };
            let held = |dir: BorrowedFd| {
                beneath::lstat_at(dir, &entry).is_ok_and(|other| same_file(&staged, &other))
            };
            if held(dec) || target.as_ref().is_some_and(|t| held(t.as_fd())) {
                let _ = beneath::unlink_at(st.as_fd(), &entry);
            }
        }
        let _ = beneath::remove_at(year_fd.as_fd(), OsStr::new(name), true);
    }
    finished
}

/// The archive folder's year for `d`: the year of its `created_at` as written.
fn year_for(d: &DecisionState) -> Option<String> {
    let created = d.decision.as_ref()?.created_at.get(..4)?;
    is_year(created).then(|| created.to_owned())
}

/// One archive pass over the folder the write gate `w` let through (Kodare's gate; `w.path()` is
/// `<aiws>/decisions`), at `now` with archiving after `after_days` days (`0`: only an interrupted move is
/// finished). Runs one at a time with answer writes ([`super::submit::WRITES`]) and derives the folder again first,
/// so what is moved is what is there now.
pub fn archive(w: &Writable, now: SystemTime, after_days: u32) -> io::Result<ArchiveReport> {
    let _one = super::submit::WRITES
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let (Some(aiws), Some(name)) = (w.path().parent(), w.path().file_name()) else {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    };
    let dir = Path::new(name);
    let inbox = status::derive(aiws, dir, now, None)?;
    let idx = index(aiws, dir)?;
    let mut report = ArchiveReport::default();
    let todo = candidates(&inbox, now, after_days);
    let needs_archive = !todo.is_empty()
        || !idx.staging.is_empty()
        || inbox
            .files
            .iter()
            .any(|f| f.reasons.contains(&status::FileReason::Archived));
    if !needs_archive {
        return Ok(report);
    }
    let dec = w.fd();
    let archive_fd = ensure_dir(dec, OsStr::new(ARCHIVE_DIR))?;
    report.finished = recover(dec, archive_fd.as_fd(), &idx, &inbox);
    let archived = idx.ids();
    let mut moved: BTreeSet<String> = BTreeSet::new();
    for id in todo {
        let Some(d) = inbox.decision(&id) else {
            continue;
        };
        if archived.contains(&id) {
            report
                .failed
                .push((id, "the archive holds this ID already".into()));
            continue;
        }
        // A decision it supersedes that should have gone first but did not: it waits.
        let waits = d.decision.as_ref().is_some_and(|dd| {
            dd.supersedes.iter().any(|x| {
                inbox
                    .decision(x)
                    .is_some_and(|xd| xd.status == Status::Superseded && !moved.contains(x))
            })
        });
        if waits {
            report.failed.push((
                id,
                "a decision it supersedes could not be archived first".into(),
            ));
            continue;
        }
        let Some(year) = year_for(d) else {
            report.failed.push((id, "no creation year".into()));
            continue;
        };
        let files: Vec<(String, String)> = inbox
            .files
            .iter()
            .filter(|f| f.decision_id.as_deref() == Some(id.as_str()))
            .filter_map(|f| Some((f.name.clone(), f.sha256.clone()?)))
            .collect();
        match move_one(dec, archive_fd.as_fd(), &year, &id, &files) {
            Ok(()) => {
                moved.insert(id.clone());
                report.moved.push(id);
            }
            Err(why) => report.failed.push((id, why)),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(is_year("2026"));
        for bad in ["26", "20266", "20x6", ""] {
            assert!(!is_year(bad), "{bad}");
        }
        let s = format!(".DEC-000012{STAGING_MARK}{}", "a".repeat(32));
        assert_eq!(staging_id(&s), Some("DEC-000012"));
        for bad in [
            "DEC-000012",
            ".DEC-000012.tmp-short",
            ".DEC-12.tmp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ] {
            assert_eq!(staging_id(bad), None, "{bad}");
        }
        let idx = ArchiveIndex {
            entries: vec![Archived {
                id: "DEC-000007".into(),
                year: "2026".into(),
            }],
            staging: vec![("2026".into(), s)],
        };
        assert_eq!(idx.highest(), 12);
        assert_eq!(idx.year_of("DEC-000007"), Some("2026"));
        assert_eq!(ArchiveIndex::default().highest(), 0);
    }
}
