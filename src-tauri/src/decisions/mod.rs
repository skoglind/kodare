//! The decisions state of each open project, kept current from the filesystem and pushed to the frontend (T-M6-06,
//! REQ-DEC-08, -10, -13, -14, -18; AC-M6-10, AC-M6-11).
//!
//! - Per project a worker thread derives the AI workspace's `decisions/` folder with
//!   [`kodare_core::decisions::status::derive`] and the first-seen cache ([`seen`]: loaded, then `record` + `save`,
//!   the app only). It runs at project open, [`DEBOUNCE`] after the last change the permanent watch reports
//!   ([`crate::fs::watch::WatchCore::on_decisions`], T-DEC-06: the hook only wakes the worker) — at most
//!   [`MAX_DELAY`] after the first one of a burst — and again when the derivation saw a file being written
//!   (`recheckAfterMs`, AC-M6-10). The AI workspace moving or becoming unreadable wakes it too (the watch reports a
//!   relocated folder as `folder: true`). Anything else that changed the folder (an answer, T-M6-04) calls
//!   [`DecisionsCore::refresh_now`].
//! - The app's joins (not in the core derivation): provenance per answer version
//!   ([`activity::Activity::answer_records`] once per derivation, [`activity::provenance`] per version by the parsed
//!   bytes' SHA-256, D-159), the `context.files` paths that do not exist in the project root (§4.6's warning), and
//!   the answer versions this machine recorded for the current decision file that are gone or changed
//!   ([`RecordedAnswer`], T-M6-08, F-M6-04).
//! - The frontend gets a [`DecisionsUpdate`] over the channel of `decisions_listen` whenever anything derived changed
//!   (its [`DecisionsSummary::revision`] then grows), the summary from `decisions_list`, one decision in full from
//!   `decision_show`. Untrusted file content travels as plain strings; nothing is rendered here (REQ-DEC-17).
//! - The archive (T-INV-50, decision protocol §6a): after a derivation the project's [`Archiver`] (the app's:
//!   [`app_archiver`], Kodare's write gate and `decisions.archiveAfterDays`) moves the settled decisions that are
//!   due into `decisions/archive/` ([`kodare_core::decisions::archive::archive`]) and the folder is derived again;
//!   the worker wakes again when the next one is due by age (at most [`ARCHIVE_RECHECK`] later). History reads the
//!   archive on request ([`DecisionsCore::archived`], `decisions_archived`); `decision_show` falls back to it.
//! - [`Unavailable`] when the AI workspace cannot be read, `decisions/` is missing (the widget offers "Initialize
//!   structure", T-M7-02) or cannot be listed.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kodare_core::decisions::archive::{self, ArchiveReport};
use kodare_core::decisions::model::{is_decision_id, AnsweredBy, Category, Priority};
use kodare_core::decisions::seen;
use kodare_core::decisions::status::{
    self, DecisionState, FileState, FileStatus, Inbox, ProposalStatus, ReasonCode, Status,
    VersionStatus, Was,
};
use serde::Serialize;
use tauri::ipc::{Channel, IpcResponse};

use crate::activity::{self, Activity, Provenance};
use crate::error::{AppError, AppResult};
use crate::fs::guard;
use crate::fs::watch::{DecisionsChange, DecisionsHook, Watches, DECISIONS_DIR};
use crate::project::registry::Registry;

/// Answers, corrections, auto-mode commits and the auto level (T-M6-04).
pub mod answer;
pub mod notify;

/// Derive this long after the last reported change (D-176: one update for an agent writing several files, well
/// within AC-M6-10's 2 s).
pub const DEBOUNCE: Duration = Duration::from_millis(300);
/// ... but no later than this after the first change of a burst, so a steady stream of writes still updates.
pub const MAX_DELAY: Duration = Duration::from_secs(1);
/// Added to `recheckAfterMs`, so the file is no longer young when it is read again.
const RECHECK_MARGIN: Duration = Duration::from_millis(50);
/// The longest wait before the worker looks again for decisions due for the archive by age (a changed setting, a
/// day passing).
pub const ARCHIVE_RECHECK: Duration = Duration::from_secs(6 * 3600);

/// One archive pass for a project after a derivation (T-INV-50): given the folder's state and the time, it moves
/// what is due (or does nothing) and says what it did and when the next decision is due by age.
pub type Archiver = Arc<dyn Fn(&Inbox, SystemTime) -> ArchivePass + Send + Sync>;

/// What an [`Archiver`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArchivePass {
    /// What was moved, finished or not moved; `None` when no pass ran (nothing due, archiving off, the gate refused).
    pub report: Option<ArchiveReport>,
    /// When the next decision is due by age.
    pub next_due: Option<Duration>,
}

/// The app's archiver for project `root` (canonical) with `project_id`: `decisions.archiveAfterDays` from the
/// global settings, and the pass through Kodare's write gate ([`kodare_core::decisions::gate::gate`]) only when
/// something is due or an interrupted move is left. A refused gate (another project's lock, a folder that is not
/// writable) moves nothing.
pub fn app_archiver(root: PathBuf, project_id: uuid::Uuid) -> Archiver {
    Arc::new(move |inbox: &Inbox, now: SystemTime| {
        let config = crate::paths::config_dir();
        let days = config
            .as_deref()
            .map_or(kodare_core::settings::ARCHIVE_DAYS_DEFAULT, |dir| {
                let mut notices = Vec::new();
                kodare_core::settings::load_global(
                    &kodare_core::settings::global_settings_path(dir),
                    &mut notices,
                )
                .decisions
                .archive_after_days
            });
        let next_due = archive::next_due(inbox, now, days);
        let leftovers = inbox
            .files
            .iter()
            .any(|f| f.reasons.contains(&status::FileReason::Archived));
        if archive::candidates(inbox, now, days).is_empty() && !leftovers {
            return ArchivePass {
                report: None,
                next_due,
            };
        }
        let home = crate::aiws::resolve::home();
        let status =
            crate::aiws::resolve_at(&root, &project_id, config.as_deref(), home.as_deref());
        let report = kodare_core::decisions::gate::gate(&status, &project_id, &root)
            .ok()
            .and_then(|w| match archive::archive(&w, now, days) {
                Ok(r) => Some(r),
                Err(e) => {
                    crate::diag_warn!("decisions", "kodare: archiving decisions failed: {e}");
                    None
                }
            });
        if let Some(r) = &report {
            for (id, why) in &r.failed {
                crate::diag_warn!("decisions", "kodare: {id} was not archived: {why}");
            }
        }
        ArchivePass { report, next_due }
    })
}

// ---- Where a project's decisions are ----------------------------------------------------------------------------

/// Where project's decisions folder is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// The AI workspace folder (canonical; `decisions/` is looked for in it) and the project root (`.kodare/`,
    /// `context.files`).
    Ready {
        aiws: PathBuf,
        project_root: PathBuf,
    },
    Unavailable(Unavailable),
}

/// Asked before every derivation: where the project's decisions folder is now.
pub type Locator = Arc<dyn Fn() -> Place + Send + Sync>;

/// Why there is no decisions state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unavailable {
    pub reason: UnavailableReason,
    /// The sentence to show, when there is more to say than the reason.
    pub detail: Option<String>,
}

/// The kinds of [`Unavailable`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UnavailableReason {
    /// The AI workspace cannot be read (any state but `ok` and `notWritable`; `aiws_status` says which).
    AiWorkspace,
    /// The AI workspace has no `decisions/` folder: "Initialize structure" (T-M7-02).
    NoFolder,
    /// `decisions/` exists but cannot be listed (not a folder, a link leaving the AI workspace, no permission).
    Unreadable,
}

impl Unavailable {
    fn new(reason: UnavailableReason, detail: Option<String>) -> Self {
        Self { reason, detail }
    }
}

/// The app's locator for project `root` (canonical) with `project_id`: its AI workspace as `aiws::context` resolves
/// it (readable states `ok` and `notWritable`), canonical through the path guard.
pub fn app_locator(root: PathBuf, project_id: uuid::Uuid) -> Locator {
    Arc::new(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        let Some(base) = ctx.base else {
            return Place::Unavailable(Unavailable::new(UnavailableReason::AiWorkspace, None));
        };
        let aiws = if base.rel.as_os_str().is_empty() {
            Ok(base.root.clone())
        } else {
            guard::resolve_in_root(&base.root, &base.rel)
        };
        match aiws {
            Ok(aiws) => Place::Ready {
                aiws,
                project_root: root.clone(),
            },
            Err(e) => Place::Unavailable(Unavailable::new(
                UnavailableReason::AiWorkspace,
                Some(e.to_string()),
            )),
        }
    })
}

// ---- What the frontend gets -------------------------------------------------------------------------------------

/// The counts for badges.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionCounts {
    pub pending: u32,
    /// Pending decisions of priority `blocking` (D-164).
    pub blocking: u32,
    pub answered: u32,
    pub superseded: u32,
    pub withdrawn: u32,
    pub invalid: u32,
    /// Files being written (younger than 2 s and not valid yet): not reported invalid (AC-M6-10).
    pub incomplete: u32,
    /// Decisions in `decisions/archive/` (T-INV-50): listed by `decisions_archived`, not in `entries`.
    pub archived: u32,
}

/// One decision in the list: no question bodies (those come with `decision_show`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionEntry {
    pub id: String,
    pub status: Status,
    pub was: Option<Was>,
    /// SHA-256 of the decision file (changes with every edit).
    pub sha256: Option<String>,
    pub title: Option<String>,
    pub category: Option<Category>,
    pub priority: Option<Priority>,
    pub created_at: Option<String>,
    pub requires_human: bool,
    pub blocked_tasks: Vec<String>,
    pub unanswered_required: Option<u32>,
    pub active_version: Option<u32>,
    /// How many answer versions there are (valid or not).
    pub versions: u32,
    /// The active version's `answered_by` (a claim; never shown as provenance).
    pub answered_by: Option<AnsweredBy>,
    /// The active version's provenance on this machine (D-159).
    pub provenance: Option<Provenance>,
    pub proposal: Option<ProposalStatus>,
    pub edited_after_seen: bool,
    pub first_seen: Option<String>,
    pub last_event_at: Option<String>,
    /// Why it is `invalid` (empty otherwise).
    pub reasons: Vec<ReasonCode>,
    /// Warnings: unknown references and `context.files` paths missing in the project.
    pub warnings: u32,
    /// Answer versions saved in Kodare for this decision file that are missing or changed ([`RecordedAnswer`]).
    pub recorded_answers_lost: u32,
    /// Claude marked it used on its active answer (`kodare-decision used`, T-INV-50).
    pub used: bool,
    /// In `decisions/archive/` (T-INV-50): read-only, from `decisions_archived`.
    pub archived: bool,
}

/// A project's decisions as a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionsSummary {
    /// Grows by one with every change of anything derived (also of what only `decision_show` shows).
    pub revision: u64,
    /// Set when there is no state; the counts are zero and the list empty then.
    pub unavailable: Option<Unavailable>,
    pub counts: DecisionCounts,
    /// Pending first (blocking, then oldest), then the rest newest event first.
    pub entries: Vec<DecisionEntry>,
}

/// What `decisions_listen`'s channel carries: project `id`'s (the session id `project_open` returned) new summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionsUpdate {
    pub id: String,
    pub summary: DecisionsSummary,
}

/// Where an answer version came from (D-159), joined by the bytes' hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerProvenance {
    pub version: u32,
    pub provenance: Provenance,
    /// When this machine recorded the answer (RFC 3339, UTC), for `kodare`.
    pub recorded_at: Option<String>,
}

/// An answer version this machine recorded (provenance `kodare`, `answers.jsonl`) for the decision file as it is now
/// (the record's `decisionSha256` equals its hash) whose file is gone or no longer holds the recorded bytes (T-M6-08,
/// F-M6-04): an agent deleted or rewrote it, so an earlier answer may be active again. Shown as a warning; the files
/// stay the source of truth.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedAnswer {
    pub version: u32,
    /// The answer file's name as recorded.
    pub file: String,
    /// When this machine recorded it (RFC 3339, UTC; the latest record of the version).
    pub recorded_at: String,
    /// The file is there with other bytes (false: it is gone).
    pub changed: bool,
}

/// One decision in full (`decision_show`): the derived state, provenance per answer version, the `context.files`
/// missing in the project, and the folder's files of this decision. `sha256` is passed back when answering.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionDetail {
    pub revision: u64,
    #[serde(flatten)]
    pub state: DecisionState,
    /// One per entry of `answers`, in the same order.
    pub provenance: Vec<AnswerProvenance>,
    /// `context.files` paths that do not exist in the project root (or lead out of it): a warning (§4.6).
    pub missing_files: Vec<String>,
    /// Answer versions saved in Kodare that are missing or changed, ascending (T-M6-08, F-M6-04).
    pub recorded_answers_lost: Vec<RecordedAnswer>,
    pub files: Vec<FileState>,
}

// ---- The derivation ---------------------------------------------------------------------------------------------

/// Everything derived from the folder; compared whole to decide whether anything changed.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Derived {
    unavailable: Option<Unavailable>,
    inbox: Option<Inbox>,
    provenance: HashMap<String, Vec<AnswerProvenance>>,
    missing: HashMap<String, Vec<String>>,
    lost: HashMap<String, Vec<RecordedAnswer>>,
}

impl Derived {
    fn unavailable(reason: UnavailableReason, detail: Option<String>) -> Self {
        Self {
            unavailable: Some(Unavailable::new(reason, detail)),
            inbox: None,
            provenance: HashMap::new(),
            missing: HashMap::new(),
            lost: HashMap::new(),
        }
    }
}

fn derive(place: Place, activity: &Activity, now: SystemTime) -> Derived {
    let (aiws, root) = match place {
        Place::Ready { aiws, project_root } => (aiws, project_root),
        Place::Unavailable(u) => return Derived::unavailable(u.reason, u.detail),
    };
    let dir = aiws.join(DECISIONS_DIR);
    match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Derived::unavailable(UnavailableReason::NoFolder, None)
        }
        Err(e) => return Derived::unavailable(UnavailableReason::Unreadable, Some(e.to_string())),
        Ok(_) => {}
    }
    let mut cache = seen::load(&root);
    let mut inbox = match status::derive(&aiws, Path::new(DECISIONS_DIR), now, Some(&cache)) {
        Ok(inbox) => inbox,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Derived::unavailable(UnavailableReason::NoFolder, None)
        }
        Err(e) => {
            let detail = if crate::fs::beneath::is_escape(&e) {
                "decisions/ is a link leading out of the AI workspace; it is not followed"
                    .to_owned()
            } else {
                format!("decisions/ cannot be read: {e}")
            };
            return Derived::unavailable(UnavailableReason::Unreadable, Some(detail));
        }
    };
    if cache.record(&inbox, now) {
        if let Err(e) = seen::save(&root, &cache) {
            crate::diag_warn!(
                "decisions",
                "kodare: the decisions first-seen cache was not saved: {e}"
            );
        }
        // Decisions seen for the first time now show it at once (a later derivation reads it from the cache).
        for d in inbox.pending.iter_mut().chain(inbox.history.iter_mut()) {
            if d.decision.is_some() && d.first_seen.is_none() {
                d.first_seen = cache.get(&d.id).map(|s| s.first_seen.clone());
            }
        }
    }

    Derived::of(inbox, &root, activity)
}

/// The folder and its archive together (History, T-INV-50): an archived decision is marked `archived`.
fn derive_archive(place: Place, activity: &Activity, now: SystemTime) -> AppResult<Derived> {
    let (aiws, root) = match place {
        Place::Ready { aiws, project_root } => (aiws, project_root),
        Place::Unavailable(u) => return Err(AppError::Unavailable(unavailable_sentence(Some(&u)))),
    };
    let cache = seen::load(&root);
    let inbox = archive::derive_all(&aiws, Path::new(DECISIONS_DIR), now, Some(&cache))
        .map_err(|e| AppError::Unavailable(format!("decisions/ cannot be read: {e}")))?;
    Ok(Derived::of(inbox, &root, activity))
}

impl Derived {
    /// The app's joins over `inbox` for the project at `root`: provenance, missing `context.files`, lost answers.
    fn of(inbox: Inbox, root: &Path, activity: &Activity) -> Derived {
        let records = activity.answer_records(root);
        let mut provenance = HashMap::new();
        let mut missing = HashMap::new();
        let mut lost = HashMap::new();
        for d in inbox.decisions() {
            let gone = lost_answers(d, &records);
            if !gone.is_empty() {
                lost.insert(d.id.clone(), gone);
            }
            if !d.answers.is_empty() {
                let versions = d
                    .answers
                    .iter()
                    .map(|a| {
                        let sha = a.sha256.as_deref().unwrap_or_default();
                        let record = records.get(&sha.to_ascii_lowercase());
                        AnswerProvenance {
                            version: a.version,
                            provenance: if sha.is_empty() {
                                Provenance::External
                            } else {
                                activity::provenance(&records, sha)
                            },
                            recorded_at: record.map(|r| rfc3339_ms(r.ts)),
                        }
                    })
                    .collect();
                provenance.insert(d.id.clone(), versions);
            }
            if let Some(decision) = &d.decision {
                let mut paths: Vec<String> = decision
                    .context
                    .files
                    .iter()
                    .filter(|f| guard::resolve_in_root(root, Path::new(&f.path)).is_err())
                    .map(|f| f.path.clone())
                    .collect();
                paths.dedup();
                if !paths.is_empty() {
                    missing.insert(d.id.clone(), paths);
                }
            }
        }
        Derived {
            unavailable: None,
            inbox: Some(inbox),
            provenance,
            missing,
            lost,
        }
    }
}

/// The answer versions of `d` recorded on this machine for its current decision file that are gone or changed: per
/// version, none of its records (the same version can be recorded again after a loss) matches the file there now.
fn lost_answers(
    d: &DecisionState,
    records: &HashMap<String, activity::AnsweredRecord>,
) -> Vec<RecordedAnswer> {
    let Some(decision_sha) = d.sha256.as_deref() else {
        return Vec::new();
    };
    let mut by_version: HashMap<u32, Vec<&activity::AnsweredRecord>> = HashMap::new();
    for r in records.values() {
        if r.data.decision_id == d.id && r.data.decision_sha256.eq_ignore_ascii_case(decision_sha) {
            by_version.entry(r.data.answer_version).or_default().push(r);
        }
    }
    let mut out: Vec<RecordedAnswer> = by_version
        .into_iter()
        .filter_map(|(version, recs)| {
            let present = d.answers.iter().find(|a| a.version == version);
            let present_sha = present.and_then(|a| a.sha256.as_deref());
            if recs
                .iter()
                .any(|r| present_sha.is_some_and(|s| s.eq_ignore_ascii_case(&r.data.answer_sha256)))
            {
                return None;
            }
            let latest = recs.iter().max_by_key(|r| r.ts)?;
            Some(RecordedAnswer {
                version,
                file: latest.data.answer_file.clone(),
                recorded_at: rfc3339_ms(latest.ts),
                changed: present.is_some(),
            })
        })
        .collect();
    out.sort_by_key(|a| a.version);
    out
}

fn rfc3339_ms(ms: i64) -> String {
    status::rfc3339_utc(UNIX_EPOCH + Duration::from_millis(u64::try_from(ms).unwrap_or(0)))
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn summary_of(derived: &Derived, revision: u64) -> DecisionsSummary {
    let mut counts = DecisionCounts::default();
    let mut entries = Vec::new();
    if let Some(inbox) = &derived.inbox {
        counts.pending = count(inbox.pending.len());
        counts.blocking = count(
            inbox
                .pending
                .iter()
                .filter(|d| d.priority == Some(Priority::Blocking))
                .count(),
        );
        for d in &inbox.history {
            match d.status {
                Status::Answered => counts.answered += 1,
                Status::Superseded => counts.superseded += 1,
                Status::Withdrawn => counts.withdrawn += 1,
                Status::Invalid => counts.invalid += 1,
                Status::Pending => counts.pending += 1,
            }
        }
        counts.archived = count(inbox.archived.len());
        counts.incomplete = count(
            inbox
                .files
                .iter()
                .filter(|f| f.status == FileStatus::Incomplete)
                .count(),
        );
        entries = inbox.decisions().map(|d| entry_of(d, derived)).collect();
    }
    DecisionsSummary {
        revision,
        unavailable: derived.unavailable.clone(),
        counts,
        entries,
    }
}

fn entry_of(d: &DecisionState, derived: &Derived) -> DecisionEntry {
    let active = d
        .answers
        .iter()
        .position(|a| a.state == VersionStatus::Active);
    let provenance = active.and_then(|i| {
        derived
            .provenance
            .get(&d.id)
            .and_then(|p| p.get(i))
            .map(|p| p.provenance)
    });
    let missing = derived.missing.get(&d.id).map_or(0, Vec::len);
    DecisionEntry {
        id: d.id.clone(),
        status: d.status,
        was: d.was,
        sha256: d.sha256.clone(),
        title: d.title.clone(),
        category: d.category,
        priority: d.priority,
        created_at: d.created_at.clone(),
        requires_human: d.requires_human,
        blocked_tasks: d.blocked_tasks.clone(),
        unanswered_required: d.unanswered_required,
        active_version: d.active_version,
        versions: count(d.answers.len()),
        answered_by: active.and_then(|i| d.answers[i].answered_by),
        provenance,
        proposal: d.proposal.as_ref().map(|p| p.state),
        edited_after_seen: d.edited_after_seen,
        first_seen: d.first_seen.clone(),
        last_event_at: d.last_event_at.clone(),
        reasons: d.reasons.iter().map(|r| r.code).collect(),
        warnings: count(d.warnings.len() + missing),
        recorded_answers_lost: count(derived.lost.get(&d.id).map_or(0, Vec::len)),
        used: d.used.as_ref().is_some_and(|u| u.current),
        archived: d.archived,
    }
}

// ---- Per project ------------------------------------------------------------------------------------------------

/// When the worker derives next.
#[derive(Default)]
struct Sched {
    /// The first change of the current burst.
    first: Option<Instant>,
    due: Option<Instant>,
    closed: bool,
}

/// The latest derivation.
struct Latest {
    derived: Derived,
    summary: DecisionsSummary,
}

struct Project {
    id: String,
    locate: Mutex<Locator>,
    sched: Mutex<Sched>,
    wake: Condvar,
    latest: Mutex<Option<Latest>>,
    /// One derivation at a time (the worker, a list before the first one, `refresh_now`): revisions in order, one
    /// writer of the first-seen cache.
    deriving: Mutex<()>,
    /// When this process first derived each open proposal, by (decision ID, proposal SHA-256): the earliest the
    /// frontend can have shown it, so the earliest its countdown can have started (F-M6-01, §7.3). Only open
    /// proposals of the latest derivation are kept.
    proposals: Mutex<HashMap<(String, String), Instant>>,
    /// The archive pass after each derivation (T-INV-50); none: nothing is archived (tests, a project without it).
    archiver: Mutex<Option<Archiver>>,
    /// The AI workspace folder of the latest derivation that had an inbox: decisions created or closed are recorded in
    /// the Activity only between two derivations of the same folder (T-INV-54; a first one is the baseline).
    observed: Mutex<Option<PathBuf>>,
}

impl Project {
    /// A change: derive [`DEBOUNCE`] after the last one, at most [`MAX_DELAY`] after the first.
    fn poke(&self) {
        let mut s = lock(&self.sched);
        let now = Instant::now();
        let first = *s.first.get_or_insert(now);
        s.due = Some((now + DEBOUNCE).min(first + MAX_DELAY));
        self.wake.notify_all();
    }

    /// Derive at `at` (or earlier, when already due earlier).
    fn schedule_at(&self, at: Instant) {
        let mut s = lock(&self.sched);
        if s.due.is_none_or(|d| at < d) {
            s.due = Some(at);
        }
        self.wake.notify_all();
    }

    fn close(&self) {
        lock(&self.sched).closed = true;
        self.wake.notify_all();
    }

    fn closed(&self) -> bool {
        lock(&self.sched).closed
    }

    /// Waits until a derivation is due; false once the project closed.
    fn wait_due(&self) -> bool {
        let mut s = lock(&self.sched);
        loop {
            if s.closed {
                return false;
            }
            match s.due {
                None => s = self.wake.wait(s).unwrap_or_else(|e| e.into_inner()),
                Some(due) => {
                    let now = Instant::now();
                    if now >= due {
                        s.due = None;
                        s.first = None;
                        return true;
                    }
                    s = self
                        .wake
                        .wait_timeout(s, due - now)
                        .unwrap_or_else(|e| e.into_inner())
                        .0;
                }
            }
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keeps the first-derived time of every open proposal in `derived` (before the update is sent, so before the
/// frontend can show it) and forgets the others.
fn note_proposals(project: &Project, derived: &Derived, now: Instant) {
    let open: Vec<(String, String)> = derived
        .inbox
        .iter()
        .flat_map(Inbox::decisions)
        .filter_map(|d| {
            let p = d.proposal.as_ref()?;
            let sha = p.sha256.clone()?;
            (p.state == ProposalStatus::Open).then(|| (d.id.clone(), sha))
        })
        .collect();
    let mut seen = lock(&project.proposals);
    seen.retain(|k, _| open.contains(k));
    for k in open {
        seen.entry(k).or_insert(now);
    }
}

type Sink = Box<dyn Fn(DecisionsUpdate) + Send + Sync>;

struct Shared {
    projects: Mutex<HashMap<String, Arc<Project>>>,
    activity: Activity,
    sink: Sink,
}

impl Shared {
    /// Derives `project` now; stores and sends the result when anything changed. Returns the summary and when to
    /// derive again (a file was being written).
    fn run(&self, project: &Project) -> (DecisionsSummary, Option<Duration>) {
        let _one = lock(&project.deriving);
        let locate = Arc::clone(&lock(&project.locate));
        let place = locate();
        let at = match &place {
            Place::Ready { aiws, project_root } => Some((aiws.clone(), project_root.clone())),
            Place::Unavailable(_) => None,
        };
        let mut derived = derive(place, &self.activity, SystemTime::now());
        // The archive pass (T-INV-50): what it moved leaves the folder before the update is sent.
        let mut archive_due = None;
        let archiver = lock(&project.archiver).clone();
        if let (Some(archiver), Some(inbox)) = (archiver, derived.inbox.as_ref()) {
            let pass = archiver(inbox, SystemTime::now());
            archive_due = pass.next_due.map(|d| d.min(ARCHIVE_RECHECK));
            if pass.report.is_some_and(|r| r.changed()) {
                derived = derive(locate(), &self.activity, SystemTime::now());
            }
        }
        note_proposals(project, &derived, Instant::now());
        let recheck = derived
            .inbox
            .as_ref()
            .and_then(|i| i.recheck_after_ms)
            .map(Duration::from_millis);
        let recheck = match (recheck, archive_due) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let (summary, changed) = {
            let mut latest = lock(&project.latest);
            // Decisions created or closed since the previous derivation of the same folder (T-INV-54), recorded before
            // the update is sent, so the Activity the update makes the frontend read has them.
            let mut observed = lock(&project.observed);
            let prev = latest.as_ref().and_then(|l| l.derived.inbox.as_ref());
            if let (Some((aiws, root)), Some(prev), Some(now)) = (&at, prev, &derived.inbox) {
                if observed.as_ref() == Some(aiws) {
                    for event in activity::decision_events(prev, now) {
                        self.activity.record(root, &event);
                    }
                }
            }
            *observed = at.filter(|_| derived.inbox.is_some()).map(|(aiws, _)| aiws);
            drop(observed);
            match latest.as_ref() {
                Some(l) if l.derived == derived => (l.summary.clone(), false),
                previous => {
                    let revision = previous.map_or(1, |l| l.summary.revision + 1);
                    let summary = summary_of(&derived, revision);
                    *latest = Some(Latest {
                        derived,
                        summary: summary.clone(),
                    });
                    (summary, true)
                }
            }
        };
        if changed && !project.closed() {
            (self.sink)(DecisionsUpdate {
                id: project.id.clone(),
                summary: summary.clone(),
            });
        }
        (summary, recheck)
    }

    fn work(&self, project: &Project) {
        while project.wait_due() {
            let (_, recheck) = self.run(project);
            if let Some(after) = recheck {
                project.schedule_at(Instant::now() + after + RECHECK_MARGIN);
            }
        }
    }
}

/// The decisions state of every open project, without Tauri (tested on its own): updates go to `sink`.
pub struct DecisionsCore {
    shared: Arc<Shared>,
}

impl DecisionsCore {
    /// `activity` answers provenance; `sink` hears every update (from the workers' threads).
    pub fn new(activity: Activity, sink: impl Fn(DecisionsUpdate) + Send + Sync + 'static) -> Self {
        Self {
            shared: Arc::new(Shared {
                projects: Mutex::new(HashMap::new()),
                activity,
                sink: Box::new(sink),
            }),
        }
    }

    /// Starts keeping project `id`'s state (derived at once, in the background) with `locate`, or gives an open one
    /// the new locator and derives again. Returns the hook for the watch ([`Watches::on_decisions`]).
    pub fn open(&self, id: &str, locate: Locator) -> DecisionsHook {
        let mut projects = lock(&self.shared.projects);
        let project = match projects.get(id) {
            Some(p) => {
                *lock(&p.locate) = locate;
                Arc::clone(p)
            }
            None => {
                let p = Arc::new(Project {
                    id: id.to_owned(),
                    locate: Mutex::new(locate),
                    sched: Mutex::new(Sched::default()),
                    wake: Condvar::new(),
                    latest: Mutex::new(None),
                    deriving: Mutex::new(()),
                    proposals: Mutex::new(HashMap::new()),
                    archiver: Mutex::new(None),
                    observed: Mutex::new(None),
                });
                let (shared, worker) = (Arc::clone(&self.shared), Arc::clone(&p));
                let spawned = std::thread::Builder::new()
                    .name("kodare-decisions".into())
                    .spawn(move || shared.work(&worker));
                if let Err(e) = spawned {
                    // Without a worker the state is derived on request only (`decisions_list`, `refresh_now`).
                    crate::diag_warn!(
                        "decisions",
                        "kodare: the decisions worker did not start: {e}"
                    );
                }
                projects.insert(id.to_owned(), Arc::clone(&p));
                p
            }
        };
        drop(projects);
        project.schedule_at(Instant::now());
        let weak: Weak<Project> = Arc::downgrade(&project);
        Arc::new(move |_change: &DecisionsChange| {
            // Every kind of change (entries, the folder, a rescan) lists the whole folder again.
            if let Some(p) = weak.upgrade() {
                p.poke();
            }
        })
    }

    /// Gives open project `id` its archive pass (T-INV-50) and derives again. Nothing when it is not open.
    pub fn set_archiver(&self, id: &str, archiver: Archiver) {
        if let Some(p) = self.project(id) {
            *lock(&p.archiver) = Some(archiver);
            p.schedule_at(Instant::now());
        }
    }

    /// Stops keeping project `id`'s state; its worker ends.
    pub fn close(&self, id: &str) {
        if let Some(p) = lock(&self.shared.projects).remove(id) {
            p.close();
        }
    }

    /// Whether project `id`'s state is kept.
    pub fn is_open(&self, id: &str) -> bool {
        lock(&self.shared.projects).contains_key(id)
    }

    /// A change in project `id`'s decisions folder: derive after the debounce.
    pub fn changed(&self, id: &str) {
        if let Some(p) = self.project(id) {
            p.poke();
        }
    }

    fn project(&self, id: &str) -> Option<Arc<Project>> {
        lock(&self.shared.projects).get(id).cloned()
    }

    /// Project `id`'s summary: the latest derivation, or one made now when there is none yet. Blocks for a
    /// derivation: call it off the async runtime.
    pub fn summary(&self, id: &str) -> AppResult<DecisionsSummary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        if let Some(l) = lock(&project.latest).as_ref() {
            return Ok(l.summary.clone());
        }
        Ok(self.shared.run(&project).0)
    }

    /// Derives project `id` now (after the user's answer, T-M6-04), sends an update if anything changed and returns
    /// the summary. Blocks: call it off the async runtime.
    pub fn refresh_now(&self, id: &str) -> AppResult<DecisionsSummary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let (summary, recheck) = self.shared.run(&project);
        if let Some(after) = recheck {
            project.schedule_at(Instant::now() + after + RECHECK_MARGIN);
        }
        Ok(summary)
    }

    /// How long ago this process first derived the open proposal of decision `decision_id` whose file hashes to
    /// `proposal_sha256` in project `id` — at least as long as the frontend has shown it (F-M6-01). None when it is
    /// not an open proposal of the latest derivation (or the project is not open).
    pub fn proposal_shown_for(
        &self,
        id: &str,
        decision_id: &str,
        proposal_sha256: &str,
    ) -> Option<Duration> {
        let project = self.project(id)?;
        let seen = lock(&project.proposals);
        seen.get(&(decision_id.to_owned(), proposal_sha256.to_owned()))
            .map(Instant::elapsed)
    }

    /// Decision `decision_id` of project `id` in full, from the latest derivation (made now when there is none).
    pub fn show(&self, id: &str, decision_id: &str) -> AppResult<DecisionDetail> {
        if !is_decision_id(decision_id) {
            return Err(AppError::Invalid(format!(
                "\"{decision_id}\" is not a decision ID (DEC-NNNNNN)"
            )));
        }
        self.summary(id)?;
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let (revision, archived) = {
            let latest = lock(&project.latest);
            let Some(l) = latest.as_ref() else {
                return Err(AppError::UnknownProject);
            };
            let Some(inbox) = &l.derived.inbox else {
                let u = l.derived.unavailable.clone();
                return Err(AppError::Unavailable(unavailable_sentence(u.as_ref())));
            };
            if inbox.decision(decision_id).is_some() {
                return detail_of(&l.derived, l.summary.revision, decision_id);
            }
            (
                l.summary.revision,
                inbox.archived.iter().any(|a| a == decision_id),
            )
        };
        if !archived {
            return Err(AppError::NotFound(decision_id.to_owned()));
        }
        // An archived decision (T-INV-50): read from the archive now.
        let all = self.derive_with_archive(&project)?;
        detail_of(&all, revision, decision_id)
    }

    /// The folder and its archive derived now, with the app's joins.
    fn derive_with_archive(&self, project: &Project) -> AppResult<Derived> {
        let locate = Arc::clone(&lock(&project.locate));
        derive_archive(locate(), &self.shared.activity, SystemTime::now())
    }

    /// Project `id`'s archived decisions (T-INV-50, History's "Show archived"): derived now from the folder and its
    /// archive together, so each keeps its status, versions and references; newest event first. Blocks: call it off
    /// the async runtime.
    pub fn archived(&self, id: &str) -> AppResult<DecisionsSummary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let revision = self.summary(id)?.revision;
        let all = self.derive_with_archive(&project)?;
        let mut summary = summary_of(&all, revision);
        summary.entries.retain(|e| e.archived);
        Ok(summary)
    }
}

impl Drop for DecisionsCore {
    fn drop(&mut self) {
        for (_, p) in lock(&self.shared.projects).drain() {
            p.close();
        }
    }
}

/// Decision `decision_id` of `derived` in full.
fn detail_of(derived: &Derived, revision: u64, decision_id: &str) -> AppResult<DecisionDetail> {
    let Some(inbox) = &derived.inbox else {
        let u = derived.unavailable.clone();
        return Err(AppError::Unavailable(unavailable_sentence(u.as_ref())));
    };
    let state = inbox
        .decision(decision_id)
        .ok_or_else(|| AppError::NotFound(decision_id.to_owned()))?
        .clone();
    let mut provenance = derived
        .provenance
        .get(decision_id)
        .cloned()
        .unwrap_or_default();
    provenance.truncate(state.answers.len());
    Ok(DecisionDetail {
        revision,
        provenance,
        missing_files: derived
            .missing
            .get(decision_id)
            .cloned()
            .unwrap_or_default(),
        recorded_answers_lost: derived.lost.get(decision_id).cloned().unwrap_or_default(),
        files: inbox
            .files
            .iter()
            .filter(|f| f.decision_id.as_deref() == Some(decision_id))
            .cloned()
            .collect(),
        state,
    })
}

fn unavailable_sentence(u: Option<&Unavailable>) -> String {
    match u {
        Some(Unavailable {
            detail: Some(d), ..
        }) => d.clone(),
        Some(Unavailable {
            reason: UnavailableReason::NoFolder,
            ..
        }) => "the AI workspace has no decisions/ folder".to_owned(),
        _ => "the AI workspace cannot be read".to_owned(),
    }
}

// ---- The app's state and commands -------------------------------------------------------------------------------

/// The listening pages' channels, one per webview (keyed by its label; T-M7-06): the main window and the Decision
/// Inbox window each get every update. A page that (re)loads clears only its own channel, so one window's reload never
/// silences the other (T-M7-01's finding: a single channel was cleared by any page load and taken by the last one to
/// listen).
pub struct Listeners<T: IpcResponse + Clone> {
    channels: Mutex<HashMap<String, Channel<T>>>,
}

impl<T: IpcResponse + Clone> Default for Listeners<T> {
    fn default() -> Self {
        Self {
            channels: Mutex::new(HashMap::new()),
        }
    }
}

impl<T: IpcResponse + Clone> Listeners<T> {
    /// Webview `label`'s page listens (a later call of the same page replaces its channel).
    pub fn listen(&self, label: &str, channel: Channel<T>) {
        lock(&self.channels).insert(label.to_owned(), channel);
    }

    /// Webview `label`'s page is (re)loading or gone: its channel no longer reaches a listener (a send would still
    /// succeed as a script evaluated in the new page). The other webviews' channels stay.
    pub fn page_loading(&self, label: &str) {
        lock(&self.channels).remove(label);
    }

    /// Sends `message` to every listening page; a channel that fails is dropped.
    pub fn send(&self, message: &T) {
        lock(&self.channels).retain(|_, channel| channel.send(message.clone()).is_ok());
    }

    /// The webviews listening now (tests, diagnostics), sorted.
    pub fn labels(&self) -> Vec<String> {
        let mut labels: Vec<String> = lock(&self.channels).keys().cloned().collect();
        labels.sort();
        labels
    }
}

/// The managed decisions state: the core and the listening pages' channels.
pub struct Decisions {
    core: Arc<DecisionsCore>,
    listeners: Arc<Listeners<DecisionsUpdate>>,
}

impl Decisions {
    /// `activity`: the app's recorder (provenance records are checked with its key).
    pub fn new(activity: Activity) -> Self {
        let listeners: Arc<Listeners<DecisionsUpdate>> = Arc::new(Listeners::default());
        let sending = Arc::clone(&listeners);
        let core = DecisionsCore::new(activity, move |update| sending.send(&update));
        Self {
            core: Arc::new(core),
            listeners,
        }
    }

    pub fn core(&self) -> &Arc<DecisionsCore> {
        &self.core
    }

    /// Webview `label`'s page is (re)loading or closed: its channel goes, the other windows' stay.
    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }

    /// The pages listening now, by webview label.
    pub fn listeners(&self) -> Vec<String> {
        self.listeners.labels()
    }

    /// Keeps open project `id`'s decisions state from now on: its locator, and the watch's hook (after
    /// `Watches::sync_decisions`, at project open).
    pub fn open(&self, registry: &Registry, watches: &Watches, id: &str) {
        let (Ok(root), Ok(project_id)) = (registry.root(id), registry.project_id(id)) else {
            return;
        };
        let hook = self.core.open(id, app_locator(root.clone(), project_id));
        self.core.set_archiver(id, app_archiver(root, project_id));
        watches.on_decisions(id, hook);
    }

    /// Project `id` closed.
    pub fn close(&self, id: &str) {
        self.core.close(id);
    }

    /// The core for project `id`, opened if it is open in the registry but not here yet.
    fn ensure(
        &self,
        registry: &Registry,
        watches: &Watches,
        id: &str,
    ) -> AppResult<Arc<DecisionsCore>> {
        registry.root(id)?;
        if !self.core.is_open(id) {
            self.open(registry, watches, id);
        }
        Ok(Arc::clone(&self.core))
    }
}

/// Registers the calling page's receiver for decisions updates (any open project's; no event permission). Each
/// webview has its own (the main window, the Decision Inbox window, T-M7-06).
#[tauri::command]
pub fn decisions_listen<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    decisions: tauri::State<'_, Decisions>,
    on_change: Channel<DecisionsUpdate>,
) {
    decisions.listeners.listen(webview.label(), on_change);
}

/// Project `id`'s decisions summary: counts and entries (initial load, re-sync after a missed update). `fresh`: the
/// user's Refresh — the folder is derived now instead of returning the latest derivation (T-INV-07, WB-18: a folder
/// fixed by hand, or a watch that could not be placed, shows only then).
#[tauri::command]
pub async fn decisions_list(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    decisions: tauri::State<'_, Decisions>,
    id: String,
    fresh: Option<bool>,
) -> AppResult<DecisionsSummary> {
    let core = decisions.ensure(&registry, &watches, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if fresh == Some(true) {
            core.refresh_now(&id)
        } else {
            core.summary(&id)
        }
    })
    .await
    .map_err(|e| AppError::Io(format!("decisions: {e}")))?
}

/// Project `id`'s archived decisions (T-INV-50): the entries History shows behind "Show archived", read from
/// `decisions/archive/` now (with the folder, so statuses and references hold). `Unavailable` when the folder cannot
/// be read.
#[tauri::command]
pub async fn decisions_archived(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    decisions: tauri::State<'_, Decisions>,
    id: String,
) -> AppResult<DecisionsSummary> {
    let core = decisions.ensure(&registry, &watches, &id)?;
    tauri::async_runtime::spawn_blocking(move || core.archived(&id))
        .await
        .map_err(|e| AppError::Io(format!("decisions: {e}")))?
}

/// Decision `decision_id` of project `id` in full: the decision, its answer versions with provenance, proposal,
/// closure, problems, warnings and its hash (passed back when answering). `NotFound` when there is no such decision,
/// `Unavailable` when the decisions folder cannot be read.
#[tauri::command]
pub async fn decision_show(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    decisions: tauri::State<'_, Decisions>,
    id: String,
    decision_id: String,
) -> AppResult<DecisionDetail> {
    let core = decisions.ensure(&registry, &watches, &id)?;
    tauri::async_runtime::spawn_blocking(move || core.show(&id, &decision_id))
        .await
        .map_err(|e| AppError::Io(format!("decisions: {e}")))?
}
