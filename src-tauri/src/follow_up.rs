//! What the user changes in a feature and Claude Code is to hear of at once: the change, then the word to the followers.
//! They read those features, which therefore know nothing of them.

use std::time::SystemTime;

use kodare_core::sync::lock;
use kodare_core::tasks::model::Status;
use kodare_core::time::now_ms;
use kodare_terminals::untold::Moved;
use tauri::{AppHandle, Manager, State};

use crate::activity::Activity;
use crate::decisions::answer::{answer_at, AnswerForm, AnswerOutcome, Expected};
use crate::decisions::Decisions;
use crate::error::AppResult;
use crate::files::watch::Watches;
use crate::followers;
use crate::fs::relpath;
use crate::pictures::{self, Verdict};
use crate::proc::{blocking, blocking_result};
use crate::project::registry::Registry;
use crate::tasks::{detail_of, send_back_at, set_status_at, write, SentBack, TaskDetail, Tasks};
use crate::usage_control::{look, UsageControl, UsageControlView};

/// How long "Ignore" lasts without a known reset time.
const IGNORE_MS: i64 = 5 * 3_600_000;

#[tauri::command]
pub async fn pictures_review(
    app: AppHandle,
    registry: State<'_, Registry>,
    id: String,
    path: String,
    saved_at: i64,
    verdict: Option<Verdict>,
    comment: String,
) -> AppResult<Option<u32>> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    blocking_result(move || {
        let version = pictures::review(&root, &rel, saved_at, verdict, &comment)?;
        let name = path.rsplit('/').next().unwrap_or_default();
        followers::picture_reviewed(&app, &id, name, version);
        Ok(version)
    })
    .await
}

/// A first answer, or a correction of the active one. `expected` is what the form was opened with; when anything else is
/// there now, nothing is written. The decisions are derived at once, so the page does not wait for inotify.
#[tauri::command]
pub async fn decision_answer(
    app: AppHandle,
    registry: State<'_, Registry>,
    id: String,
    decision_id: String,
    form: AnswerForm,
    expected: Expected,
) -> AppResult<AnswerOutcome> {
    let at = registry.at(&id)?;
    blocking(move || {
        let (now, activity) = (SystemTime::now(), app.state::<Activity>());
        let (outcome, written) = answer_at(&at, &activity, &decision_id, &form, &expected, now);
        if let Some(written) = written {
            // The file exists either way; a project closed meanwhile has nothing to refresh.
            let _ = app.state::<Decisions>().core().refresh_now(&id);
            followers::decision_answered(&app, &id, &decision_id, written.answer_version);
        }
        outcome
    })
    .await
}

/// `blocked` needs a reason. Claude Code is told of it, unless it was that already.
#[tauri::command]
pub async fn task_set_status(
    app: AppHandle,
    id: String,
    task_id: String,
    status: Status,
    reason: Option<String>,
) -> AppResult<TaskDetail> {
    let tasks = app.state::<Tasks>();
    let before = tasks.core().summary(&id).ok().and_then(|now| {
        let task = now.entries.iter().find(|t| t.id == task_id)?;
        Some(task.status)
    });
    let (project_id, moved_id) = (id.clone(), task_id.clone());
    let task = write(
        &app.state::<Registry>(),
        &app.state::<Watches>(),
        &tasks,
        id,
        move |at| set_status_at(at, &task_id, status, reason, SystemTime::now()),
        detail_of,
    )
    .await?;
    if let Some(from) = before.filter(|&from| from != status) {
        let moved = Some(Moved { from, to: status });
        let app = app.clone();
        blocking_result(move || {
            followers::task_moved(&app, &project_id, &moved_id, moved);
            Ok(())
        })
        .await?;
    }
    Ok(task)
}

/// One log line for the comment; then Kodare tells Claude Code.
#[tauri::command]
pub async fn task_send_back(
    app: AppHandle,
    registry: State<'_, Registry>,
    watches: State<'_, Watches>,
    tasks: State<'_, Tasks>,
    id: String,
    task_id: String,
    comment: String,
) -> AppResult<SentBack> {
    let project_id = id.clone();
    let task = write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| send_back_at(at, &task_id, &comment, SystemTime::now()),
        detail_of,
    )
    .await?;
    let queued = {
        let task_id = task.state.task.id.clone();
        blocking_result(move || Ok(followers::task_moved(&app, &project_id, &task_id, None)))
            .await?
    };
    Ok(SentBack { task, queued })
}

/// The quotas' rules until the reset, the computer's until it has room.
#[tauri::command(async)]
pub fn usage_control_ignore(
    app: AppHandle,
    id: String,
    ignore: bool,
) -> AppResult<UsageControlView> {
    let now = look(&app, &id)?;
    let uuid = app.state::<Registry>().project_id(&id)?;
    let control = app.state::<UsageControl>();
    if !ignore {
        control.with(&uuid, |e| e.ignore_until = None);
    } else if !now.in_force.because.is_empty() {
        let until = now.until.unwrap_or_else(|| now_ms() + IGNORE_MS);
        control.with(&uuid, |e| e.ignore_until = Some(until));
    }
    lock(&control.room).ignore(&id, ignore);
    followers::usage_changed(&app, &id);
    look(&app, &id)
}

#[tauri::command(async)]
pub fn usage_control_cancel(app: AppHandle, id: String) -> AppResult<UsageControlView> {
    let uuid = app.state::<Registry>().project_id(&id)?;
    app.state::<UsageControl>().with(&uuid, |e| {
        if let Some(held) = e.held.as_mut() {
            held.cancelled = true;
        }
    });
    followers::usage_changed(&app, &id);
    look(&app, &id)
}
