//! The archive of settled decisions, `decisions/archive/<year>/DEC-NNNNNN/`, each file with its
//! bytes unchanged. Only Kodare moves decisions there, and nothing is lost: files are hard-linked
//! into a hidden staging folder and their hashes checked, the folder is renamed in one step, and
//! only then does each old name go, while it is still the same file. The next pass finishes an
//! interrupted move.

use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd, OwnedFd};
use crate::sync::lock;
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::gate::Writable;
use super::model::{is_decision_id, FileName};
use super::seen::SeenCache;
use super::status::{self, DecisionState, FileStatus, Inbox, RawEntry, Status, MAX_FOLDER_BYTES};
use crate::fs::beneath;
use crate::hex::sha256_hex;
use crate::records::folder::{
    self, due_after, is_dir_at, is_year, read_open, relative, same_file, sorted_names, until_next,
    years, ArchiveReport, ReadError, DIR_MODE,
};
use crate::records::yaml;
use crate::time::instant;
use crate::time::nanos;

pub use crate::records::folder::ARCHIVE_DIR;
/// Between `.DEC-NNNNNN` and the random part of a staging folder's name.
const STAGING_MARK: &str = ".tmp-";

/// `archive/<year>/<id>/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Archived {
    pub id: String,
    pub year: String,
}

/// By name only: no file is read.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArchiveIndex {
    /// By year, then ID.
    pub entries: Vec<Archived>,
    /// Left by an interrupted move: (year, name).
    pub staging: Vec<(String, String)>,
}

impl ArchiveIndex {
    pub fn ids(&self) -> BTreeSet<String> {
        self.entries.iter().map(|a| a.id.clone()).collect()
    }

    /// The first year holding `id`.
    pub fn year_of(&self, id: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.year.as_str())
    }

    /// Staging folders included; 0 when empty.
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

/// `name`: `.DEC-NNNNNN.tmp-<32 hex digits>`.
pub fn staging_id(name: &str) -> Option<&str> {
    let rest = name.strip_prefix('.')?;
    let (id, rand) = rest.split_once(STAGING_MARK)?;
    (is_decision_id(id) && rand.len() == 32 && rand.bytes().all(|c| c.is_ascii_hexdigit()))
        .then_some(id)
}

fn open_dir_child(dir: BorrowedFd, name: &OsStr) -> io::Result<OwnedFd> {
    beneath::open_child(dir, name, beneath::O_PATH | sys::O_DIRECTORY)
}

/// Of the `decisions/` folder `dir` in the AI workspace `root`. Links are not followed inside the
/// archive. No `archive/` is an empty index.
pub fn index(root: &Path, dir: &Path) -> io::Result<ArchiveIndex> {
    let root_fd = beneath::open_root(root)?;
    let rel = relative(root, dir)?.join(ARCHIVE_DIR);
    match beneath::open_at(
        root_fd.as_fd(),
        &rel,
        beneath::O_PATH | sys::O_DIRECTORY | sys::O_NOFOLLOW,
        0,
    ) {
        Ok(fd) => index_at(fd.as_fd()),
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => Ok(ArchiveIndex::default()),
        Err(e) => Err(e),
    }
}

/// `archive`: the open `archive/` folder.
fn index_at(archive: BorrowedFd) -> io::Result<ArchiveIndex> {
    let mut out = ArchiveIndex::default();
    for (y, year_fd) in years(archive)? {
        for name in sorted_names(year_fd.as_fd())? {
            let Some(n) = name.to_str() else { continue };
            if !is_dir_at(year_fd.as_fd(), &name) {
                continue;
            }
            if is_decision_id(n) {
                out.entries.push(Archived {
                    id: n.to_owned(),
                    year: y.clone(),
                });
            } else if staging_id(n).is_some() {
                out.staging.push((y.clone(), n.to_owned()));
            }
        }
    }
    Ok(out)
}

/// The folder and the archive derived together, within the one [`MAX_FOLDER_BYTES`] budget. For an
/// archived ID the archive's files count, not the folder's.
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
    let mut unread = Vec::new();
    for a in &idx.entries {
        if !done.insert(a.id.clone()) {
            continue;
        }
        let folder = rel.join(ARCHIVE_DIR).join(&a.year).join(&a.id);
        let found = match status::read_folder_within(root, &folder, left) {
            Ok(found) => found,
            Err(e) => {
                let name = format!("{ARCHIVE_DIR}/{}/{}", a.year, a.id);
                unread.push(status::unreadable(name, Some(&a.id), &e));
                continue;
            }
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
    inbox.files.extend(unread);
    inbox.files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(inbox)
}

/// Settled, and every file of it readable and complete.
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

/// By age.
fn due_at(d: &DecisionState, after_days: u32) -> Option<i128> {
    let t = instant(d.last_event_at.as_deref()?)?;
    Some(due_after(t, after_days))
}

/// Marked used, or old enough.
fn due(d: &DecisionState, now: SystemTime, after_days: u32) -> bool {
    d.used.as_ref().is_some_and(|u| u.current)
        || due_at(d, after_days).is_some_and(|t| t <= nanos(now))
}

/// In the order to move them; by age after `after_days` days.
pub fn candidates(inbox: &Inbox, now: SystemTime, after_days: u32) -> Vec<String> {
    let by_id: BTreeMap<&str, &DecisionState> =
        inbox.decisions().map(|d| (d.id.as_str(), d)).collect();
    let mut chosen: BTreeSet<String> = inbox
        .history
        .iter()
        .filter(|d| movable(inbox, d) && due(d, now, after_days))
        .map(|d| d.id.clone())
        .collect();
    // What a chosen decision supersedes and the folder still holds as superseded goes with it, so
    // no decision left behind changes its status; one whose superseded decision cannot move now
    // waits.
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

/// By age. None: none waits.
pub fn next_due(inbox: &Inbox, now: SystemTime, after_days: u32) -> Option<Duration> {
    let waiting = inbox.history.iter().filter(|d| movable(inbox, d));
    until_next(waiting.filter_map(|d| due_at(d, after_days)), now)
}

fn ensure_dir(dir: BorrowedFd, name: &OsStr) -> io::Result<OwnedFd> {
    folder::ensure_dir(dir, name, beneath::O_PATH | sys::O_DIRECTORY)
}

/// None when it is not a regular file, or too large to be a protocol file.
fn hash_at(dir: BorrowedFd, name: &OsStr) -> Result<Option<String>, String> {
    let fd = beneath::open_child(dir, name, sys::O_RDONLY | sys::O_NONBLOCK | sys::O_NOCTTY)
        .map_err(|e| e.to_string())?;
    match read_open(fd, u64::MAX, u64::MAX, ("decisions", "protocol")) {
        Ok((bytes, _)) => Ok((bytes.len() <= yaml::MAX_BYTES).then(|| sha256_hex(&bytes))),
        Err(ReadError::NotRegular) => Ok(None),
        Err(ReadError::Unreadable(why)) => Err(why),
    }
}

/// Best effort: a name that cannot be removed keeps the folder, which the next pass looks at again.
fn discard(year: BorrowedFd, staging: &OsStr, linked: &[OsString]) {
    if let Ok(fd) = open_dir_child(year, staging) {
        for name in linked {
            let _ = beneath::unlink_at(fd.as_fd(), name);
        }
    }
    let _ = beneath::remove_at(year, staging, true);
}

/// `files`: name and SHA-256 as derived. `Err`: the folder is as it was; at most a staging folder
/// of second names is left.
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
            let got = hash_at(st.as_fd(), &name)?;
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
    // The commit point: one step, never over anything.
    if let Err(e) = beneath::move_new(year_fd, &staging, year_fd, OsStr::new(id)) {
        discard(year_fd, &staging, &linked);
        return Err(format!("archive/{year}/{id} cannot be created: {e}"));
    }
    let _ = beneath::sync_dir(year_fd);
    remove_second_names(dec, year_fd, id, files.iter().map(|(n, _)| n.as_str()));
    Ok(())
}

/// Only names that are still the same file as the archived one. Returns how many were removed.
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

/// Removes what an interrupted pass left: second names in the folder, and staging folders whose
/// names are still held elsewhere as the same file.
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

/// The year of its `created_at` as written.
fn year_for(d: &DecisionState) -> Option<String> {
    let created = d.decision.as_ref()?.created_at.get(..4)?;
    is_year(created).then(|| created.to_owned())
}

/// One archive pass, which finishes an interrupted move too. One at a time with answer writes, and the folder is derived again first, so what is moved is what is there now.
pub fn archive(w: &Writable, now: SystemTime, after_days: u32) -> io::Result<ArchiveReport> {
    let _one = lock(&super::submit::WRITES);
    let (Some(aiws), Some(name)) = (w.path().parent(), w.path().file_name()) else {
        return Err(io::Error::from_raw_os_error(sys::EINVAL));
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
