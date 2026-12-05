//! Status derivation (T-M6-02, decision protocol §5.4, §6, §7, §8; REQ-DEC-07/-08 with H9, AC-M6-05/-06/-11/-13):
//! one function turns the files of a `decisions/` folder into the complete, deterministic state — every decision,
//! every answer version, every proposal and closure, every file — for the app and the `kodare-decision` CLI alike.
//!
//! - [`derive`] lists the folder beneath the AI workspace ([`crate::fs::beneath`]: links are followed only while
//!   they stay inside it; only regular files are read, at most [`yaml::MAX_BYTES`] + 1 bytes each) and calls
//!   [`derive_entries`], which works on what was read and touches no file.
//! - Status per decision, the first that applies (§8): `invalid` > `superseded` > `withdrawn` > `answered` >
//!   `pending`. A closed decision keeps its sub-state ([`Was`]) and is never in the pending list (D-174).
//! - A protocol file that is invalid on its own and younger than [`INCOMPLETE_WINDOW`] is `incomplete` (being
//!   written, AC-M6-10): it takes no part in the derivation, and [`Inbox::recheck_after_ms`] says when to derive
//!   again.
//! - Nothing is omitted: every entry of the folder except `README.md`, `schema/` and the exclusive create's
//!   temporary files ([`super::create::is_temp_name`]) is in [`Inbox::files`].
//! - The first-seen cache ([`super::seen`], ADR-0009) only sets [`DecisionState::edited_after_seen`]; deriving with
//!   or without it gives the same state otherwise (AC-M6-11).
//! - The archive (§6a, T-INV-50, [`super::archive`]): `archive/` is not listed; [`derive`] reads only the archived
//!   IDs (folder names, no file) so that references to them are known, IDs stay counted ([`Inbox::archived`]), and a
//!   file in the folder for an archived ID is shown `invalid` (`archived`) instead of reviving the decision.
//!   [`super::archive::derive_all`] derives the folder and the archive together, for History.
//! - Provenance ("Answered in Kodare" / "External", D-159) is not derived here: its records are the app's
//!   (`kodare_lib::activity::answer_records`); the app joins them by [`AnswerState::sha256`].
//!
//! Serialised camelCase for the IPC and `--json`; the embedded file models ([`Decision`], [`Answer`], …) keep the
//! files' snake_case names (D-172).

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::io::{self, Read};
use std::os::fd::AsFd;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use super::model::{
    is_decision_id, Answer, AnsweredBy, Category, Closure, ClosureStatus, Decision, FileKind,
    FileName, Priority, Proposal, UsedMark,
};
use super::seen::SeenCache;
use super::validate::{
    answer_chain, check_auto_answer, sha256_hex, validate_answer, validate_closure,
    validate_decision, validate_proposal, validate_used, ChainEntry, Code, Problem, VersionState,
};
use super::yaml::{self, Value};
use crate::fs::beneath;

/// A protocol file that fails validation and is younger than this is `incomplete`, not invalid (AC-M6-10).
pub const INCOMPLETE_WINDOW: Duration = Duration::from_secs(2);

/// The folder's own files, never listed: the protocol's README and the schema folder (§2).
pub const README: &str = "README.md";
pub const SCHEMA_DIR: &str = "schema";

// ---- Input: what was read ---------------------------------------------------------------------------------------

/// One entry of the folder as read by [`read_folder`].
#[derive(Debug, Clone)]
pub struct RawEntry {
    pub name: OsString,
    pub is_dir: bool,
    /// Read only for protocol file names ([`FileName::Protocol`]); `None` for every other entry.
    pub read: Option<Result<FileBytes, ReadError>>,
}

/// A protocol file's bytes (at most [`yaml::MAX_BYTES`] + 1, so a larger file is reported `too_large`).
#[derive(Debug, Clone)]
pub struct FileBytes {
    pub bytes: Vec<u8>,
    pub mtime: SystemTime,
}

/// Why a protocol file could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    /// A directory, FIFO, device, socket (or a link to one).
    NotRegular,
    /// Any other failure, a link leaving the AI workspace among them; the sentence is shown.
    Unreadable(String),
}

/// The most protocol-file bytes one listing reads (F-M6-05): an agent writing thousands of files near
/// [`yaml::MAX_BYTES`] cannot make a derivation hold gigabytes. The files past it are listed, unread, as
/// `unreadable` with the reason, never dropped (REQ-DEC-08).
pub const MAX_FOLDER_BYTES: u64 = 64 * 1024 * 1024;

/// Lists `dir` (relative to `root`, or absolute below it) beneath `root` — the AI workspace folder — and reads its
/// protocol files, at most [`MAX_FOLDER_BYTES`] in all. Links are followed only while they stay inside `root`; a FIFO
/// never blocks the read.
pub fn read_folder(root: &Path, dir: &Path) -> io::Result<Vec<RawEntry>> {
    read_folder_within(root, dir, MAX_FOLDER_BYTES)
}

/// [`read_folder`] with a budget of `max_bytes` for the protocol files' bytes (in name order, so the same files are
/// read each time).
pub fn read_folder_within(root: &Path, dir: &Path, max_bytes: u64) -> io::Result<Vec<RawEntry>> {
    let rel: PathBuf = if dir.is_absolute() {
        dir.strip_prefix(root)
            .map_err(|_| io::Error::from_raw_os_error(libc::EXDEV))?
            .to_path_buf()
    } else {
        dir.to_path_buf()
    };
    let root_fd = beneath::open_root(root)?;
    let dir_fd = beneath::open_at(
        root_fd.as_fd(),
        &rel,
        beneath::O_PATH | libc::O_DIRECTORY,
        0,
    )?;
    let mut listing = beneath::entries(dir_fd.as_fd(), usize::MAX, &|| false)?;
    listing.entries.sort_by(|a, b| a.name.cmp(&b.name));
    let mut left = max_bytes;
    let mut out = Vec::with_capacity(listing.entries.len());
    for entry in listing.entries {
        let kind = beneath::kind_at(dir_fd.as_fd(), &entry).ok();
        let is_dir = kind == Some(libc::S_IFDIR);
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

/// Reads one protocol file when its size fits in `left` of the folder's budget `budget`.
fn read_file(
    root: std::os::fd::BorrowedFd,
    rel: &Path,
    left: u64,
    budget: u64,
) -> Result<FileBytes, ReadError> {
    let unreadable = |e: io::Error| {
        if beneath::is_escape(&e) {
            ReadError::Unreadable("a link leading out of the AI workspace is not followed".into())
        } else {
            ReadError::Unreadable(e.to_string())
        }
    };
    let fd = beneath::open_at(
        root,
        rel,
        libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOCTTY,
        0,
    )
    .map_err(unreadable)?;
    let st = beneath::fstat(fd.as_fd()).map_err(unreadable)?;
    if st.st_mode & libc::S_IFMT != libc::S_IFREG {
        return Err(ReadError::NotRegular);
    }
    let size = u64::try_from(st.st_size)
        .unwrap_or(0)
        .min(yaml::MAX_BYTES as u64 + 1);
    if size > left {
        let shown = if budget >= 1 << 20 {
            format!("{} MiB", budget >> 20)
        } else {
            format!("{budget} bytes")
        };
        return Err(ReadError::Unreadable(format!(
            "not read: the decisions folder holds more than {shown} of protocol files"
        )));
    }
    let mtime = UNIX_EPOCH
        + Duration::new(
            u64::try_from(st.st_mtime).unwrap_or(0),
            u32::try_from(st.st_mtime_nsec).unwrap_or(0),
        );
    let mut bytes = Vec::new();
    std::fs::File::from(fd)
        .take((yaml::MAX_BYTES as u64 + 1).min(left))
        .read_to_end(&mut bytes)
        .map_err(unreadable)?;
    Ok(FileBytes { bytes, mtime })
}

/// [`read_folder`] then [`derive_entries_in`] with the archived IDs ([`super::archive::index`]; an archive that
/// cannot be listed counts as empty): the state of the `decisions/` folder `dir` in the AI workspace `root`.
pub fn derive(
    root: &Path,
    dir: &Path,
    now: SystemTime,
    seen: Option<&SeenCache>,
) -> io::Result<Inbox> {
    let entries = read_folder(root, dir)?;
    let archived = super::archive::index(root, dir)
        .map(|i| i.ids())
        .unwrap_or_default();
    Ok(derive_entries_in(entries, now, seen, &archived))
}

// ---- Output -----------------------------------------------------------------------------------------------------

/// The derived state of a `decisions/` folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    /// `pending` decisions: `blocking` first, then `created_at` oldest first, then by ID.
    pub pending: Vec<DecisionState>,
    /// Every other decision (answered, superseded, withdrawn, invalid — orphans included): newest event first.
    pub history: Vec<DecisionState>,
    /// Every entry of the folder (except `README.md` and `schema/`), by name.
    pub files: Vec<FileState>,
    /// Set when a file is `incomplete`: derive again after this many milliseconds.
    pub recheck_after_ms: Option<u64>,
    /// The IDs in `archive/` (§6a, T-INV-50), sorted: counted for the next free ID, known as references.
    pub archived: Vec<String>,
}

impl Inbox {
    /// Every decision, pending first.
    pub fn decisions(&self) -> impl Iterator<Item = &DecisionState> {
        self.pending.iter().chain(&self.history)
    }

    /// The decision `id`.
    pub fn decision(&self, id: &str) -> Option<&DecisionState> {
        self.decisions().find(|d| d.id == id)
    }

    /// The file `name`.
    pub fn file(&self, name: &str) -> Option<&FileState> {
        self.files.iter().find(|f| f.name == name)
    }
}

/// A decision's status (§8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Pending,
    Answered,
    Superseded,
    Withdrawn,
    Invalid,
}

/// The sub-state a closed (superseded or withdrawn) decision keeps (§8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Was {
    Pending,
    /// With [`DecisionState::active_version`].
    Answered,
}

/// One decision: its status, its files and what refers to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionState {
    pub id: String,
    pub status: Status,
    /// For `superseded` and `withdrawn` only.
    pub was: Option<Was>,
    /// The decision file; `None` when there is none (an orphan).
    pub file: Option<String>,
    /// SHA-256 of the decision file, when it could be read.
    pub sha256: Option<String>,
    // A summary of the decision file when it is valid (all `None` / empty otherwise).
    pub title: Option<String>,
    pub category: Option<Category>,
    pub priority: Option<Priority>,
    pub created_at: Option<String>,
    pub requires_human: bool,
    /// The tasks waiting for this decision: its `blocking` while it is `pending` or `invalid` (with a valid decision
    /// file); empty once answered or closed.
    pub blocked_tasks: Vec<String>,
    /// Required questions without an answer: 0 with an active answer, every required question otherwise.
    pub unanswered_required: Option<u32>,
    pub active_version: Option<u32>,
    /// Every answer version, ascending.
    pub answers: Vec<AnswerState>,
    pub proposal: Option<ProposalState>,
    pub closure: Option<ClosureState>,
    /// Claude's used mark (§6a, T-INV-50).
    pub used: Option<UsedState>,
    /// The decision is in `archive/` (only [`super::archive::derive_all`] sets it): read-only.
    pub archived: bool,
    /// Every valid decision listing this one in `supersedes`, and a valid closure's `superseded_by`; sorted.
    pub superseded_by: Vec<String>,
    pub supersedes: Vec<String>,
    pub related: Vec<String>,
    /// Valid decisions listing this one in `related`; sorted.
    pub referenced_by: Vec<String>,
    /// Why the decision is `invalid` (empty otherwise).
    pub reasons: Vec<Reason>,
    pub warnings: Vec<Warning>,
    /// A pending decision whose hash differs from the one first seen (ADR-0009, AC-M6-11).
    pub edited_after_seen: bool,
    /// When this Kodare first saw the decision (from the cache), if it did.
    pub first_seen: Option<String>,
    /// The time of the newest event: creation, the active answer, the closure or a superseding decision.
    pub last_event_at: Option<String>,
    /// The validated decision (file spelling, D-172).
    pub decision: Option<Decision>,
}

/// Why a decision is `invalid` (§8), with every file involved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reason {
    pub code: ReasonCode,
    pub files: Vec<String>,
}

/// The kinds of [`Reason`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasonCode {
    /// The decision file is invalid, not a regular file, or unreadable (its file's problems say why).
    DecisionFile,
    /// The ID is claimed by more than one decision file (`id` inside a file naming another decision).
    DuplicateId,
    /// Answer, proposal or closure files without a decision file.
    NoDecision,
    /// Version 1 exists but is invalid, so no version is active.
    InvalidAnswer,
    /// Only versions ≥ 2 exist: no version 1, no active version.
    OrphanVersions,
    /// An answer's `decision_sha256` is not the decision file's hash: the decision was edited after answering
    /// (AC-M6-06).
    DecisionEdited,
    /// Files in the folder for a decision that is in `archive/` (§6a): they have no effect on it.
    Archived,
}

/// Not an error: shown with the decision (§4.6, §6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub code: WarningCode,
    /// The decision ID that does not exist.
    pub id: String,
}

/// The kinds of [`Warning`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WarningCode {
    /// `supersedes` names a decision without a decision file.
    UnknownSupersedes,
    /// `related` names a decision without a decision file.
    UnknownRelated,
    /// A valid closure's `superseded_by` names a decision without a decision file.
    UnknownSupersededBy,
}

/// An answer version's place (§5.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VersionStatus {
    Active,
    Replaced,
    Invalid,
}

/// One answer version of a decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerState {
    pub version: u32,
    pub file: String,
    pub sha256: Option<String>,
    pub state: VersionStatus,
    pub answered_by: Option<AnsweredBy>,
    pub answered_at: Option<String>,
    /// The file's problems, the chain's reason (`gap`, `chain_broken`, `replaces_mismatch`) among them.
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    pub answer: Option<Answer>,
}

/// A proposal's status (§8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalStatus {
    /// The decision is pending: shown as "Claude proposes …" (counting down or as a suggestion is UI state).
    Open,
    /// Version 1 (active or replaced) is `claude_auto` with this proposal's hash.
    Accepted,
    /// The decision was answered by the user, closed, superseded — or is invalid (never committed).
    NotUsed,
    Invalid,
}

/// A decision's proposal file.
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

/// A decision's used mark (§6a, T-INV-50): valid, and whether it names the active answer version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsedState {
    pub file: String,
    pub sha256: Option<String>,
    /// Valid and naming the active answer version: Claude has acted on the answer that counts, so the decision may
    /// be archived. A mark naming an earlier version (corrected since) is not current.
    pub current: bool,
    /// The answer version `answer_sha256` names, when it names one of this decision's valid versions.
    pub answer_version: Option<u32>,
    pub problems: Vec<Problem>,
    pub reasons: Vec<FileReason>,
    pub used: Option<UsedMark>,
}

/// A decision's closure file: applied, or invalid without effect (§6).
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

/// One entry of the folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileState {
    /// The name (lossy for a name that is not UTF-8).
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

/// A protocol file's kind, as named.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKindName {
    Decision,
    Answer,
    Closed,
    Proposed,
    Used,
}

/// A file's status (§8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileStatus {
    /// A valid decision file (the decision's own status may still be `invalid` because of its answers).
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
    /// An answer, proposal or closure without a decision file (shown invalid).
    Orphan,
    /// Failing validation and younger than [`INCOMPLETE_WINDOW`]: being written.
    Incomplete,
    /// Not a protocol file.
    Ignored,
}

/// Why a file is invalid besides (or instead of) its own problems.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileReason {
    /// Not a regular file (a directory, FIFO, device, or a link to one).
    NotRegular,
    /// Could not be read (see `detail`).
    Unreadable,
    /// There is no decision file for its ID.
    NoDecision,
    /// Its decision file is invalid, so it cannot be checked.
    DecisionInvalid,
    /// Its decision file is being written; checked once that is complete.
    DecisionIncomplete,
    /// A decision file whose ID is claimed twice.
    DuplicateId,
    /// Its decision is in `archive/` (§6a): the file has no effect.
    Archived,
}

// ---- The derivation ---------------------------------------------------------------------------------------------

/// A protocol file as read: its bytes, their hash, whether it is young (could still be being written).
struct Slot {
    name: String,
    read: Result<(Vec<u8>, String, bool), ReadError>,
    /// For a young file: how long until it is no longer young.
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

/// How long a file of `mtime` stays young at `now`; `None` when it is not young.
fn young_left(mtime: SystemTime, now: SystemTime) -> Option<Duration> {
    match now.duration_since(mtime) {
        Ok(age) => INCOMPLETE_WINDOW.checked_sub(age).filter(|d| !d.is_zero()),
        // In the future (clock skew, a copy keeping its time): young only within the window, for a full window.
        Err(e) => (e.duration() < INCOMPLETE_WINDOW).then_some(INCOMPLETE_WINDOW),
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

/// The outcome of validating one dependent file.
enum Checked<T> {
    Ok(T),
    Invalid(Vec<Problem>, Vec<FileReason>),
    Incomplete,
}

/// The state of the folder from what [`read_folder`] read, at `now` (for `incomplete`), with the first-seen cache,
/// without an archive.
pub fn derive_entries(entries: Vec<RawEntry>, now: SystemTime, seen: Option<&SeenCache>) -> Inbox {
    derive_entries_in(entries, now, seen, &BTreeSet::new())
}

/// [`derive_entries`] for a folder whose `archive/` holds the decisions `archived` (§6a): their IDs exist for
/// references, and the folder's own files for them are `invalid` (`archived`).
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
        // The protocol's own files, and the exclusive create's in-flight temporary files (T-M6-03).
        if entry.is_dir && (name == SCHEMA_DIR || name == super::archive::ARCHIVE_DIR)
            || !entry.is_dir && (name == README || super::create::is_temp_name(&name))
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

    // Decision files first: which exist, which are valid, which IDs are claimed by another file.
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
    // Duplicates: a claimed ID that has its own decision file; every file involved.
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

    // Files for an archived decision: no effect, shown (§6a).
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
        let blocking = |s: &DecisionState| s.priority != Some(Priority::Blocking);
        (blocking(a), instant_of(&a.created_at), &a.id).cmp(&(
            blocking(b),
            instant_of(&b.created_at),
            &b.id,
        ))
    });
    // Newest first; decisions without a time (invalid files) last, by ID.
    history.sort_by(|a, b| {
        let key = |s: &DecisionState| std::cmp::Reverse(instant_of(&s.last_event_at));
        key(a).cmp(&key(b)).then_with(|| a.id.cmp(&b.id))
    });

    // An incomplete file is derived again once it is no longer young (+1 ms: past the window, not on it).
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

/// Per-decision context of a valid decision file.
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

        // The proposal first: a `claude_auto` answer is checked against it.
        let proposal = self.g.proposed.as_ref().map(|slot| {
            let checked = check(slot, |name, bytes| validate_proposal(name, bytes, d, sha));
            (slot, checked)
        });
        let valid_proposal = proposal.as_ref().and_then(|(slot, c)| match c {
            Checked::Ok(p) => Some((p, slot.sha().unwrap_or_default())),
            _ => None,
        });

        // Answers, then the chain over those that take part (not incomplete).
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

        // The closure: applied when valid, no effect otherwise.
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

        // Why invalid (§8).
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

        // The proposal's status (§8).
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

        // The used mark (§6a): current when it names the active answer version.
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

        // The decision's own summary.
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

        // The newest event.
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

/// Validates the decision file of `slot`; the file's state.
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

/// Validates a dependent file of a valid decision with `validate`.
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

/// The `id` a decision file claims inside, if it parses and names a decision.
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
        _ => code.as_str().to_owned(),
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

// ---- Times ------------------------------------------------------------------------------------------------------

fn instant_of(t: &Option<String>) -> Option<i128> {
    t.as_deref().and_then(instant)
}

/// Nanoseconds since the Unix epoch of an RFC 3339 time as the validator accepts it (`validate::is_time`); `None`
/// for anything else.
pub fn instant(s: &str) -> Option<i128> {
    if !super::validate::is_time(s) {
        return None;
    }
    let b = s.as_bytes();
    let num = |i: usize, n: usize| -> i64 {
        b[i..i + n]
            .iter()
            .fold(0i64, |a, &c| a * 10 + i64::from(c - b'0'))
    };
    let days = days_from_civil(num(0, 4), num(5, 2), num(8, 2));
    let secs = days * 86_400 + num(11, 2) * 3600 + num(14, 2) * 60 + num(17, 2);
    let mut i = 19;
    let mut nanos: i128 = 0;
    if b[i] == b'.' {
        let digits: Vec<u8> = b[i + 1..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .copied()
            .collect();
        for k in 0..9 {
            nanos = nanos * 10 + i128::from(digits.get(k).map_or(0, |c| c - b'0'));
        }
        i += 1 + digits.len();
    }
    let offset = match b[i] {
        b'Z' => 0,
        sign => {
            let o = num(i + 1, 2) * 3600 + num(i + 4, 2) * 60;
            if sign == b'-' {
                -o
            } else {
                o
            }
        }
    };
    Some(i128::from(secs - offset) * 1_000_000_000 + nanos)
}

/// Days since 1970-01-01 of a proleptic Gregorian date (H. Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `now` as RFC 3339 in UTC with whole seconds (`2026-11-28T14:05:00Z`).
pub fn rfc3339_utc(t: SystemTime) -> String {
    let secs = t
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Inverse of days_from_civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_round_trip_and_order() {
        assert_eq!(instant("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            instant("2026-11-28T14:05:00+01:00"),
            instant("2026-11-28T13:05:00Z")
        );
        assert_eq!(
            instant("2026-11-28T16:10:00.5-05:30").unwrap() % 1_000_000_000,
            500_000_000
        );
        assert!(instant("2026-11-28T14:05:00").is_none());
        for secs in [0u64, 951_782_400, 1_764_338_700, 4_102_444_800] {
            let t = UNIX_EPOCH + Duration::from_secs(secs);
            let s = rfc3339_utc(t);
            assert_eq!(instant(&s), Some(i128::from(secs) * 1_000_000_000), "{s}");
        }
        assert_eq!(
            rfc3339_utc(UNIX_EPOCH + Duration::from_secs(951_782_400)),
            "2000-02-29T00:00:00Z"
        );
    }

    #[test]
    fn young_files() {
        let now = UNIX_EPOCH + Duration::from_secs(1_000_000);
        assert_eq!(
            young_left(now - Duration::from_millis(1500), now),
            Some(Duration::from_millis(500))
        );
        assert_eq!(young_left(now - Duration::from_secs(2), now), None);
        assert_eq!(
            young_left(now + Duration::from_secs(1), now),
            Some(INCOMPLETE_WINDOW)
        );
        assert_eq!(young_left(now + Duration::from_secs(3600), now), None);
    }
}
