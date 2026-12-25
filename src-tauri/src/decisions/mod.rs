//! The decisions state of each open project: a worker ([`crate::records::keeper`]) derives the AI workspace's
//! `decisions/` folder after each change, adds what only the app knows (where an answer came from,
//! missing `context.files`, recorded answers that are gone) and pushes an update to every page that
//! listens. File content is untrusted and travels as plain strings. The archive is read on request.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::ops::Deref;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

use kodare_core::decisions::archive;
use kodare_core::decisions::model::{is_decision_id, AnsweredBy, Category, Priority};
use kodare_core::decisions::seen;
use kodare_core::decisions::status::{
    self, DecisionState, FileState, FileStatus, Inbox, ReasonCode, Status, VersionStatus, Was,
};
use serde::Serialize;
use tauri::ipc::Channel;

use crate::activity::{self, Activity, Provenance};
use crate::aiws::At;
use crate::error::{AppError, AppResult};
use crate::files::watch::{Watches, DECISIONS_DIR};
use crate::fs::guard;
use crate::listeners::Listeners;
use crate::project::registry::Registry;
use crate::records::keeper::{AfterSend, Keeper, Kind, Pass, Project};
use crate::records::{
    app_locator, unavailable_sentence, unreadable_detail, ArchivePass, Place, Unavailable,
    UnavailableReason,
};
use kodare_core::sync::lock;

pub mod answer;
pub mod notify;

/// One archive pass after a derivation: moves what is due, given the folder's state and the time.
pub type Archiver = Arc<dyn Fn(&Inbox, SystemTime) -> ArchivePass + Send + Sync>;

/// `at`: the project, its root canonical. The write gate is passed only when something is due or an interrupted move
/// is left; a refused gate moves nothing.
pub fn app_archiver(at: At<'static>) -> Archiver {
    Arc::new(move |inbox: &Inbox, now: SystemTime| {
        let days = kodare_core::settings::ARCHIVE_DAYS;
        let next_due = archive::next_due(inbox, now, days);
        let leftovers = inbox
            .files
            .iter()
            .any(|f| f.reasons.contains(&status::FileReason::Archived));
        let none = archive::candidates(inbox, now, days).is_empty() && !leftovers;
        if none || kodare_core::project::held::is_held(&at.root) {
            return ArchivePass {
                report: None,
                next_due,
            };
        }
        let status = crate::aiws::resolve_at(&at);
        let report = kodare_core::decisions::gate::gate(&status, &at.project_id, &at.root)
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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionCounts {
    pub pending: u32,
    /// Pending ones of priority `blocking`.
    pub blocking: u32,
    pub answered: u32,
    pub superseded: u32,
    pub withdrawn: u32,
    pub invalid: u32,
    /// Younger than 2 s and not valid yet: not reported invalid.
    pub incomplete: u32,
    /// Listed by `decisions_archived`, not in `entries`.
    pub archived: u32,
}

/// Without question bodies: those come with `decision_show`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionEntry {
    pub id: String,
    pub status: Status,
    pub was: Option<Was>,
    /// Of the decision file.
    pub sha256: Option<String>,
    pub title: Option<String>,
    pub category: Option<Category>,
    pub priority: Option<Priority>,
    pub created_at: Option<String>,
    pub blocked_tasks: Vec<String>,
    pub unanswered_required: Option<u32>,
    pub active_version: Option<u32>,
    /// Valid or not.
    pub versions: u32,
    /// The active version's claim; never shown as provenance.
    pub answered_by: Option<AnsweredBy>,
    /// The active version's, on this machine.
    pub provenance: Option<Provenance>,
    pub edited_after_seen: bool,
    pub last_event_at: Option<String>,
    /// Why it is `invalid`.
    pub reasons: Vec<ReasonCode>,
    /// Unknown references, and `context.files` missing in the project.
    pub warnings: u32,
    /// See [`RecordedAnswer`].
    pub recorded_answers_lost: u32,
    pub used: bool,
    /// Read-only, from `decisions_archived`.
    pub archived: bool,
}

/// A project's decisions as a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionsSummary {
    /// Grows with every change of anything derived, also of what only `decision_show` shows.
    pub revision: u64,
    /// Set when there is no state; the counts are then zero and the list empty.
    pub unavailable: Option<Unavailable>,
    pub counts: DecisionCounts,
    /// Pending first (blocking, then oldest), then the rest, newest event first.
    pub entries: Vec<DecisionEntry>,
}

/// `id` is the session id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionsUpdate {
    pub id: String,
    pub summary: DecisionsSummary,
}

/// Joined by the hash of the answer's bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerProvenance {
    pub version: u32,
    pub provenance: Provenance,
    /// RFC 3339, UTC; for `kodare`.
    pub recorded_at: Option<String>,
}

/// An answer version this machine recorded for the decision file as it is now, whose file is gone
/// or holds other bytes: an agent deleted or rewrote it, so an earlier answer may be active again.
/// A warning; the files stay the source of truth.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedAnswer {
    pub version: u32,
    /// As recorded.
    pub file: String,
    /// RFC 3339, UTC; the latest record of the version.
    pub recorded_at: String,
    /// The file is there with other bytes; false: it is gone.
    pub changed: bool,
}

/// One decision in full; `sha256` is passed back when answering.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionDetail {
    pub revision: u64,
    #[serde(flatten)]
    pub state: DecisionState,
    /// One per entry of `answers`, in the same order.
    pub provenance: Vec<AnswerProvenance>,
    /// `context.files` paths that do not exist in the project root, or lead out of it.
    pub missing_files: Vec<String>,
    /// Ascending.
    pub recorded_answers_lost: Vec<RecordedAnswer>,
    pub files: Vec<FileState>,
}

/// Compared whole to decide whether anything changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Derived {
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

fn derive(place: Place, activity: &Activity, now: SystemTime) -> (Derived, Option<AfterSend>) {
    let (aiws, root) = match place {
        Place::Ready { aiws, project_root } => (aiws, project_root),
        Place::Unavailable(u) => return (Derived::unavailable(u.reason, u.detail), None),
    };
    let dir = aiws.join(DECISIONS_DIR);
    match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return (
                Derived::unavailable(UnavailableReason::NoFolder, None),
                None,
            )
        }
        Err(e) => {
            return (
                Derived::unavailable(UnavailableReason::Unreadable, Some(e.to_string())),
                None,
            )
        }
        Ok(_) => {}
    }
    let loaded = seen::open(&root);
    if let Some(notice) = &loaded.notice {
        crate::diag_warn!("decisions", "kodare: {notice}");
    }
    let mut cache = loaded.value;
    let mut inbox = match status::derive(&aiws, Path::new(DECISIONS_DIR), now, Some(&cache)) {
        Ok(inbox) => inbox,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return (
                Derived::unavailable(UnavailableReason::NoFolder, None),
                None,
            )
        }
        Err(e) => {
            return (
                Derived::unavailable(UnavailableReason::Unreadable, Some(unreadable_detail(&e))),
                None,
            );
        }
    };
    let mut save_cache: Option<AfterSend> = None;
    if loaded.writable && cache.record(&inbox, now) {
        // A decision seen for the first time shows it at once; a later derivation reads it from the
        // cache.
        for d in inbox.pending.iter_mut().chain(inbox.history.iter_mut()) {
            if d.decision.is_some() && d.first_seen.is_none() {
                d.first_seen = cache.get(&d.id).map(|s| s.first_seen.clone());
            }
        }
        let root = root.clone();
        save_cache = Some(Box::new(move || {
            if let Err(e) = seen::save(&root, &cache) {
                crate::diag_warn!(
                    "decisions",
                    "kodare: the decisions first-seen cache was not saved: {e}"
                );
            }
        }));
    }

    (Derived::of(inbox, &root, activity), save_cache)
}

/// The folder and its archive together.
fn derive_archive(place: Place, activity: &Activity, now: SystemTime) -> AppResult<Derived> {
    let (aiws, root) = match place {
        Place::Ready { aiws, project_root } => (aiws, project_root),
        Place::Unavailable(u) => {
            return Err(AppError::Unavailable(unavailable_sentence(
                Some(&u),
                DECISIONS_DIR,
            )))
        }
    };
    let cache = seen::load(&root);
    let inbox = archive::derive_all(&aiws, Path::new(DECISIONS_DIR), now, Some(&cache))
        .map_err(|e| AppError::Unavailable(format!("decisions/ cannot be read: {e}")))?;
    Ok(Derived::of(inbox, &root, activity))
}

impl Derived {
    /// Adds what only the app knows.
    fn of(inbox: Inbox, root: &Path, activity: &Activity) -> Derived {
        let records = activity.answer_records(root);
        let chat = activity.chat_answers();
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
                                activity::provenance(&records, sha).or_chat(&chat, sha)
                            },
                            recorded_at: record.map(|r| kodare_core::time::rfc3339_ms(r.ts)),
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

/// The same version can be recorded again after a loss: lost when none of its records matches the
/// file there now.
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
                recorded_at: kodare_core::time::rfc3339_ms(latest.ts),
                changed: present.is_some(),
            })
        })
        .collect();
    out.sort_by_key(|a| a.version);
    out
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
        blocked_tasks: d.blocked_tasks.clone(),
        unanswered_required: d.unanswered_required,
        active_version: d.active_version,
        versions: count(d.answers.len()),
        answered_by: active.and_then(|i| d.answers[i].answered_by),
        provenance,
        edited_after_seen: d.edited_after_seen,
        last_event_at: d.last_event_at.clone(),
        reasons: d.reasons.iter().map(|r| r.code).collect(),
        warnings: count(d.warnings.len() + missing),
        recorded_answers_lost: count(derived.lost.get(&d.id).map_or(0, Vec::len)),
        used: d.used.as_ref().is_some_and(|u| u.current),
        archived: d.archived,
    }
}

pub struct DecisionsKind {
    activity: Activity,
}

impl Kind for DecisionsKind {
    const NAME: &'static str = "decisions";
    type Derived = Derived;
    type Summary = DecisionsSummary;
    type Update = DecisionsUpdate;
    type Archiver = Archiver;

    fn derive(&self, place: Place, now: SystemTime) -> (Derived, Option<AfterSend>) {
        derive(place, &self.activity, now)
    }

    fn archive(&self, archiver: &Archiver, derived: &Derived, now: SystemTime) -> Option<Pass> {
        let pass = archiver(derived.inbox.as_ref()?, now);
        Some(Pass {
            next_due: pass.next_due,
            changed: pass.report.is_some_and(|r| r.changed()),
        })
    }

    fn recheck_after_ms(derived: &Derived) -> Option<u64> {
        derived.inbox.as_ref().and_then(|i| i.recheck_after_ms)
    }

    fn summarise(derived: &Derived, revision: u64) -> DecisionsSummary {
        summary_of(derived, revision)
    }

    fn revision(summary: &DecisionsSummary) -> u64 {
        summary.revision
    }

    fn update(id: &str, summary: DecisionsSummary) -> DecisionsUpdate {
        DecisionsUpdate {
            id: id.to_owned(),
            summary,
        }
    }
}

pub struct DecisionsCore {
    keeper: Keeper<DecisionsKind>,
}

impl Deref for DecisionsCore {
    type Target = Keeper<DecisionsKind>;

    fn deref(&self) -> &Self::Target {
        &self.keeper
    }
}

impl DecisionsCore {
    /// `activity` answers provenance; `sink` hears every update, on the workers' threads.
    pub fn new(activity: Activity, sink: impl Fn(DecisionsUpdate) + Send + Sync + 'static) -> Self {
        Self {
            keeper: Keeper::new(DecisionsKind { activity }, sink),
        }
    }

    /// From the latest derivation, else from the archive.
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
                return Err(AppError::Unavailable(unavailable_sentence(
                    u.as_ref(),
                    DECISIONS_DIR,
                )));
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
        // Read from the archive now.
        let all = self.derive_with_archive(&project)?;
        detail_of(&all, revision, decision_id)
    }

    fn derive_with_archive(&self, project: &Project<DecisionsKind>) -> AppResult<Derived> {
        let locate = Arc::clone(&lock(&project.locate));
        derive_archive(locate(), &self.kind().activity, SystemTime::now())
    }

    /// The folder and its archive derived together, so each decision keeps its status, versions and
    /// references; newest event first. Blocks: call it off the async runtime.
    pub fn archived(&self, id: &str) -> AppResult<DecisionsSummary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let revision = self.summary(id)?.revision;
        let all = self.derive_with_archive(&project)?;
        let mut summary = summary_of(&all, revision);
        summary.entries.retain(|e| e.archived);
        Ok(summary)
    }
}

fn detail_of(derived: &Derived, revision: u64, decision_id: &str) -> AppResult<DecisionDetail> {
    let Some(inbox) = &derived.inbox else {
        let u = derived.unavailable.clone();
        return Err(AppError::Unavailable(unavailable_sentence(
            u.as_ref(),
            DECISIONS_DIR,
        )));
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

pub struct Decisions {
    core: Arc<DecisionsCore>,
    listeners: Arc<Listeners<DecisionsUpdate>>,
}

impl Decisions {
    /// Provenance records are checked with `activity`'s key.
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

    /// The other windows' channels stay.
    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }

    /// By web view label.
    pub fn listeners(&self) -> Vec<String> {
        self.listeners.labels()
    }

    /// Call it after `Watches::sync_decisions`.
    pub fn open(&self, registry: &Registry, watches: &Watches, id: &str) {
        let (Ok(root), Ok(project_id)) = (registry.root(id), registry.project_id(id)) else {
            return;
        };
        let hook = self.core.open(id, app_locator(root.clone(), project_id));
        self.core
            .set_archiver(id, app_archiver(At::here(root, project_id)));
        watches.on_decisions(id, hook);
    }

    pub fn close(&self, id: &str) {
        self.core.close(id);
    }

    /// Opened if the registry has it but it is not here yet.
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

/// Of any open project. Each web view has its own.
#[tauri::command]
pub fn decisions_listen(
    webview: tauri::Webview,
    decisions: tauri::State<'_, Decisions>,
    on_change: Channel<DecisionsUpdate>,
) {
    decisions.listeners.listen(webview.label(), on_change);
}

/// `fresh`: the user's Refresh, derived now. A folder fixed by hand, or a watch that could not be
/// placed, shows only then.
#[tauri::command]
pub async fn decisions_list(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    decisions: tauri::State<'_, Decisions>,
    id: String,
    fresh: Option<bool>,
) -> AppResult<DecisionsSummary> {
    let core = decisions.ensure(&registry, &watches, &id)?;
    crate::proc::blocking(move || {
        if fresh == Some(true) {
            core.refresh_now(&id)
        } else {
            core.summary(&id)
        }
    })
    .await?
}

/// Read now. `Unavailable` when the folder cannot be read.
#[tauri::command]
pub async fn decisions_archived(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    decisions: tauri::State<'_, Decisions>,
    id: String,
) -> AppResult<DecisionsSummary> {
    let core = decisions.ensure(&registry, &watches, &id)?;
    crate::proc::blocking(move || core.archived(&id)).await?
}

/// `NotFound` when there is no such decision, `Unavailable` when the folder cannot be read.
#[tauri::command]
pub async fn decision_show(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    decisions: tauri::State<'_, Decisions>,
    id: String,
    decision_id: String,
) -> AppResult<DecisionDetail> {
    let core = decisions.ensure(&registry, &watches, &id)?;
    crate::proc::blocking(move || core.show(&id, &decision_id)).await?
}
