//! Answering decisions from Kodare's UI (T-M6-04, REQ-DEC-06/-07 (H9)/-16, AC-M6-07/-08, D-163, D-165): the
//! commands `decision_answer` (the user's answer or correction), `decision_commit_proposal` (auto mode: Claude's
//! proposal committed when the frontend's countdown ran out) and the project's auto level (`decision_auto_status`,
//! `decision_auto_set`, set in Settings › Project, T-M7-04) with the user's pauses (`decision_proposal_pause`,
//! `decision_proposals_paused`, F-M6-02: a paused proposal is never committed).
//!
//! Each write: the AI workspace resolved now and Kodare's write gate passed ([`gate::gate_with`], T-M6-03), then the
//! core's checks, validation and exclusive create ([`submit`]); after it the `decision.answered` record with the
//! bytes written ([`Activity::record_answer`], D-159) and the project's decisions derived and pushed at once
//! ([`super::DecisionsCore::refresh_now`], T-M6-06). No existing file is ever changed (AC-M6-08).

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use tauri::State;

pub use kodare_core::decisions::auto::{AutoLevel, AutoSetting, IneligibleReason};
pub use kodare_core::decisions::submit::{AnswerForm, AnswerOutcome, Expected, Written};

use super::Decisions;
use crate::activity::{Activity, AnsweredData};
use crate::aiws::lock::Locks;
use crate::aiws::resolve;
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;
pub use kodare_core::decisions::pause::Paused;
use kodare_core::decisions::{auto, gate, pause, submit};

/// Where the project's files and Kodare's settings are: the project's canonical `root` and UUID, Kodare's config
/// directory and `$HOME` (the AI workspace's resolver), and the lock set its gate uses.
pub struct Place<'a> {
    pub locks: &'a Locks,
    pub root: &'a Path,
    pub project_id: &'a uuid::Uuid,
    pub config_dir: Option<&'a Path>,
    pub home: Option<&'a Path>,
}

/// The AI workspace as it resolves now, through Kodare's write gate; then `f` on the gated decisions folder; then
/// the Activity record of what was written.
fn gated(
    at: &Place<'_>,
    activity: &Activity,
    f: impl FnOnce(&gate::Writable, &Path) -> Result<Written, AnswerOutcome>,
) -> (AnswerOutcome, Option<Written>) {
    let status = crate::aiws::resolve_at(at.root, at.project_id, at.config_dir, at.home);
    let writable = match gate::gate_with(at.locks, &status, at.project_id, at.root) {
        Ok(w) => w,
        Err(refusal) => {
            return (
                AnswerOutcome::Gate {
                    message: refusal.message(),
                },
                None,
            )
        }
    };
    match f(&writable, &status.canonical) {
        Ok(written) => {
            let mut data = AnsweredData::new(
                &written.decision_id,
                written.answer_version,
                &written.answer_file,
                &written.answer_bytes,
                &written.decision_bytes,
            );
            if let Some(seconds) = written.countdown_seconds {
                data = data.automatic(seconds);
            }
            activity.record_answer(at.root, &data);
            (written.outcome(), Some(written))
        }
        Err(outcome) => (outcome, None),
    }
}

/// The user's answer (or correction) of `decision_id` with `form`, checked against `expected` (what the UI showed),
/// at `now`. Answers the outcome and, when a file was created, what was written.
pub fn answer_at(
    at: &Place<'_>,
    activity: &Activity,
    decision_id: &str,
    form: &AnswerForm,
    expected: &Expected,
    now: SystemTime,
) -> (AnswerOutcome, Option<Written>) {
    gated(at, activity, |w, aiws| {
        submit::answer(w, aiws, decision_id, form, expected, now)
    })
}

/// Commits the proposal of `decision_id` whose file hashes to `proposal_sha256` (auto mode, §7.3), with the
/// project's auto level and countdown as Kodare's config says now. `shown_for`: how long Kodare has had this proposal
/// to show ([`super::DecisionsCore::proposal_shown_for`]); the frontend's countdown is not taken on trust — a commit
/// before the configured countdown could have run out is refused and writes nothing (F-M6-01), and so is a proposal the
/// user paused (F-M6-02).
pub fn commit_proposal_at(
    at: &Place<'_>,
    activity: &Activity,
    decision_id: &str,
    proposal_sha256: &str,
    shown_for: Option<Duration>,
    now: SystemTime,
) -> (AnswerOutcome, Option<Written>) {
    if pause::is_paused(
        at.config_dir,
        at.project_id,
        at.root,
        decision_id,
        proposal_sha256,
    ) {
        return (
            AnswerOutcome::NotEligible {
                reason: auto::IneligibleReason::Paused,
                message: format!(
                    "the user paused {decision_id}'s proposal; it stays a suggestion and nothing was written"
                ),
            },
            None,
        );
    }
    let settings = auto::load(at.config_dir, at.project_id, at.root);
    let countdown = Duration::from_secs(u64::from(settings.countdown_seconds));
    if settings.level != AutoLevel::Off && shown_for.is_none_or(|shown| shown < countdown) {
        return (
            AnswerOutcome::NotEligible {
                reason: auto::IneligibleReason::NotYet,
                message: format!(
                    "{decision_id}'s proposal has not been shown for the whole countdown ({} s) yet; nothing was \
                     written",
                    settings.countdown_seconds
                ),
            },
            None,
        );
    }
    gated(at, activity, |w, aiws| {
        // The first-seen cache, read-only here (the decisions worker writes it).
        let seen = kodare_core::decisions::seen::load(at.root);
        submit::commit_proposal(
            w,
            aiws,
            decision_id,
            proposal_sha256,
            &settings,
            Some(&seen),
            now,
        )
    })
}

/// Runs `f` for open project `id` off the main thread with Kodare's lock set, config directory and `$HOME`; after a
/// created file, derives the project's decisions at once and pushes the update (T-M6-06's `refresh_now`), so the UI
/// does not wait for inotify.
async fn run(
    registry: State<'_, Registry>,
    activity: State<'_, Activity>,
    decisions: State<'_, Decisions>,
    id: String,
    f: impl FnOnce(&Place<'_>, &Activity) -> (AnswerOutcome, Option<Written>) + Send + 'static,
) -> AppResult<AnswerOutcome> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let activity = activity.inner().clone();
    let core = Arc::clone(decisions.core());
    tauri::async_runtime::spawn_blocking(move || {
        let config_dir = crate::paths::config_dir();
        let home = resolve::home();
        let at = Place {
            locks: Locks::global(),
            root: &root,
            project_id: &project_id,
            config_dir: config_dir.as_deref(),
            home: home.as_deref(),
        };
        let (outcome, written) = f(&at, &activity);
        if written.is_some() {
            // The file exists either way; a project closed meanwhile has nothing to refresh.
            let _ = core.refresh_now(&id);
        }
        outcome
    })
    .await
    .map_err(|e| AppError::Io(format!("decision answer: {e}")))
}

/// Saves the user's answer to decision `decision_id` of open project `id` — a first answer, or a correction of the
/// active one (D-163) — as a new, exclusively created answer version, after the user confirmed it (AC-M7-10).
/// `expected` is what the form was opened with; anything else there now refuses with nothing written.
#[tauri::command]
pub async fn decision_answer(
    registry: State<'_, Registry>,
    activity: State<'_, Activity>,
    decisions: State<'_, Decisions>,
    id: String,
    decision_id: String,
    form: AnswerForm,
    expected: Expected,
) -> AppResult<AnswerOutcome> {
    run(registry, activity, decisions, id, move |at, activity| {
        answer_at(
            at,
            activity,
            &decision_id,
            &form,
            &expected,
            SystemTime::now(),
        )
    })
    .await
}

/// Commits Claude's proposal for decision `decision_id` of open project `id` (auto mode, D-165): called by the
/// frontend when the countdown it showed ran out without the user stepping in. The backend checks again the level,
/// the decision's state and the proposal (`proposal_sha256`, the file shown), and that the countdown can have run
/// out since its own derivation first had the proposal (F-M6-01).
#[tauri::command]
pub async fn decision_commit_proposal(
    registry: State<'_, Registry>,
    activity: State<'_, Activity>,
    decisions: State<'_, Decisions>,
    id: String,
    decision_id: String,
    proposal_sha256: String,
) -> AppResult<AnswerOutcome> {
    let shown_for = decisions
        .core()
        .proposal_shown_for(&id, &decision_id, &proposal_sha256);
    run(registry, activity, decisions, id, move |at, activity| {
        commit_proposal_at(
            at,
            activity,
            &decision_id,
            &proposal_sha256,
            shown_for,
            SystemTime::now(),
        )
    })
    .await
}

/// Pauses the proposal of decision `decision_id` (its file's SHA-256 `proposal_sha256`) of open project `id` for good:
/// the user stepped in during the countdown (§7.3, D-165). Kept in Kodare's own config, so nothing in the project can
/// lift it; [`decision_commit_proposal`] refuses it from then on (F-M6-02).
#[tauri::command(async)]
pub fn decision_proposal_pause(
    registry: State<'_, Registry>,
    id: String,
    decision_id: String,
    proposal_sha256: String,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    let config = crate::paths::config_dir().ok_or_else(|| {
        AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set; nothing was changed".into())
    })?;
    pause::add(
        &config,
        &project,
        &root,
        &decision_id,
        &proposal_sha256,
        SystemTime::now(),
    )?;
    Ok(())
}

/// The proposals of open project `id` the user paused (§7.3): the countdown never starts for them again.
#[tauri::command(async)]
pub fn decision_proposals_paused(
    registry: State<'_, Registry>,
    id: String,
) -> AppResult<Vec<Paused>> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    Ok(pause::load(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
    ))
}

/// The auto mode of open project `id` (§7.1): level and countdown, from Kodare's own config.
#[tauri::command(async)]
pub fn decision_auto_status(registry: State<'_, Registry>, id: String) -> AppResult<AutoSetting> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    Ok(auto::load(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
    ))
}

/// Sets the auto mode of open project `id`: the user's choice in Settings › Project (T-M7-04). Answers it as read
/// back.
#[tauri::command(async)]
pub fn decision_auto_set(
    registry: State<'_, Registry>,
    id: String,
    level: AutoLevel,
    countdown_seconds: u32,
) -> AppResult<AutoSetting> {
    let root = registry.root(&id)?;
    let project = registry.project_id(&id)?;
    let config = crate::paths::config_dir().ok_or_else(|| {
        AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set; nothing was changed".into())
    })?;
    auto::set(
        &config,
        &project,
        &root,
        AutoSetting {
            level,
            countdown_seconds,
        },
    )?;
    Ok(auto::load(Some(&config), &project, &root))
}
