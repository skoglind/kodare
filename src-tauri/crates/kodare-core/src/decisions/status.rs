//! One function turns the files of a `decisions/` folder into its complete, deterministic state,
//! for the app and the CLI alike. Nothing is omitted: every entry is in [`Inbox::files`]. A
//! decision's status is the first that applies of `invalid`, `superseded`, `withdrawn`, `answered`,
//! `pending`. Provenance is not derived here; the app joins its records by [`AnswerState::sha256`].

use crate::platform::sys;
use crate::platform::sys::AsFd;
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::model::{
    is_decision_id, Answer, AnsweredBy, Category, Closure, ClosureStatus, Decision, FileKind,
    FileName, Priority, Proposal, UsedMark,
};
use super::seen::SeenCache;
use super::validate::{
    answer_chain, check_auto_answer, validate_answer, validate_closure, validate_decision,
    validate_proposal, validate_used, ChainEntry, VersionState,
};
use crate::fs::beneath;
use crate::hex::sha256_hex;
use crate::records::check::{Code, Problem};
use crate::records::folder::{mtime, read_open, relative, young_left};
use crate::records::yaml::{self, Value};
use crate::time::instant;

pub const README: &str = "README.md";
pub const SCHEMA_DIR: &str = "schema";

#[derive(Debug, Clone)]
pub struct RawEntry {
    pub name: OsString,
    pub is_dir: bool,
    /// Read only for protocol file names; None for every other entry.
    pub read: Option<Result<FileBytes, ReadError>>,
}

/// At most [`yaml::MAX_BYTES`] + 1, so a larger file is reported as too large.
#[derive(Debug, Clone)]
pub struct FileBytes {
    pub bytes: Vec<u8>,
    pub mtime: SystemTime,
}

/// An agent writing thousands of large files cannot make a derivation hold gigabytes: the files
/// past it are listed, unread, with the reason.
pub use crate::records::folder::{ReadError, MAX_FOLDER_BYTES};

/// `dir` is relative to `root`, the AI workspace, or absolute below it. Links are followed only
/// while they stay inside `root`; a FIFO never blocks the read.
pub fn read_folder(root: &Path, dir: &Path) -> io::Result<Vec<RawEntry>> {
    read_folder_within(root, dir, MAX_FOLDER_BYTES)
}

/// In name order, so the same files are read each time.
pub fn read_folder_within(root: &Path, dir: &Path, max_bytes: u64) -> io::Result<Vec<RawEntry>> {
    let rel = relative(root, dir)?;
    let root_fd = beneath::open_root(root)?;
    let dir_fd = beneath::open_at(root_fd.as_fd(), &rel, beneath::O_PATH | sys::O_DIRECTORY, 0)?;
    let mut listing = beneath::entries(dir_fd.as_fd(), usize::MAX, &|| false)?;
    listing.entries.sort_by(|a, b| a.name.cmp(&b.name));
    let mut left = max_bytes;
    let mut out = Vec::with_capacity(listing.entries.len());
    for entry in listing.entries {
        let kind = beneath::kind_at(dir_fd.as_fd(), &entry).ok();
        let is_dir = kind == Some(sys::S_IFDIR);
        let protocol = matches!(
            entry.name.to_str().map(FileName::parse),
            Some(FileName::Protocol { .. })
        );
        let read = (protocol && !is_dir).then(|| {
            let read = read_file(root_fd.as_fd(), &rel.join(&entry.name), left, max_bytes);
            if let Ok(f) = &read {
                left = left.saturating_sub(f.bytes.len() as u64);
            }
            read
        });
        let read = if protocol && is_dir {
            Some(Err(ReadError::NotRegular))
        } else {
            read
        };
        out.push(RawEntry {
            name: entry.name,
            is_dir,
            read,
        });
    }
    Ok(out)
}

/// `left`: what is left of the folder's `budget`.
fn read_file(
    root: crate::platform::sys::BorrowedFd,
    rel: &Path,
    left: u64,
    budget: u64,
) -> Result<FileBytes, ReadError> {
    let flags = sys::O_RDONLY | sys::O_NONBLOCK | sys::O_NOCTTY;
    let fd = beneath::open_at(root, rel, flags, 0).map_err(|e| {
        ReadError::Unreadable(if beneath::is_escape(&e) {
            "a link leading out of the AI workspace is not followed".into()
        } else {
            e.to_string()
        })
    })?;
    let (bytes, st) = read_open(fd, left, budget, ("decisions", "protocol"))?;
    Ok(FileBytes {
        bytes,
        mtime: mtime(&st),
    })
}

/// An archive that cannot be listed counts as empty and is listed as a problem file.
pub fn derive(
    root: &Path,
    dir: &Path,
    now: SystemTime,
    seen: Option<&SeenCache>,
) -> io::Result<Inbox> {
    let entries = read_folder(root, dir)?;
    let (archived, problem) = match super::archive::index(root, dir) {
        Ok(index) => (index.ids(), None),
        Err(e) => {
            let name = super::archive::ARCHIVE_DIR.to_owned();
            (BTreeSet::new(), Some(unreadable(name, None, &e)))
        }
    };
    let mut inbox = derive_entries_in(entries, now, seen, &archived);
    if let Some(problem) = problem {
        inbox.files.push(problem);
        inbox.files.sort_by(|a, b| a.name.cmp(&b.name));
    }
    Ok(inbox)
}

pub(super) fn unreadable(name: String, id: Option<&str>, e: &io::Error) -> FileState {
    let mut file = file_state(&name, id, None, None, FileStatus::Invalid);
    file.detail = Some(format!("it cannot be read: {e}"));
    file
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    /// `blocking` first, then the oldest, then by ID.
    pub pending: Vec<DecisionState>,
    /// Every other decision, orphans included; newest event first.
    pub history: Vec<DecisionState>,
    /// Every entry of the folder except `README.md` and `schema/`, by name.
    pub files: Vec<FileState>,
    /// Set when a file is `incomplete`: derive again after this many milliseconds.
    pub recheck_after_ms: Option<u64>,
    /// Sorted; counted for the next free ID, and known as references.
    pub archived: Vec<String>,
}

impl Inbox {
    pub fn decisions(&self) -> impl Iterator<Item = &DecisionState> {
        self.pending.iter().chain(&self.history)
    }

    pub fn decision(&self, id: &str) -> Option<&DecisionState> {
        self.decisions().find(|d| d.id == id)
    }

    pub fn file(&self, name: &str) -> Option<&FileState> {
        self.files.iter().find(|f| f.name == name)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Pending,
    Answered,
    Superseded,
    Withdrawn,
    Invalid,
}

/// The sub-state a closed decision keeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Was {
    Pending,
    /// With [`DecisionState::active_version`].
    Answered,
}

/// With its files and what refers to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionState {
    pub id: String,
    pub status: Status,
    /// For `superseded` and `withdrawn` only.
    pub was: Option<Was>,
    /// None: an orphan.
    pub file: Option<String>,
    /// None when the file could not be read.
    pub sha256: Option<String>,
    // From here to `blocked_tasks`: only of a valid decision file.
    pub title: Option<String>,
    pub category: Option<Category>,
    pub priority: Option<Priority>,
    pub created_at: Option<String>,
    pub requires_human: bool,
    /// Its `blocking` while it is `pending` or `invalid`; empty once answered or closed.
    pub blocked_tasks: Vec<String>,
    /// 0 with an active answer, every required question otherwise.
    pub unanswered_required: Option<u32>,
    pub active_version: Option<u32>,
    /// Ascending.
    pub answers: Vec<AnswerState>,
    pub proposal: Option<ProposalState>,
    pub closure: Option<ClosureState>,
    pub used: Option<UsedState>,
    /// Read-only. Only [`super::archive::derive_all`] sets it.
    pub archived: bool,
    /// Every valid decision listing this one in `supersedes`, and a valid closure's
    /// `superseded_by`; sorted.
    pub superseded_by: Vec<String>,
    pub supersedes: Vec<String>,
    pub related: Vec<String>,
    /// Valid decisions listing this one in `related`; sorted.
    pub referenced_by: Vec<String>,
    /// Why it is `invalid`; empty otherwise.
    pub reasons: Vec<Reason>,
    pub warnings: Vec<Warning>,
    /// A pending decision whose hash differs from the one first seen.
    pub edited_after_seen: bool,
    /// By this Kodare, from the cache.
    pub first_seen: Option<String>,
    /// Creation, the active answer, the closure or a superseding decision.
    pub last_event_at: Option<String>,
    pub decision: Option<Decision>,
}

/// With every file involved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reason {
    pub code: ReasonCode,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasonCode {
    /// Invalid, not a regular file, or unreadable: its file's problems say why.
    DecisionFile,
    /// More than one decision file claims the ID.
    DuplicateId,
    /// Answer, proposal or closure files without a decision file.
    NoDecision,
    /// Version 1 exists but is invalid, so no version is active.
    InvalidAnswer,
    /// Only versions ≥ 2 exist, so no version is active.
    OrphanVersions,
    /// An answer's `decision_sha256` is not the decision file's hash: the decision was edited after
    /// answering.
    DecisionEdited,
    /// Files in the folder for an archived decision: they have no effect on it.
    Archived,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub code: WarningCode,
    /// The decision ID that does not exist.
    pub id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WarningCode {
    /// `supersedes` names a decision without a file.
    UnknownSupersedes,
    /// `related` names a decision without a file.
    UnknownRelated,
    /// A valid closure's `superseded_by` names a decision without a file.
    UnknownSupersededBy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VersionStatus {
    Active,
    Replaced,
    Invalid,
}

/// Of a decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerState {
    pub version: u32,
    pub file: String,
    pub sha256: Option<String>,
    pub state: VersionStatus,
    pub answered_by: Option<AnsweredBy>,
    pub answered_at: Option<String>,
    /// The chain's reason (`gap`, `chain_broken`, `replaces_mismatch`) among them.
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    pub answer: Option<Answer>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalStatus {
    /// The decision is pending.
    Open,
    /// Version 1 is `claude_auto` with this proposal's hash.
    Accepted,
    /// The decision was answered by the user, closed or superseded, or is invalid.
    NotUsed,
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalState {
    pub file: String,
    pub sha256: Option<String>,
    pub state: ProposalStatus,
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    pub proposal: Option<Proposal>,
}

/// With whether it names the active answer version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsedState {
    pub file: String,
    pub sha256: Option<String>,
    /// Valid and naming the active answer version, so the decision may be archived. A mark naming
    /// an earlier version is not current.
    pub current: bool,
    /// The version `answer_sha256` names, when it is one of this decision's valid ones.
    pub answer_version: Option<u32>,
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    pub used: Option<UsedMark>,
}

/// Applied, or invalid without effect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosureState {
    pub file: String,
    pub sha256: Option<String>,
    pub applied: bool,
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    pub closure: Option<Closure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileState {
    /// Lossy for a name that is not UTF-8.
    pub name: String,
    pub decision_id: Option<String>,
    pub kind: Option<FileKindName>,
    /// For an answer file.
    pub version: Option<u32>,
    pub status: FileStatus,
    pub sha256: Option<String>,
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    /// Why it could not be read ([`ReadError::Unreadable`]).
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKindName {
    Decision,
    Answer,
    Closed,
    Proposed,
    Used,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileStatus {
    /// A valid decision file; the decision itself may still be `invalid` because of its answers.
    Valid,
    /// Answer versions.
    Active,
    Replaced,
    /// Proposals.
    Open,
    Accepted,
    NotUsed,
    /// A valid closure file.
    Applied,
    Invalid,
    /// An answer, proposal or closure without a decision file.
    Orphan,
    /// Fails validation and is younger than [`crate::records::folder::INCOMPLETE_WINDOW`]: being written.
    Incomplete,
    /// Not a protocol file.
    Ignored,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileReason {
    /// A directory, FIFO, device, or a link to one.
    NotRegular,
    /// See `detail`.
    Unreadable,
    NoDecision,
    /// So it cannot be checked.
    DecisionInvalid,
    /// Checked once that is complete.
    DecisionIncomplete,
    /// Its ID is claimed twice.
    DuplicateId,
    /// The file has no effect.
    Archived,
}

/// A protocol file as read.
struct Slot {
    name: String,
    read: Result<(Vec<u8>, String, bool), ReadError>,
    /// Set while the file may still be being written: how long until it is no longer young.
    left: Option<Duration>,
}

impl Slot {
    fn new(name: &str, read: Result<FileBytes, ReadError>, now: SystemTime) -> Slot {
        let left = read.as_ref().ok().and_then(|f| young_left(f.mtime, now));
        Slot {
            name: name.to_owned(),
            read: read.map(|f| {
                let sha = sha256_hex(&f.bytes);
                (f.bytes, sha, left.is_some())
            }),
            left,
        }
    }

    fn sha(&self) -> Option<String> {
        match &self.read {
            Ok((bytes, sha, _)) if bytes.len() <= yaml::MAX_BYTES => Some(sha.clone()),
            _ => None,
        }
    }

    fn young(&self) -> bool {
        matches!(self.read, Ok((_, _, true)))
    }
}

#[derive(Default)]
struct Group {
    decision: Option<Slot>,
    answers: BTreeMap<u32, Slot>,
    closed: Option<Slot>,
    proposed: Option<Slot>,
    used: Option<Slot>,
}

/// What the decision file gave.
enum Dec {
    Missing,
    Incomplete,
    Valid(Box<Decision>, String),
    Invalid,
}

enum Checked<T> {
    Ok(T),
    Invalid(Vec<Problem>, Vec<FileReason>),
    Incomplete,
}

/// Without an archive. `now` decides what is `incomplete`.
pub fn derive_entries(entries: Vec<RawEntry>, now: SystemTime, seen: Option<&SeenCache>) -> Inbox {
    derive_entries_in(entries, now, seen, &BTreeSet::new())
}

/// `archived`: IDs that exist for references; the folder's own files for them are `invalid`.
pub fn derive_entries_in(
    entries: Vec<RawEntry>,
    now: SystemTime,
    seen: Option<&SeenCache>,
    archived: &BTreeSet<String>,
) -> Inbox {
    let mut files: BTreeMap<String, FileState> = BTreeMap::new();
    let mut groups: BTreeMap<String, Group> = BTreeMap::new();
    let mut left: BTreeMap<String, Vec<Slot>> = BTreeMap::new();

    for entry in entries {
        let name = entry.name.to_string_lossy().into_owned();
        let parsed = entry.name.to_str().map(FileName::parse);
        // The protocol's own files, and the exclusive create's temporary files.
        if entry.is_dir && (name == SCHEMA_DIR || name == super::archive::ARCHIVE_DIR)
            || !entry.is_dir && (name == README || crate::records::create::is_temp_name(&name))
        {
            continue;
        }
        match parsed {
            Some(FileName::Protocol { id, kind }) => {
                let read = entry.read.unwrap_or(Err(ReadError::NotRegular));
                let slot = Slot::new(&name, read, now);
                if archived.contains(&id) {
                    left.entry(id).or_default().push(slot);
                    continue;
                }
                let g = groups.entry(id).or_default();
                match kind {
                    FileKind::Decision => g.decision = Some(slot),
                    FileKind::Answer(n) => {
                        g.answers.insert(n, slot);
                    }
                    FileKind::Closed => g.closed = Some(slot),
                    FileKind::Proposed => g.proposed = Some(slot),
                    FileKind::Used => g.used = Some(slot),
                }
            }
            Some(FileName::Malformed) => {
                let mut f = file_state(&name, None, None, None, FileStatus::Invalid);
                f.problems.push(Problem {
                    code: Code::BadFileName,
                    path: String::new(),
                    message: format!(
                        "\"{name}\" looks like a decision-protocol file but is not named like one"
                    ),
                    line: None,
                    column: None,
                });
                files.insert(name, f);
            }
            _ => {
                files.insert(
                    name.clone(),
                    file_state(&name, None, None, None, FileStatus::Ignored),
                );
            }
        }
    }

    // First: which exist, which are valid, which IDs are claimed by another file.
    let mut decs: BTreeMap<String, Dec> = BTreeMap::new();
    let mut claimed: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (id, g) in &groups {
        let dec = match &g.decision {
            None => Dec::Missing,
            Some(slot) => {
                let (dec, state) = check_decision(slot);
                if let Ok((bytes, _, _)) = &slot.read {
                    if let Some(other) = claimed_id(bytes).filter(|o| o != id) {
                        claimed.entry(other).or_default().push(slot.name.clone());
                    }
                }
                files.insert(slot.name.clone(), state);
                dec
            }
        };
        decs.insert(id.clone(), dec);
    }
    let exists = |id: &str| {
        decs.get(id).is_some_and(|d| !matches!(d, Dec::Missing)) || archived.contains(id)
    };
    // A claimed ID that has its own decision file; every file involved.
    let mut duplicates: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (id, claimers) in &claimed {
        let Some(own) = groups.get(id).and_then(|g| g.decision.as_ref()) else {
            continue;
        };
        if matches!(decs.get(id), Some(Dec::Incomplete)) {
            continue;
        }
        let mut involved = vec![own.name.clone()];
        involved.extend(claimers.iter().cloned());
        involved.sort();
        for name in &involved {
            if let FileName::Protocol { id: owner, .. } = FileName::parse(name) {
                duplicates.insert(owner, involved.clone());
            }
            if let Some(f) = files.get_mut(name) {
                f.status = FileStatus::Invalid;
                push_reason(&mut f.reasons, FileReason::DuplicateId);
            }
        }
    }
    let mut superseders: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut referrers: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (id, dec) in &decs {
        if let Dec::Valid(d, _) = dec {
            for s in &d.supersedes {
                superseders.entry(s.clone()).or_default().insert(id.clone());
            }
            for r in &d.related {
                referrers.entry(r.clone()).or_default().insert(id.clone());
            }
        }
    }
    let created_at = |id: &str| match decs.get(id) {
        Some(Dec::Valid(d, _)) => Some(d.created_at.clone()),
        _ => None,
    };

    let mut pending = Vec::new();
    let mut history = Vec::new();
    for (id, g) in &groups {
        let dec = &decs[id];
        let state = match dec {
            Dec::Incomplete => {
                for slot in dependents(g) {
                    let mut f = dependent_file(slot, FileStatus::Incomplete);
                    f.reasons.push(FileReason::DecisionIncomplete);
                    files.insert(slot.name.clone(), f);
                }
                continue;
            }
            Dec::Missing => {
                let mut involved = Vec::new();
                for slot in dependents(g) {
                    let incomplete = slot.young()
                        && matches!(&slot.read, Ok((b, _, _)) if yaml::parse_node(b).is_err());
                    let mut f = dependent_file(
                        slot,
                        if incomplete {
                            FileStatus::Incomplete
                        } else {
                            FileStatus::Orphan
                        },
                    );
                    if !incomplete {
                        push_read_reason(&mut f, slot);
                        f.reasons.push(FileReason::NoDecision);
                        involved.push(slot.name.clone());
                    }
                    files.insert(slot.name.clone(), f);
                }
                if involved.is_empty() {
                    continue;
                }
                let mut s = empty_state(id, Status::Invalid);
                s.reasons.push(Reason {
                    code: ReasonCode::NoDecision,
                    files: involved,
                });
                s
            }
            Dec::Invalid => {
                for slot in dependents(g) {
                    let mut f = dependent_file(slot, FileStatus::Invalid);
                    push_read_reason(&mut f, slot);
                    f.reasons.push(FileReason::DecisionInvalid);
                    files.insert(slot.name.clone(), f);
                }
                let slot = g
                    .decision
                    .as_ref()
                    .expect("an invalid decision has its file");
                let mut s = empty_state(id, Status::Invalid);
                s.file = Some(slot.name.clone());
                s.sha256 = slot.sha();
                s.reasons.push(Reason {
                    code: ReasonCode::DecisionFile,
                    files: vec![slot.name.clone()],
                });
                if let Some(involved) = duplicates.get(id) {
                    s.reasons.push(Reason {
                        code: ReasonCode::DuplicateId,
                        files: involved.clone(),
                    });
                }
                s.answers = g
                    .answers
                    .iter()
                    .map(|(&version, slot)| AnswerState {
                        version,
                        file: slot.name.clone(),
                        sha256: slot.sha(),
                        state: VersionStatus::Invalid,
                        answered_by: None,
                        answered_at: None,
                        problems: Vec::new(),
                        reasons: files[&slot.name].reasons.clone(),
                        answer: None,
                    })
                    .collect();
                s
            }
            Dec::Valid(d, sha) => {
                let cx = Cx {
                    id,
                    g,
                    d,
                    sha,
                    superseders: superseders.get(id),
                    referrers: referrers.get(id),
                    duplicates: duplicates.get(id),
                    exists: &exists,
                    created_at: &created_at,
                    seen,
                };
                cx.derive(&mut files)
            }
        };
        if state.status == Status::Pending {
            pending.push(state);
        } else {
            history.push(state);
        }
    }

    // No effect, but shown.
    for (id, slots) in &left {
        let mut s = empty_state(id, Status::Invalid);
        let mut involved = Vec::new();
        for slot in slots {
            let mut f = dependent_file(slot, FileStatus::Invalid);
            push_read_reason(&mut f, slot);
            f.reasons.push(FileReason::Archived);
            files.insert(slot.name.clone(), f);
            involved.push(slot.name.clone());
        }
        s.reasons.push(Reason {
            code: ReasonCode::Archived,
            files: involved,
        });
        history.push(s);
    }

    pending.sort_by(|a, b| {
        let can_wait = |s: &DecisionState| s.priority != Some(Priority::Blocking);
        (can_wait(a), instant_of(&a.created_at), &a.id).cmp(&(
            can_wait(b),
            instant_of(&b.created_at),
            &b.id,
        ))
    });
    // Newest first; decisions without a time last, by ID.
    history.sort_by(|a, b| {
        let key = |s: &DecisionState| std::cmp::Reverse(instant_of(&s.last_event_at));
        key(a).cmp(&key(b)).then_with(|| a.id.cmp(&b.id))
    });

    // +1 ms: past the window, not on it.
    let recheck_after_ms = groups
        .values()
        .flat_map(|g| g.decision.iter().chain(dependents(g)))
        .filter(|slot| files.get(&slot.name).map(|f| f.status) == Some(FileStatus::Incomplete))
        .filter_map(|slot| slot.left)
        .min()
        .map(|left| left.as_millis() as u64 + 1);

    Inbox {
        pending,
        history,
        files: files.into_values().collect(),
        recheck_after_ms,
        archived: archived.iter().cloned().collect(),
    }
}

struct Cx<'a> {
    id: &'a str,
    g: &'a Group,
    d: &'a Decision,
    sha: &'a str,
    superseders: Option<&'a BTreeSet<String>>,
    referrers: Option<&'a BTreeSet<String>>,
    duplicates: Option<&'a Vec<String>>,
    exists: &'a dyn Fn(&str) -> bool,
    created_at: &'a dyn Fn(&str) -> Option<String>,
    seen: Option<&'a SeenCache>,
}

impl Cx<'_> {
    fn derive(&self, files: &mut BTreeMap<String, FileState>) -> DecisionState {
        let (id, d, sha) = (self.id, self.d, self.sha);
        let mut s = empty_state(id, Status::Pending);
        s.file = self.g.decision.as_ref().map(|slot| slot.name.clone());
        s.sha256 = Some(sha.to_owned());

        // First: a `claude_auto` answer is checked against it.
        let proposal = self.g.proposed.as_ref().map(|slot| {
            let checked = check(slot, |name, bytes| validate_proposal(name, bytes, d, sha));
            (slot, checked)
        });
        let valid_proposal = proposal.as_ref().and_then(|(slot, c)| match c {
            Checked::Ok(p) => Some((p, slot.sha().unwrap_or_default())),
            _ => None,
        });

        // Then the chain over the answers that take part (not incomplete).
        let mut answers: Vec<(u32, &Slot, Checked<Answer>)> = Vec::new();
        for (&version, slot) in &self.g.answers {
            let checked = match check(slot, |name, bytes| validate_answer(name, bytes, d, sha)) {
                Checked::Ok(a) => {
                    let auto = check_auto_answer(
                        &a,
                        valid_proposal.as_ref().map(|(p, h)| (*p, h.as_str())),
                    );
                    if auto.is_empty() {
                        Checked::Ok(a)
                    } else {
                        Checked::Invalid(auto, Vec::new())
                    }
                }
                other => other,
            };
            answers.push((version, slot, checked));
        }
        let shas: Vec<String> = answers
            .iter()
            .map(|(_, slot, _)| slot.sha().unwrap_or_default())
            .collect();
        let taking_part: Vec<usize> = (0..answers.len())
            .filter(|&i| !matches!(answers[i].2, Checked::Incomplete))
            .collect();
        let entries: Vec<ChainEntry> = taking_part
            .iter()
            .map(|&i| ChainEntry {
                version: answers[i].0,
                sha256: &shas[i],
                answer: match &answers[i].2 {
                    Checked::Ok(a) => Some(a),
                    _ => None,
                },
            })
            .collect();
        let chain = answer_chain(&entries);
        let mut states: BTreeMap<usize, VersionState> = BTreeMap::new();
        for (k, &i) in taking_part.iter().enumerate() {
            states.insert(i, chain[k]);
        }
        let active = taking_part
            .iter()
            .zip(&chain)
            .find(|(_, st)| **st == VersionState::Active)
            .map(|(&i, _)| i);
        s.active_version = active.map(|i| answers[i].0);
        let active_answer = active.and_then(|i| match &answers[i].2 {
            Checked::Ok(a) => Some(a.clone()),
            _ => None,
        });

        let mut edited = Vec::new();
        for (i, (version, slot, checked)) in answers.iter().enumerate() {
            let mut a = AnswerState {
                version: *version,
                file: slot.name.clone(),
                sha256: slot.sha(),
                state: VersionStatus::Invalid,
                answered_by: None,
                answered_at: None,
                problems: Vec::new(),
                reasons: Vec::new(),
                answer: None,
            };
            let status = match (checked, states.get(&i)) {
                (Checked::Incomplete, _) | (_, None) => FileStatus::Incomplete,
                (Checked::Ok(answer), Some(st)) => {
                    a.answered_by = Some(answer.answered_by);
                    a.answered_at = Some(answer.answered_at.clone());
                    a.answer = Some(answer.clone());
                    match st {
                        VersionState::Active => {
                            a.state = VersionStatus::Active;
                            FileStatus::Active
                        }
                        VersionState::Replaced => {
                            a.state = VersionStatus::Replaced;
                            FileStatus::Replaced
                        }
                        VersionState::Invalid(code) => {
                            if let Some(code) = code {
                                a.problems.push(chain_problem(*code, *version));
                            }
                            FileStatus::Invalid
                        }
                    }
                }
                (Checked::Invalid(problems, reasons), Some(_)) => {
                    a.problems = problems.clone();
                    a.reasons = reasons.clone();
                    if problems.iter().any(|p| p.code == Code::DecisionMismatch) {
                        edited.push(slot.name.clone());
                    }
                    FileStatus::Invalid
                }
            };
            let mut f = dependent_file(slot, status);
            f.problems = a.problems.clone();
            f.reasons = a.reasons.clone();
            files.insert(slot.name.clone(), f);
            if status != FileStatus::Incomplete {
                s.answers.push(a);
            }
        }

        // Applied when valid, no effect otherwise.
        let closure = self.g.closed.as_ref().and_then(|slot| {
            let checked = check(slot, |name, bytes| validate_closure(name, bytes, d, sha));
            let (state, status) = match checked {
                Checked::Incomplete => {
                    files.insert(
                        slot.name.clone(),
                        dependent_file(slot, FileStatus::Incomplete),
                    );
                    return None;
                }
                Checked::Ok(c) => (
                    ClosureState {
                        file: slot.name.clone(),
                        sha256: slot.sha(),
                        applied: true,
                        problems: Vec::new(),
                        reasons: Vec::new(),
                        closure: Some(c),
                    },
                    FileStatus::Applied,
                ),
                Checked::Invalid(problems, reasons) => (
                    ClosureState {
                        file: slot.name.clone(),
                        sha256: slot.sha(),
                        applied: false,
                        problems,
                        reasons,
                        closure: None,
                    },
                    FileStatus::Invalid,
                ),
            };
            let mut f = dependent_file(slot, status);
            f.problems = state.problems.clone();
            f.reasons = state.reasons.clone();
            files.insert(slot.name.clone(), f);
            Some(state)
        });
        let applied = closure.as_ref().and_then(|c| c.closure.clone());

        if let Some(involved) = self.duplicates {
            s.reasons.push(Reason {
                code: ReasonCode::DuplicateId,
                files: involved.clone(),
            });
        }
        if !edited.is_empty() {
            s.reasons.push(Reason {
                code: ReasonCode::DecisionEdited,
                files: edited,
            });
        }
        if s.active_version.is_none() && !s.answers.is_empty() {
            match s.answers.iter().find(|a| a.version == 1) {
                Some(v1) => s.reasons.push(Reason {
                    code: ReasonCode::InvalidAnswer,
                    files: vec![v1.file.clone()],
                }),
                None => s.reasons.push(Reason {
                    code: ReasonCode::OrphanVersions,
                    files: s.answers.iter().map(|a| a.file.clone()).collect(),
                }),
            }
        }

        let mut superseded_by: BTreeSet<String> = self.superseders.cloned().unwrap_or_default();
        if let Some(Closure {
            status: ClosureStatus::Superseded,
            superseded_by: Some(by),
            ..
        }) = &applied
        {
            superseded_by.insert(by.clone());
            if !(self.exists)(by) {
                s.warnings.push(Warning {
                    code: WarningCode::UnknownSupersededBy,
                    id: by.clone(),
                });
            }
        }
        let withdrawn = matches!(
            &applied,
            Some(Closure {
                status: ClosureStatus::Withdrawn,
                ..
            })
        );
        s.status = if !s.reasons.is_empty() {
            Status::Invalid
        } else if !superseded_by.is_empty() {
            Status::Superseded
        } else if withdrawn {
            Status::Withdrawn
        } else if s.active_version.is_some() {
            Status::Answered
        } else {
            Status::Pending
        };
        if matches!(s.status, Status::Superseded | Status::Withdrawn) {
            s.was = Some(if s.active_version.is_some() {
                Was::Answered
            } else {
                Was::Pending
            });
        }

        if let Some((slot, checked)) = proposal {
            let (state, status) = match checked {
                Checked::Incomplete => {
                    files.insert(
                        slot.name.clone(),
                        dependent_file(slot, FileStatus::Incomplete),
                    );
                    (None, FileStatus::Incomplete)
                }
                Checked::Invalid(problems, reasons) => (
                    Some(ProposalState {
                        file: slot.name.clone(),
                        sha256: slot.sha(),
                        state: ProposalStatus::Invalid,
                        problems,
                        reasons,
                        proposal: None,
                    }),
                    FileStatus::Invalid,
                ),
                Checked::Ok(p) => {
                    let proposal_sha = slot.sha();
                    let accepted = s.answers.iter().any(|a| {
                        a.version == 1
                            && a.state != VersionStatus::Invalid
                            && a.answer.as_ref().is_some_and(|ans| {
                                ans.answered_by == AnsweredBy::ClaudeAuto
                                    && ans.proposal_sha256 == proposal_sha
                            })
                    });
                    let state = if accepted {
                        ProposalStatus::Accepted
                    } else if s.status == Status::Pending {
                        ProposalStatus::Open
                    } else {
                        ProposalStatus::NotUsed
                    };
                    let status = match state {
                        ProposalStatus::Accepted => FileStatus::Accepted,
                        ProposalStatus::Open => FileStatus::Open,
                        _ => FileStatus::NotUsed,
                    };
                    (
                        Some(ProposalState {
                            file: slot.name.clone(),
                            sha256: proposal_sha,
                            state,
                            problems: Vec::new(),
                            reasons: Vec::new(),
                            proposal: Some(p),
                        }),
                        status,
                    )
                }
            };
            if let Some(state) = &state {
                let mut f = dependent_file(slot, status);
                f.problems = state.problems.clone();
                f.reasons = state.reasons.clone();
                files.insert(slot.name.clone(), f);
            }
            s.proposal = state;
        }
        s.closure = closure;

        // Current when it names the active answer version.
        if let Some(slot) = &self.g.used {
            let state = match check(slot, |name, bytes| validate_used(name, bytes, d, sha)) {
                Checked::Incomplete => {
                    files.insert(
                        slot.name.clone(),
                        dependent_file(slot, FileStatus::Incomplete),
                    );
                    None
                }
                Checked::Ok(u) => {
                    let named = s.answers.iter().find(|a| {
                        a.state != VersionStatus::Invalid
                            && a.sha256.as_deref() == Some(u.answer_sha256.as_str())
                    });
                    files.insert(slot.name.clone(), dependent_file(slot, FileStatus::Applied));
                    Some(UsedState {
                        file: slot.name.clone(),
                        sha256: slot.sha(),
                        current: named.is_some_and(|a| a.state == VersionStatus::Active),
                        answer_version: named.map(|a| a.version),
                        problems: Vec::new(),
                        reasons: Vec::new(),
                        used: Some(u),
                    })
                }
                Checked::Invalid(problems, reasons) => {
                    let mut f = dependent_file(slot, FileStatus::Invalid);
                    f.problems = problems.clone();
                    f.reasons = reasons.clone();
                    files.insert(slot.name.clone(), f);
                    Some(UsedState {
                        file: slot.name.clone(),
                        sha256: slot.sha(),
                        current: false,
                        answer_version: None,
                        problems,
                        reasons,
                        used: None,
                    })
                }
            };
            s.used = state;
        }

        s.title = Some(d.title.clone());
        s.category = Some(d.category);
        s.priority = Some(d.priority);
        s.created_at = Some(d.created_at.clone());
        s.requires_human = d.requires_human;
        if matches!(s.status, Status::Pending | Status::Invalid) {
            s.blocked_tasks = d.blocking.clone();
        }
        s.unanswered_required = Some(if active_answer.is_some() {
            0
        } else {
            d.questions.iter().filter(|q| q.required).count() as u32
        });
        s.superseded_by = superseded_by.into_iter().collect();
        s.supersedes = d.supersedes.clone();
        s.related = d.related.clone();
        s.referenced_by = self
            .referrers
            .map(|r| r.iter().cloned().collect())
            .unwrap_or_default();
        for x in &d.supersedes {
            if !(self.exists)(x) {
                s.warnings.push(Warning {
                    code: WarningCode::UnknownSupersedes,
                    id: x.clone(),
                });
            }
        }
        for x in &d.related {
            if !(self.exists)(x) {
                s.warnings.push(Warning {
                    code: WarningCode::UnknownRelated,
                    id: x.clone(),
                });
            }
        }
        let first = self.seen.and_then(|c| c.get(id));
        s.first_seen = first.map(|f| f.first_seen.clone());
        s.edited_after_seen = s.status == Status::Pending && first.is_some_and(|f| f.sha256 != sha);

        let mut events = vec![d.created_at.clone()];
        if let Some(a) = &active_answer {
            events.push(a.answered_at.clone());
        }
        if let Some(c) = &applied {
            events.push(c.closed_at.clone());
        }
        for by in &s.superseded_by {
            events.extend((self.created_at)(by));
        }
        s.last_event_at = events.into_iter().max_by_key(|t| instant(t));
        s.decision = Some(d.clone());
        s
    }
}

/// With the file's state.
fn check_decision(slot: &Slot) -> (Dec, FileState) {
    let id = match FileName::parse(&slot.name) {
        FileName::Protocol { id, .. } => id,
        _ => unreachable!("grouped by a protocol name"),
    };
    let mut f = file_state(
        &slot.name,
        Some(&id),
        Some(FileKindName::Decision),
        None,
        FileStatus::Invalid,
    );
    f.sha256 = slot.sha();
    match &slot.read {
        Err(e) => {
            read_error(&mut f, e);
            (Dec::Invalid, f)
        }
        Ok((bytes, sha, young)) => match validate_decision(&slot.name, bytes) {
            Ok(d) => {
                f.status = FileStatus::Valid;
                (Dec::Valid(Box::new(d), sha.clone()), f)
            }
            Err(_) if *young => {
                f.status = FileStatus::Incomplete;
                (Dec::Incomplete, f)
            }
            Err(problems) => {
                f.problems = problems;
                (Dec::Invalid, f)
            }
        },
    }
}

/// For a file of a valid decision.
fn check<T>(
    slot: &Slot,
    validate: impl FnOnce(&str, &[u8]) -> Result<T, Vec<Problem>>,
) -> Checked<T> {
    match &slot.read {
        Err(ReadError::NotRegular) => Checked::Invalid(Vec::new(), vec![FileReason::NotRegular]),
        Err(ReadError::Unreadable(_)) => Checked::Invalid(Vec::new(), vec![FileReason::Unreadable]),
        Ok((bytes, _, young)) => match validate(&slot.name, bytes) {
            Ok(t) => Checked::Ok(t),
            Err(_) if *young => Checked::Incomplete,
            Err(problems) => Checked::Invalid(problems, Vec::new()),
        },
    }
}

/// None unless it parses and names a decision.
fn claimed_id(bytes: &[u8]) -> Option<String> {
    let node = yaml::parse_node(bytes).ok()?;
    let Value::Map(entries) = node.value else {
        return None;
    };
    entries.into_iter().find_map(|e| match e.value.value {
        Value::Str(s) if e.key == "id" && is_decision_id(&s) => Some(s),
        _ => None,
    })
}

fn dependents(g: &Group) -> impl Iterator<Item = &Slot> {
    g.answers
        .values()
        .chain(&g.closed)
        .chain(&g.proposed)
        .chain(&g.used)
}

fn dependent_file(slot: &Slot, status: FileStatus) -> FileState {
    let (id, kind, version) = match FileName::parse(&slot.name) {
        FileName::Protocol { id, kind } => {
            let (k, v) = match kind {
                FileKind::Decision => (FileKindName::Decision, None),
                FileKind::Answer(n) => (FileKindName::Answer, Some(n)),
                FileKind::Closed => (FileKindName::Closed, None),
                FileKind::Proposed => (FileKindName::Proposed, None),
                FileKind::Used => (FileKindName::Used, None),
            };
            (Some(id), Some(k), v)
        }
        _ => (None, None, None),
    };
    let mut f = file_state(&slot.name, id.as_deref(), kind, version, status);
    f.sha256 = slot.sha();
    if let Err(ReadError::Unreadable(why)) = &slot.read {
        f.detail = Some(why.clone());
    }
    f
}

fn push_read_reason(f: &mut FileState, slot: &Slot) {
    if let Err(e) = &slot.read {
        read_error(f, e);
    }
}

fn read_error(f: &mut FileState, e: &ReadError) {
    match e {
        ReadError::NotRegular => push_reason(&mut f.reasons, FileReason::NotRegular),
        ReadError::Unreadable(why) => {
            push_reason(&mut f.reasons, FileReason::Unreadable);
            f.detail = Some(why.clone());
        }
    }
}

fn push_reason(reasons: &mut Vec<FileReason>, r: FileReason) {
    if !reasons.contains(&r) {
        reasons.push(r);
    }
}

fn file_state(
    name: &str,
    id: Option<&str>,
    kind: Option<FileKindName>,
    version: Option<u32>,
    status: FileStatus,
) -> FileState {
    FileState {
        name: name.to_owned(),
        decision_id: id.map(str::to_owned),
        kind,
        version,
        status,
        sha256: None,
        problems: Vec::new(),
        reasons: Vec::new(),
        detail: None,
    }
}

fn empty_state(id: &str, status: Status) -> DecisionState {
    DecisionState {
        id: id.to_owned(),
        status,
        was: None,
        file: None,
        sha256: None,
        title: None,
        category: None,
        priority: None,
        created_at: None,
        requires_human: false,
        blocked_tasks: Vec::new(),
        unanswered_required: None,
        active_version: None,
        answers: Vec::new(),
        proposal: None,
        closure: None,
        used: None,
        archived: false,
        superseded_by: Vec::new(),
        supersedes: Vec::new(),
        related: Vec::new(),
        referenced_by: Vec::new(),
        reasons: Vec::new(),
        warnings: Vec::new(),
        edited_after_seen: false,
        first_seen: None,
        last_event_at: None,
        decision: None,
    }
}

fn chain_problem(code: Code, version: u32) -> Problem {
    let message = match code {
        Code::Gap => format!("version {} does not exist", version - 1),
        Code::ChainBroken => format!("version {} is not a valid part of the chain", version - 1),
        Code::ReplacesMismatch => {
            format!("replaces_sha256 is not the hash of version {}", version - 1)
        }
        _ => code.to_string(),
    };
    Problem {
        code,
        path: if code == Code::ReplacesMismatch {
            "replaces_sha256".into()
        } else {
            String::new()
        },
        message,
        line: None,
        column: None,
    }
}

fn instant_of(t: &Option<String>) -> Option<i128> {
    t.as_deref().and_then(instant)
}
