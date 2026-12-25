//! The tasks state of each open project: a worker ([`keeper`]) derives the AI workspace's `tasks/`
//! folder after each change and pushes an update to every page that listens. Task text is untrusted
//! and travels as plain strings. The user's changes go through Kodare's write gate and are logged
//! as `user`; archived tasks are read on request.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::io::ErrorKind;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use kodare_core::platform::sys;
use kodare_core::records::check::Problem;
use kodare_core::tasks::archive;
use kodare_core::tasks::backlog::Position;
use kodare_core::tasks::board::{self, Board, FileProblem, FileStatus, TaskState};
use kodare_core::tasks::file::Draft;
use kodare_core::tasks::folder::{self, Folder};
use kodare_core::tasks::model::{Actor, Assignee, LogEntry, Status, TASKS_DIR};
use kodare_core::tasks::ops::{self, Change, Edit, TaskError};
use kodare_core::tasks::rules::TaskRules;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::aiws::At;
use crate::error::{AppError, AppResult};
use crate::files::watch::Watches;
use crate::listeners::Listeners;
use crate::managed::templates;
use crate::proc::blocking_result;
use crate::project::registry::Registry;
use crate::records::keeper::{AfterSend, Keeper, Kind, Pass, Project};
pub use crate::records::ArchivePass;
use crate::records::{
    app_locator, unavailable_sentence, unreadable_detail, Place, Unavailable, UnavailableReason,
};

/// One archive pass after a derivation: moves the done tasks that are due. Given the folder's
/// state, the archived IDs and the time.
pub type Archiver = Arc<dyn Fn(&Board, &[String], SystemTime) -> ArchivePass + Send + Sync>;

/// `at`: the project, its root canonical. The write gate is passed only when a task is due or an interrupted move is
/// left (the folder has a task whose ID the archive holds).
pub fn app_archiver(at: At<'static>) -> Archiver {
    Arc::new(move |board: &Board, archived: &[String], now: SystemTime| {
        let days = kodare_core::settings::ARCHIVE_DAYS;
        let next_due = archive::next_due(board, now, days);
        let leftovers = board.tasks.iter().any(|t| archived.contains(&t.task.id));
        let none = archive::candidates(board, now, days).is_empty() && !leftovers;
        if none || kodare_core::project::held::is_held(&at.root) {
            return ArchivePass {
                report: None,
                next_due,
            };
        }
        let report = gated(&at, false, |f| {
            ops::archive_due(f, now, days).map_err(|e| TaskError::Io(e.to_string()))
        });
        let report = match report {
            Ok(r) => Some(r),
            Err(e) => {
                crate::diag_warn!("tasks", "kodare: archiving tasks failed: {e}");
                None
            }
        };
        if let Some(r) = &report {
            for (id, why) in &r.failed {
                crate::diag_warn!("tasks", "kodare: {id} was not archived: {why}");
            }
        }
        ArchivePass { report, next_due }
    })
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCounts {
    pub todo: u32,
    pub in_progress: u32,
    pub in_review: u32,
    pub blocked: u32,
    pub done: u32,
    /// Without those being written.
    pub invalid: u32,
    /// Younger than 2 s and not valid yet.
    pub incomplete: u32,
    /// Listed by `tasks_archived`, not in `entries`.
    pub archived: u32,
}

/// Without description, done-when list and log: those come with `task_show`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEntry {
    pub id: String,
    pub title: String,
    pub status: Status,
    pub assignee: Assignee,
    /// [`kodare_core::tasks::model::Task::agent`]
    pub agent: Option<String>,
    pub labels: Vec<String>,
    pub blocked_reason: Option<String>,
    pub refs: Vec<String>,
    pub created_by: Actor,
    pub created_at: String,
    pub updated_at: String,
    /// The board's cards show it.
    pub last_log: Option<LogEntry>,
    /// Its place in the backlog's order (0: the top); none for a done task.
    pub rank: Option<u32>,
    /// Of the task file: what an edit is checked against.
    pub sha256: String,
}

/// A project's tasks as a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksSummary {
    /// Grows with every change of anything derived.
    pub revision: u64,
    /// Set when there is no state; the counts are then zero and the lists empty.
    pub unavailable: Option<Unavailable>,
    pub counts: TaskCounts,
    /// The open tasks in the backlog's order, then the done ones, newest first.
    pub entries: Vec<TaskEntry>,
    /// Files that are not valid tasks.
    pub files: Vec<FileProblem>,
    /// The usable entries of `backlog.yaml` still count.
    pub backlog_problems: Vec<Problem>,
}

/// `id` is the session id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksUpdate {
    pub id: String,
    pub summary: TasksSummary,
}

/// One task in full, with what `task_update` is given back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    pub revision: u64,
    /// Read-only; `file` is its path in the tasks folder.
    pub archived: bool,
    /// As in [`TaskEntry`].
    pub agent: Option<String>,
    #[serde(flatten)]
    pub state: TaskState,
}

impl TaskDetail {
    pub fn of(revision: u64, archived: bool, state: TaskState) -> Self {
        Self {
            revision,
            archived,
            agent: state.task.agent().map(str::to_owned),
            state,
        }
    }
}

/// `queued`: Claude Code is told; false: it is not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SentBack {
    pub task: TaskDetail,
    pub queued: bool,
}

/// A missing field stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskFields {
    pub title: Option<String>,
    pub assignee: Option<Assignee>,
    pub labels: Option<Vec<String>>,
    pub refs: Option<Vec<String>>,
    /// Only for a blocked task.
    pub blocked_reason: Option<String>,
    pub description: Option<String>,
    pub done_when: Option<String>,
}

impl From<TaskFields> for Edit {
    fn from(f: TaskFields) -> Edit {
        Edit {
            title: f.title,
            assignee: f.assignee,
            labels: f.labels,
            refs: f.refs,
            blocked_reason: f.blocked_reason,
            description: f.description,
            done_when: f.done_when,
        }
    }
}

/// `{ "to": "top" }`, `{ "to": "bottom" }`, or `{ "to": "todo", "index": n }`: the n-th place in
/// the Todo list; past its end is last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(tag = "to", rename_all = "camelCase")]
pub enum TaskPosition {
    Top,
    Bottom,
    Todo { index: u32 },
}

impl From<TaskPosition> for Position {
    fn from(p: TaskPosition) -> Position {
        match p {
            TaskPosition::Top => Position::Top,
            TaskPosition::Bottom => Position::Bottom,
            TaskPosition::Todo { index } => Position::Todo(index as usize),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Derived {
    unavailable: Option<Unavailable>,
    board: Option<Board>,
    /// By name only.
    archived: Vec<String>,
}

impl Derived {
    fn unavailable(reason: UnavailableReason, detail: Option<String>) -> Self {
        Self {
            unavailable: Some(Unavailable { reason, detail }),
            board: None,
            archived: Vec::new(),
        }
    }
}

fn derive(place: Place, now: SystemTime) -> Derived {
    let aiws = match place {
        Place::Ready { aiws, .. } => aiws,
        Place::Unavailable(u) => return Derived::unavailable(u.reason, u.detail),
    };
    match std::fs::symlink_metadata(aiws.join(TASKS_DIR)) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Derived::unavailable(UnavailableReason::NoFolder, None)
        }
        Err(e) => return Derived::unavailable(UnavailableReason::Unreadable, Some(e.to_string())),
        Ok(_) => {}
    }
    match board::derive(&aiws, Path::new(TASKS_DIR), now) {
        Ok(board) => Derived {
            unavailable: None,
            board: Some(board),
            archived: archive::index(&aiws, Path::new(TASKS_DIR))
                .map(|idx| idx.into_iter().map(|a| a.id).collect())
                .unwrap_or_default(),
        },
        Err(e) if e.kind() == ErrorKind::NotFound => {
            Derived::unavailable(UnavailableReason::NoFolder, None)
        }
        Err(e) => Derived::unavailable(UnavailableReason::Unreadable, Some(unreadable_detail(&e))),
    }
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// `rank`: in the backlog's order.
fn entry_of(t: &TaskState, rank: Option<u32>) -> TaskEntry {
    let task = &t.task;
    TaskEntry {
        id: task.id.clone(),
        title: task.title.clone(),
        status: task.status,
        assignee: task.assignee,
        agent: task.agent().map(str::to_owned),
        labels: task.labels.clone(),
        blocked_reason: task.blocked_reason.clone(),
        refs: task.refs.clone(),
        created_by: task.created_by,
        created_at: task.created_at.clone(),
        updated_at: task.updated_at.clone(),
        last_log: task.last_log().cloned(),
        rank,
        sha256: t.sha256.clone(),
    }
}

fn summary_of(derived: &Derived, revision: u64) -> TasksSummary {
    let mut counts = TaskCounts::default();
    let mut entries = Vec::new();
    let mut files = Vec::new();
    let mut backlog_problems = Vec::new();
    if let Some(b) = &derived.board {
        let rank: HashMap<&str, u32> = b
            .order
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), count(i)))
            .collect();
        for t in &b.tasks {
            match t.task.status {
                Status::Todo => counts.todo += 1,
                Status::InProgress => counts.in_progress += 1,
                Status::InReview => counts.in_review += 1,
                Status::Blocked => counts.blocked += 1,
                Status::Done => counts.done += 1,
            }
            entries.push(entry_of(t, rank.get(t.task.id.as_str()).copied()));
        }
        counts.archived = count(derived.archived.len());
        for f in &b.files {
            match f.status {
                FileStatus::Incomplete => counts.incomplete += 1,
                _ => counts.invalid += 1,
            }
        }
        files = b.files.clone();
        backlog_problems = b.backlog_problems.clone();
    }
    TasksSummary {
        revision,
        unavailable: derived.unavailable.clone(),
        counts,
        entries,
        files,
        backlog_problems,
    }
}

pub struct TasksKind;

impl Kind for TasksKind {
    const NAME: &'static str = "tasks";
    type Derived = Derived;
    type Summary = TasksSummary;
    type Update = TasksUpdate;
    type Archiver = Archiver;

    fn derive(&self, place: Place, now: SystemTime) -> (Derived, Option<AfterSend>) {
        (derive(place, now), None)
    }

    fn archive(&self, archiver: &Archiver, derived: &Derived, now: SystemTime) -> Option<Pass> {
        let pass = archiver(derived.board.as_ref()?, &derived.archived, now);
        Some(Pass {
            next_due: pass.next_due,
            changed: pass.report.is_some_and(|r| r.changed()),
        })
    }

    fn recheck_after_ms(derived: &Derived) -> Option<u64> {
        derived.board.as_ref().and_then(|b| b.recheck_after_ms)
    }

    fn summarise(derived: &Derived, revision: u64) -> TasksSummary {
        summary_of(derived, revision)
    }

    fn revision(summary: &TasksSummary) -> u64 {
        summary.revision
    }

    fn update(id: &str, summary: TasksSummary) -> TasksUpdate {
        TasksUpdate {
            id: id.to_owned(),
            summary,
        }
    }
}

pub struct TasksCore {
    keeper: Keeper<TasksKind>,
}

impl Deref for TasksCore {
    type Target = Keeper<TasksKind>;

    fn deref(&self) -> &Self::Target {
        &self.keeper
    }
}

impl TasksCore {
    /// `sink` hears every update, on the workers' threads.
    pub fn new(sink: impl Fn(TasksUpdate) + Send + Sync + 'static) -> Self {
        Self {
            keeper: Keeper::new(TasksKind, sink),
        }
    }

    /// From the latest derivation, else from the archive, read now.
    pub fn show(&self, id: &str, task_id: &str) -> AppResult<TaskDetail> {
        self.summary(id)?;
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let latest = lock(&project.latest);
        let Some(l) = latest.as_ref() else {
            return Err(AppError::UnknownProject);
        };
        let in_archive = l.derived.archived.iter().any(|a| a == task_id)
            && l.derived
                .board
                .as_ref()
                .is_some_and(|b| b.task(task_id).is_none());
        if in_archive {
            let revision = l.summary.revision;
            drop(latest);
            let state = self.archived_task(&project, task_id)?;
            return Ok(TaskDetail::of(revision, true, state));
        }
        let Some(b) = &l.derived.board else {
            return Err(AppError::Unavailable(unavailable_sentence(
                l.derived.unavailable.as_ref(),
                TASKS_DIR,
            )));
        };
        let state = b
            .task(task_id)
            .ok_or_else(|| AppError::NotFound(task_id.to_owned()))?
            .clone();
        Ok(TaskDetail::of(l.summary.revision, false, state))
    }

    /// As it resolves now.
    fn aiws(project: &Project<TasksKind>) -> AppResult<PathBuf> {
        let locate = Arc::clone(&lock(&project.locate));
        match locate() {
            Place::Ready { aiws, .. } => Ok(aiws),
            Place::Unavailable(u) => {
                Err(AppError::Unavailable(u.detail.unwrap_or_else(|| {
                    "the AI workspace cannot be used".to_owned()
                })))
            }
        }
    }

    /// Read now.
    fn archived_task(&self, project: &Project<TasksKind>, task_id: &str) -> AppResult<TaskState> {
        let aiws = Self::aiws(project)?;
        match archive::archived_task(&aiws, Path::new(TASKS_DIR), task_id) {
            Ok(Some(Ok(state))) => Ok(state),
            Ok(Some(Err(why))) => Err(AppError::Invalid(format!(
                "the archived {task_id} is not a valid task: {why}"
            ))),
            Ok(None) => Err(AppError::NotFound(task_id.to_owned())),
            Err(e) => Err(AppError::Io(format!("tasks/archive cannot be read: {e}"))),
        }
    }

    /// Read now, newest change first; a file that is not a valid task is left out and logged.
    /// Blocks.
    pub fn archived(&self, id: &str) -> AppResult<Vec<TaskEntry>> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let aiws = Self::aiws(&project)?;
        match archive::archived(&aiws, Path::new(TASKS_DIR)) {
            Ok((tasks, problems)) => {
                for p in problems {
                    let why = p.detail.unwrap_or_default();
                    crate::diag_warn!("tasks", "kodare: tasks/{} is left out: {why}", p.name);
                }
                Ok(tasks.iter().map(|t| entry_of(t, None)).collect())
            }
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(AppError::Io(e.to_string())),
        }
    }
}

fn app_error(e: TaskError) -> AppError {
    match e {
        TaskError::NotFound(id) => AppError::NotFound(id),
        TaskError::Changed(m) => AppError::Changed(m),
        TaskError::Io(m) => AppError::Io(m),
        other => AppError::Invalid(other.to_string()),
    }
}

/// Runs `f` through Kodare's write gate. With `create` the tasks folder is made when missing, and
/// its README, best effort: the task is what was asked for.
fn gated<T>(
    at: &At<'_>,
    create: bool,
    f: impl FnOnce(&Folder) -> Result<T, TaskError>,
) -> AppResult<T> {
    let status = crate::aiws::resolve_at(at);
    let folder = folder::gate_with(at.locks, &status, &at.project_id, &at.root, create)
        .map_err(|r| r.into_error())?;
    let done = f(&folder).map_err(app_error)?;
    if create {
        if let Err(e) = ensure_readme(&status.canonical) {
            crate::diag_warn!("tasks", "kodare: the tasks README was not written: {e}");
        }
    }
    Ok(done)
}

/// Writes the task protocol where `tasks/` came without it: `kodare-task new` and the quick-add
/// make the folder alone. Create-only, like every template. The caller has passed the write gate.
/// False when nothing was written.
pub fn ensure_readme(aiws: &Path) -> std::io::Result<bool> {
    let path = aiws.join(templates::TASKS_README.rel());
    match templates::create_new(aiws, &path, templates::TASKS_README.content) {
        Err(e) if matches!(e.raw_os_error(), Some(sys::ENOENT | sys::ENOTDIR)) => Ok(false),
        other => other,
    }
}

/// At the bottom of the backlog. Makes `tasks/` when it is missing.
pub fn create_at(at: &At<'_>, title: &str, now: SystemTime) -> AppResult<TaskState> {
    let draft = Draft {
        title: title.to_owned(),
        ..Draft::default()
    };
    gated(at, true, |f| {
        ops::create(f, &draft, Actor::User, false, now)
    })
    .map(saved)
}

/// A failed order write is only logged: the task is saved, and an error would make the user add it
/// again.
fn saved(s: ops::Saved) -> TaskState {
    if let Some(w) = &s.warning {
        crate::diag_warn!("tasks", "kodare: {w}");
    }
    s.state
}

/// `Changed` unless the file still hashes to `expected_sha256`.
pub fn update_at(
    at: &At<'_>,
    task_id: &str,
    expected_sha256: &str,
    fields: TaskFields,
    now: SystemTime,
) -> AppResult<TaskState> {
    let edit = Edit::from(fields);
    gated(at, false, |f| {
        ops::edit(f, task_id, expected_sha256, &edit, Actor::User, now)
    })
}

/// `blocked` needs a reason.
pub fn set_status_at(
    at: &At<'_>,
    task_id: &str,
    status: Status,
    reason: Option<String>,
    now: SystemTime,
) -> AppResult<TaskState> {
    let change = Change::Set { status, reason };
    gated(at, false, |f| {
        ops::change(
            f,
            task_id,
            &change,
            Actor::User,
            &TaskRules::default(),
            &[],
            now,
        )
    })
    .map(saved)
}

/// A log line by `user`.
pub fn comment_at(at: &At<'_>, task_id: &str, text: &str, now: SystemTime) -> AppResult<TaskState> {
    let change = Change::Note {
        text: text.to_owned(),
    };
    gated(at, false, |f| {
        ops::change(
            f,
            task_id,
            &change,
            Actor::User,
            &TaskRules::default(),
            &[],
            now,
        )
    })
    .map(saved)
}

/// To in progress with the user's comment, in one write: both are there or neither.
pub fn send_back_at(
    at: &At<'_>,
    task_id: &str,
    comment: &str,
    now: SystemTime,
) -> AppResult<TaskState> {
    let change = Change::SendBack {
        comment: comment.to_owned(),
    };
    gated(at, false, |f| {
        ops::change(
            f,
            task_id,
            &change,
            Actor::User,
            &TaskRules::default(),
            &[],
            now,
        )
    })
    .map(saved)
}

/// Only `backlog.yaml` is written.
pub fn reorder_at(
    at: &At<'_>,
    task_id: &str,
    position: TaskPosition,
    now: SystemTime,
) -> AppResult<Vec<String>> {
    gated(at, false, |f| {
        ops::reorder(f, task_id, position.into(), now)
    })
}

pub fn archive_at(at: &At<'_>, task_id: &str, now: SystemTime) -> AppResult<()> {
    gated(at, false, |f| ops::archive(f, task_id, now).map(drop))
}

pub fn unarchive_at(at: &At<'_>, task_id: &str) -> AppResult<()> {
    gated(at, false, |f| ops::unarchive(f, task_id))
}

/// The ID is never used again. `Changed` when the file no longer hashes to `expected_sha256`.
pub fn delete_at(
    at: &At<'_>,
    task_id: &str,
    expected_sha256: Option<&str>,
    now: SystemTime,
) -> AppResult<()> {
    gated(at, false, |f| {
        ops::delete(f, task_id, expected_sha256, Actor::User, now).map(drop)
    })
}

/// The core and one channel per web view.
pub struct Tasks {
    core: Arc<TasksCore>,
    listeners: Arc<Listeners<TasksUpdate>>,
}

impl Default for Tasks {
    fn default() -> Self {
        let listeners: Arc<Listeners<TasksUpdate>> = Arc::new(Listeners::default());
        let sending = Arc::clone(&listeners);
        let core = TasksCore::new(move |update| sending.send(&update));
        Self {
            core: Arc::new(core),
            listeners,
        }
    }
}

impl Tasks {
    pub fn core(&self) -> &Arc<TasksCore> {
        &self.core
    }

    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }

    /// Call it after `Watches::sync_decisions`, which places the tasks watch too.
    pub fn open(&self, registry: &Registry, watches: &Watches, id: &str) {
        let (Ok(root), Ok(project_id)) = (registry.root(id), registry.project_id(id)) else {
            return;
        };
        let hook = self.core.open(id, app_locator(root.clone(), project_id));
        self.core
            .set_archiver(id, app_archiver(At::here(root, project_id)));
        watches.on_tasks(id, hook);
    }

    pub fn close(&self, id: &str) {
        self.core.close(id);
    }

    fn ensure(
        &self,
        registry: &Registry,
        watches: &Watches,
        id: &str,
    ) -> AppResult<Arc<TasksCore>> {
        registry.root(id)?;
        if !self.core.is_open(id) {
            self.open(registry, watches, id);
        }
        Ok(Arc::clone(&self.core))
    }
}

/// Off the main thread; then derives the tasks at once, so the page does not wait for inotify, and
/// answers `then` of the result.
pub(crate) async fn write<T: Send + 'static, R: Send + 'static>(
    registry: &Registry,
    watches: &Watches,
    tasks: &Tasks,
    id: String,
    f: impl FnOnce(&At<'_>) -> AppResult<T> + Send + 'static,
    then: impl FnOnce(&TasksCore, &str, T) -> AppResult<R> + Send + 'static,
) -> AppResult<R> {
    let core = tasks.ensure(registry, watches, &id)?;
    let at = registry.at(&id)?;
    blocking_result(move || {
        let written = f(&at)?;
        core.refresh_now(&id)?;
        then(&core, &id, written)
    })
    .await
}

/// The file written is the one derived, unless someone wrote again.
pub(crate) fn detail_of(core: &TasksCore, id: &str, written: TaskState) -> AppResult<TaskDetail> {
    let shown = core.show(id, &written.task.id);
    Ok(shown.unwrap_or_else(|_| TaskDetail::of(0, false, written)))
}

/// Of any open project. Each web view has its own.
#[tauri::command]
pub fn tasks_listen(
    webview: tauri::Webview,
    tasks: tauri::State<'_, Tasks>,
    on_change: Channel<TasksUpdate>,
) {
    tasks.listeners.listen(webview.label(), on_change);
}

/// `fresh`: the user's Refresh, derived now.
#[tauri::command]
pub async fn tasks_list(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    fresh: Option<bool>,
) -> AppResult<TasksSummary> {
    let core = tasks.ensure(&registry, &watches, &id)?;
    blocking_result(move || {
        if fresh == Some(true) {
            core.refresh_now(&id)
        } else {
            core.summary(&id)
        }
    })
    .await
}

/// `NotFound` when there is no such valid task.
#[tauri::command]
pub async fn task_show(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
) -> AppResult<TaskDetail> {
    let core = tasks.ensure(&registry, &watches, &id)?;
    blocking_result(move || core.show(&id, &task_id)).await
}

/// `expected_sha256`: the version the edit started from. `Changed`, and nothing written, when the
/// file changed since.
#[tauri::command]
pub async fn task_update(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
    expected_sha256: String,
    fields: TaskFields,
) -> AppResult<TaskDetail> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| update_at(at, &task_id, &expected_sha256, fields, SystemTime::now()),
        detail_of,
    )
    .await
}

/// Only `backlog.yaml` is written. Answers the new summary.
#[tauri::command]
pub async fn task_reorder(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
    position: TaskPosition,
) -> AppResult<TasksSummary> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| reorder_at(at, &task_id, position, SystemTime::now()),
        |core, id, _| core.summary(id),
    )
    .await
}

/// One log line; line breaks become spaces.
#[tauri::command]
pub async fn task_comment(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
    text: String,
) -> AppResult<TaskDetail> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| comment_at(at, &task_id, &text, SystemTime::now()),
        detail_of,
    )
    .await
}

/// At the bottom of the backlog.
#[tauri::command]
pub async fn task_create(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    title: String,
) -> AppResult<TaskDetail> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| create_at(at, &title, SystemTime::now()),
        detail_of,
    )
    .await
}

/// Refused unless the task is done; with `undo` an archived one moves back. Answers the new summary.
#[tauri::command]
pub async fn task_archive(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
    undo: Option<bool>,
) -> AppResult<TasksSummary> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| match undo {
            Some(true) => unarchive_at(at, &task_id),
            _ => archive_at(at, &task_id, SystemTime::now()),
        },
        |core, id, ()| core.summary(id),
    )
    .await
}

/// After the user confirmed it: the ID is recorded in `tasks/deleted.yaml` and never used again.
/// `expected_sha256`: the version confirmed; `Changed` when the file changed since. Answers the new
/// summary.
#[tauri::command]
pub async fn task_delete(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
    expected_sha256: Option<String>,
) -> AppResult<TasksSummary> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| delete_at(at, &task_id, expected_sha256.as_deref(), SystemTime::now()),
        |core, id, ()| core.summary(id),
    )
    .await
}

#[tauri::command]
pub async fn tasks_archived(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
) -> AppResult<Vec<TaskEntry>> {
    let core = tasks.ensure(&registry, &watches, &id)?;
    blocking_result(move || core.archived(&id)).await
}
