//! The tasks state of each open project, kept current from the filesystem and pushed to the frontend (T-TASK-c,
//! D-200, DEC-000018): the Tasks tab, widget and window show what Claude Code does with `kodare-task`, live.
//!
//! - Per project a worker thread derives the AI workspace's `tasks/` folder with
//!   [`kodare_core::tasks::board::derive`]: at project open, [`DEBOUNCE`] after the last change the permanent watch
//!   reports (the `tasks` folder watched beside `decisions`, [`crate::fs::watch::Watches::on_tasks`]: the hook only
//!   wakes the worker) — at most [`MAX_DELAY`] after the first one of a burst, so a change by the CLI shows well
//!   within 2 s — and again when a file was being written (`recheckAfterMs`). Kodare's own changes derive at once
//!   ([`TasksCore::refresh_now`]).
//! - The frontend gets a [`TasksUpdate`] over the channel of `tasks_listen` (one per webview: the main window and the
//!   Tasks window) whenever anything derived changed (its [`TasksSummary::revision`] grows), the summary from
//!   `tasks_list`, one task in full from `task_show`. Task text is untrusted and travels as plain strings; the
//!   frontend renders it as sanitised Markdown.
//! - The user's changes ([`task_update`] with the version read, [`task_set_status`], [`task_comment`],
//!   [`task_create`], [`task_reorder`]) go through Kodare's write gate for the AI workspace
//!   ([`kodare_core::tasks::folder::gate_with`]) and the core's operations, logged as `user`.
//! - The archive (TASK-000050): after a derivation the project's [`Archiver`] (the app's: [`app_archiver`], Kodare's
//!   write gate and `tasks.archiveAfterDays`) moves the done tasks that are due into `tasks/archive/<year>/`
//!   ([`ops::archive_due`]) and the folder is derived again. The user archives a done task by hand
//!   ([`task_archive`]) and deletes a task ([`task_delete`]: its ID is recorded in `tasks/deleted.yaml`, never used
//!   again). Archived tasks are read on request ([`tasks_archived`]); `task_show` falls back to the archive.
//! - The protocol `tasks/README.md` is Kodare's text ([`crate::managed::templates::TASKS_README`]): "Initialize
//!   structure" writes it with the folder, and [`ensure_readme`] where the folder came without it — after a quick-add
//!   and with the worklog's ensure (project open, Claude start; T-TASK-f). Create-only.
//! - [`Unavailable`] when the AI workspace cannot be read, `tasks/` is missing (`noFolder`: the first task creates it)
//!   or cannot be listed.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime};

use kodare_core::decisions::validate::Problem;
use kodare_core::tasks::archive::{self, ArchiveReport};
use kodare_core::tasks::backlog::Position;
use kodare_core::tasks::board::{self, Board, FileProblem, FileStatus, TaskState};
use kodare_core::tasks::file::Draft;
use kodare_core::tasks::folder::{self, Folder};
use kodare_core::tasks::model::{Actor, Assignee, LogEntry, Status, TASKS_DIR};
use kodare_core::tasks::ops::{self, Change, Edit, TaskError};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::aiws::lock::Locks;
use crate::aiws::resolve;
use crate::decisions::{app_locator, Listeners, Locator, Place, Unavailable, UnavailableReason};
use crate::error::{AppError, AppResult};
use crate::fs::watch::{DecisionsChange, DecisionsHook, Watches};
use crate::managed::templates;
use crate::project::registry::Registry;

/// Derive this long after the last reported change.
pub const DEBOUNCE: Duration = Duration::from_millis(300);
/// ... but no later than this after the first change of a burst.
pub const MAX_DELAY: Duration = Duration::from_secs(1);
/// Added to `recheckAfterMs`, so the file is no longer young when it is read again.
const RECHECK_MARGIN: Duration = Duration::from_millis(50);
/// The longest wait before the worker looks again for done tasks due for the archive by age (a changed setting, a
/// day passing).
pub const ARCHIVE_RECHECK: Duration = Duration::from_secs(6 * 3600);

/// One archive pass for a project after a derivation (TASK-000050): given the folder's state, the archived IDs and the
/// time, it moves the done tasks that are due (or does nothing) and says what it did and when the next one is due.
pub type Archiver = Arc<dyn Fn(&Board, &[String], SystemTime) -> ArchivePass + Send + Sync>;

/// What an [`Archiver`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArchivePass {
    /// What was moved, finished or not moved; `None` when no pass ran (nothing due, archiving off, the gate refused).
    pub report: Option<ArchiveReport>,
    /// When the next done task is due by age.
    pub next_due: Option<Duration>,
}

/// The app's archiver for project `root` (canonical) with `project_id`: `tasks.archiveAfterDays` from the global
/// settings, and the pass ([`ops::archive_due`]) through Kodare's write gate only when a task is due or an interrupted
/// move is left (a task of the folder whose ID the archive holds). A refused gate moves nothing.
pub fn app_archiver(root: PathBuf, project_id: uuid::Uuid) -> Archiver {
    Arc::new(move |board: &Board, archived: &[String], now: SystemTime| {
        let config = crate::paths::config_dir();
        let days = config
            .as_deref()
            .map_or(kodare_core::settings::ARCHIVE_DAYS_DEFAULT, |dir| {
                let mut notices = Vec::new();
                kodare_core::settings::load_global(
                    &kodare_core::settings::global_settings_path(dir),
                    &mut notices,
                )
                .tasks
                .archive_after_days
            });
        let next_due = archive::next_due(board, now, days);
        let leftovers = board.tasks.iter().any(|t| archived.contains(&t.task.id));
        if archive::candidates(board, now, days).is_empty() && !leftovers {
            return ArchivePass {
                report: None,
                next_due,
            };
        }
        let home = resolve::home();
        let at = At {
            locks: Locks::global(),
            root: &root,
            project_id: &project_id,
            config_dir: config.as_deref(),
            home: home.as_deref(),
        };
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

// ---- What the frontend gets -------------------------------------------------------------------------------------

/// The counts for badges (the Tasks tab's badge is `inProgress`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCounts {
    pub todo: u32,
    pub in_progress: u32,
    pub in_review: u32,
    pub blocked: u32,
    pub done: u32,
    /// Task files with a problem (not valid; being written not counted).
    pub invalid: u32,
    /// Task files being written (younger than 2 s and not valid yet).
    pub incomplete: u32,
    /// Tasks in `tasks/archive/` (TASK-000050): listed by `tasks_archived`, not in `entries`.
    pub archived: u32,
}

/// One task in the list: the fields, not the description, done-when list or log (those come with `task_show`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEntry {
    pub id: String,
    pub title: String,
    pub status: Status,
    pub assignee: Assignee,
    pub labels: Vec<String>,
    pub blocked_reason: Option<String>,
    pub refs: Vec<String>,
    pub created_by: Actor,
    pub created_at: String,
    pub updated_at: String,
    /// The last line of the task's log (the board's cards show it).
    pub last_log: Option<LogEntry>,
    /// The place in the backlog's order (0 = top) of an open task; none for a done one.
    pub rank: Option<u32>,
    /// The SHA-256 of the task file: the version an edit is checked against.
    pub sha256: String,
}

/// A project's tasks as a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksSummary {
    /// Grows by one with every change of anything derived.
    pub revision: u64,
    /// Set when there is no state; the counts are zero and the lists empty then.
    pub unavailable: Option<Unavailable>,
    pub counts: TaskCounts,
    /// The open tasks in the backlog's order (top first), then the done tasks newest first.
    pub entries: Vec<TaskEntry>,
    /// Task files that are not valid tasks, by name.
    pub files: Vec<FileProblem>,
    /// Problems of `backlog.yaml` (its usable entries still count).
    pub backlog_problems: Vec<Problem>,
}

/// What `tasks_listen`'s channel carries: project `id`'s (the session id `project_open` returned) new summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksUpdate {
    pub id: String,
    pub summary: TasksSummary,
}

/// One task in full (`task_show`, and the answer of every change): the file's name and SHA-256 (passed back with
/// `task_update`), the fields, description, done-when list, other sections and log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    pub revision: u64,
    /// In `tasks/archive/` (TASK-000050): read-only; `file` is its path in the tasks folder.
    pub archived: bool,
    #[serde(flatten)]
    pub state: TaskState,
}

/// The fields `task_update` changes; a missing one stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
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

/// Where `task_reorder` moves a task: `{ "to": "top" }`, `{ "to": "bottom" }`, or `{ "to": "todo", "index": n }` (the
/// n-th place among the todo tasks as the Todo list shows them; past the end is after the last one).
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

// ---- The derivation ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct Derived {
    unavailable: Option<Unavailable>,
    board: Option<Board>,
    /// The archived task IDs (by name only; TASK-000050).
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
        Err(e) => {
            let detail = if crate::fs::beneath::is_escape(&e) {
                "tasks/ is a link leading out of the AI workspace; it is not followed".to_owned()
            } else {
                format!("tasks/ cannot be read: {e}")
            };
            Derived::unavailable(UnavailableReason::Unreadable, Some(detail))
        }
    }
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// A task as the list shows it, at `rank` in the backlog's order.
fn entry_of(t: &TaskState, rank: Option<u32>) -> TaskEntry {
    let task = &t.task;
    TaskEntry {
        id: task.id.clone(),
        title: task.title.clone(),
        status: task.status,
        assignee: task.assignee,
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

// ---- Per project ------------------------------------------------------------------------------------------------

#[derive(Default)]
struct Sched {
    first: Option<Instant>,
    due: Option<Instant>,
    closed: bool,
}

struct Latest {
    derived: Derived,
    summary: TasksSummary,
}

struct Project {
    id: String,
    locate: Mutex<Locator>,
    sched: Mutex<Sched>,
    wake: Condvar,
    latest: Mutex<Option<Latest>>,
    /// One derivation at a time: revisions in order.
    deriving: Mutex<()>,
    /// The archive pass after each derivation (TASK-000050); none: nothing is archived (tests).
    archiver: Mutex<Option<Archiver>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Project {
    fn poke(&self) {
        let mut s = lock(&self.sched);
        let now = Instant::now();
        let first = *s.first.get_or_insert(now);
        s.due = Some((now + DEBOUNCE).min(first + MAX_DELAY));
        self.wake.notify_all();
    }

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

type Sink = Box<dyn Fn(TasksUpdate) + Send + Sync>;

struct Shared {
    projects: Mutex<HashMap<String, Arc<Project>>>,
    sink: Sink,
}

impl Shared {
    fn run(&self, project: &Project) -> (TasksSummary, Option<Duration>) {
        let _one = lock(&project.deriving);
        let locate = Arc::clone(&lock(&project.locate));
        let mut derived = derive(locate(), SystemTime::now());
        // The archive pass (TASK-000050): what it moved leaves the folder before the update is sent.
        let mut archive_due = None;
        let archiver = lock(&project.archiver).clone();
        if let (Some(archiver), Some(board)) = (archiver, derived.board.as_ref()) {
            let pass = archiver(board, &derived.archived, SystemTime::now());
            archive_due = pass.next_due.map(|d| d.min(ARCHIVE_RECHECK));
            if pass.report.is_some_and(|r| r.changed()) {
                derived = derive(locate(), SystemTime::now());
            }
        }
        let recheck = derived
            .board
            .as_ref()
            .and_then(|b| b.recheck_after_ms)
            .map(Duration::from_millis);
        let recheck = match (recheck, archive_due) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let (summary, changed) = {
            let mut latest = lock(&project.latest);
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
            (self.sink)(TasksUpdate {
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

/// The tasks state of every open project, without Tauri (tested on its own): updates go to `sink`.
pub struct TasksCore {
    shared: Arc<Shared>,
}

impl TasksCore {
    /// `sink` hears every update (from the workers' threads).
    pub fn new(sink: impl Fn(TasksUpdate) + Send + Sync + 'static) -> Self {
        Self {
            shared: Arc::new(Shared {
                projects: Mutex::new(HashMap::new()),
                sink: Box::new(sink),
            }),
        }
    }

    /// Starts keeping project `id`'s state (derived at once, in the background) with `locate`, or gives an open one
    /// the new locator and derives again. Returns the hook for the watch ([`Watches::on_tasks`]).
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
                    archiver: Mutex::new(None),
                });
                let (shared, worker) = (Arc::clone(&self.shared), Arc::clone(&p));
                let spawned = std::thread::Builder::new()
                    .name("kodare-tasks".into())
                    .spawn(move || shared.work(&worker));
                if let Err(e) = spawned {
                    crate::diag_warn!("tasks", "kodare: the tasks worker did not start: {e}");
                }
                projects.insert(id.to_owned(), Arc::clone(&p));
                p
            }
        };
        drop(projects);
        project.schedule_at(Instant::now());
        let weak: Weak<Project> = Arc::downgrade(&project);
        Arc::new(move |_change: &DecisionsChange| {
            if let Some(p) = weak.upgrade() {
                p.poke();
            }
        })
    }

    /// Gives open project `id` its archive pass (TASK-000050) and derives again. Nothing when it is not open.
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

    pub fn is_open(&self, id: &str) -> bool {
        lock(&self.shared.projects).contains_key(id)
    }

    /// A change in project `id`'s tasks folder: derive after the debounce.
    pub fn changed(&self, id: &str) {
        if let Some(p) = self.project(id) {
            p.poke();
        }
    }

    fn project(&self, id: &str) -> Option<Arc<Project>> {
        lock(&self.shared.projects).get(id).cloned()
    }

    /// Project `id`'s summary: the latest derivation, or one made now. Blocks: call it off the async runtime.
    pub fn summary(&self, id: &str) -> AppResult<TasksSummary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        if let Some(l) = lock(&project.latest).as_ref() {
            return Ok(l.summary.clone());
        }
        Ok(self.shared.run(&project).0)
    }

    /// Derives project `id` now, sends an update if anything changed and returns the summary. Blocks.
    pub fn refresh_now(&self, id: &str) -> AppResult<TasksSummary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let (summary, recheck) = self.shared.run(&project);
        if let Some(after) = recheck {
            project.schedule_at(Instant::now() + after + RECHECK_MARGIN);
        }
        Ok(summary)
    }

    /// Task `task_id` of project `id` in full, from the latest derivation (made now when there is none); a task the
    /// folder does not hold is looked for in the archive (read now, marked `archived`).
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
            return Ok(TaskDetail {
                revision,
                archived: true,
                state,
            });
        }
        let Some(b) = &l.derived.board else {
            return Err(AppError::Unavailable(match &l.derived.unavailable {
                Some(Unavailable {
                    detail: Some(d), ..
                }) => d.clone(),
                Some(Unavailable {
                    reason: UnavailableReason::NoFolder,
                    ..
                }) => "the AI workspace has no tasks/ folder".to_owned(),
                _ => "the AI workspace cannot be read".to_owned(),
            }));
        };
        let state = b
            .task(task_id)
            .ok_or_else(|| AppError::NotFound(task_id.to_owned()))?
            .clone();
        Ok(TaskDetail {
            revision: l.summary.revision,
            archived: false,
            state,
        })
    }

    /// The AI workspace of `project` as it resolves now.
    fn aiws(project: &Project) -> AppResult<PathBuf> {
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

    /// Archived task `task_id` of `project`, read now.
    fn archived_task(&self, project: &Project, task_id: &str) -> AppResult<TaskState> {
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

    /// Project `id`'s archived tasks (TASK-000050, the Tasks tab's Archived list): read now from `tasks/archive/`,
    /// newest change first; a file that is not a valid task is left out. Blocks: call it off the async runtime.
    pub fn archived(&self, id: &str) -> AppResult<Vec<TaskEntry>> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let aiws = Self::aiws(&project)?;
        match archive::archived(&aiws, Path::new(TASKS_DIR)) {
            Ok(tasks) => Ok(tasks.iter().map(|t| entry_of(t, None)).collect()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(AppError::Io(format!("tasks/archive cannot be read: {e}"))),
        }
    }
}

impl Drop for TasksCore {
    fn drop(&mut self) {
        for (_, p) in lock(&self.shared.projects).drain() {
            p.close();
        }
    }
}

// ---- The user's changes -----------------------------------------------------------------------------------------

/// Where the project's files and Kodare's settings are, for a write: the project's canonical `root` and UUID,
/// Kodare's config directory and `$HOME` (the AI workspace's resolver), and the lock set its gate uses.
pub struct At<'a> {
    pub locks: &'a Locks,
    pub root: &'a Path,
    pub project_id: &'a uuid::Uuid,
    pub config_dir: Option<&'a Path>,
    pub home: Option<&'a Path>,
}

fn app_error(e: TaskError) -> AppError {
    match e {
        TaskError::NotFound(id) => AppError::NotFound(id),
        TaskError::Changed(m) => AppError::Changed(m),
        TaskError::Io(m) => AppError::Io(m),
        other => AppError::Invalid(other.to_string()),
    }
}

/// The AI workspace as it resolves now, through Kodare's write gate (the tasks folder made when missing and
/// `create`); then `f` on it. With `create` the protocol's README is written too where it is missing
/// ([`ensure_readme`], best effort: the task is what was asked for).
fn gated<T>(
    at: &At<'_>,
    create: bool,
    f: impl FnOnce(&Folder) -> Result<T, TaskError>,
) -> AppResult<T> {
    let status = crate::aiws::resolve_at(at.root, at.project_id, at.config_dir, at.home);
    let folder = folder::gate_with(at.locks, &status, at.project_id, at.root, create)
        .map_err(|r| r.into_error())?;
    let done = f(&folder).map_err(app_error)?;
    if create {
        if let Err(e) = ensure_readme(&status.canonical) {
            crate::diag_warn!("tasks", "kodare: the tasks README was not written: {e}");
        }
    }
    Ok(done)
}

/// Writes the task protocol `tasks/README.md` ([`templates::TASKS_README`]) into the AI workspace `aiws` (its
/// canonical path) when its `tasks/` folder exists and nothing is at the README's path (T-TASK-f): `kodare-task new`
/// and Kodare's quick-add make a missing `tasks/` without it, while "Initialize structure" makes both. Create-only,
/// like every template: an existing file — the user's, an edited one, an older version — is never touched, and
/// nothing beneath the folder is followed out of the AI workspace. Callers have passed the AI workspace's write gate
/// (the worklog's ensure at project open and Claude start, the quick-add). Ok(false) when nothing was written: the
/// file was there, or there is no `tasks/` folder.
pub fn ensure_readme(aiws: &Path) -> std::io::Result<bool> {
    let path = aiws.join(templates::TASKS_README.rel());
    match templates::create_new(aiws, &path, templates::TASKS_README.content) {
        Err(e) if matches!(e.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR)) => Ok(false),
        other => other,
    }
}

/// Quick-add: a new todo task titled `title`, created by the user and assigned to Claude, at the bottom of the
/// backlog (the top when `top`). Makes `tasks/` when it is missing.
pub fn create_at(at: &At<'_>, title: &str, top: bool, now: SystemTime) -> AppResult<TaskState> {
    let draft = Draft {
        title: title.to_owned(),
        ..Draft::default()
    };
    gated(at, true, |f| ops::create(f, &draft, Actor::User, top, now))
}

/// The user's edit of `task_id`'s fields, refused (`Changed`) unless the file still hashes to `expected_sha256`.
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

/// The user moves `task_id` to `status` (a reason needed for `blocked`).
pub fn set_status_at(
    at: &At<'_>,
    task_id: &str,
    status: Status,
    reason: Option<String>,
    now: SystemTime,
) -> AppResult<TaskState> {
    let change = Change::Set { status, reason };
    gated(at, false, |f| {
        ops::change(f, task_id, &change, Actor::User, now)
    })
}

/// The user's comment on `task_id`: a log line by `user`.
pub fn comment_at(at: &At<'_>, task_id: &str, text: &str, now: SystemTime) -> AppResult<TaskState> {
    let change = Change::Note {
        text: text.to_owned(),
    };
    gated(at, false, |f| {
        ops::change(f, task_id, &change, Actor::User, now)
    })
}

/// The user moves `task_id` in the backlog's order; only `backlog.yaml` is written. Answers the new order.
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

/// The user moves done task `task_id` into the archive (TASK-000050).
pub fn archive_at(at: &At<'_>, task_id: &str, now: SystemTime) -> AppResult<()> {
    gated(at, false, |f| ops::archive(f, task_id, now).map(drop))
}

/// The user deletes `task_id` (its ID never used again), refused (`Changed`) when `expected_sha256` is given and the
/// file no longer hashes to it.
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

// ---- The app's state and commands -------------------------------------------------------------------------------

/// The managed tasks state: the core and the listening pages' channels (one per webview).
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

    /// Webview `label`'s page is (re)loading or closed: its channel goes, the other windows' stay.
    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }

    /// Keeps open project `id`'s tasks state from now on: its locator, and the watch's hook (after
    /// `Watches::sync_decisions`, which places the tasks watch too, at project open).
    pub fn open(&self, registry: &Registry, watches: &Watches, id: &str) {
        let (Ok(root), Ok(project_id)) = (registry.root(id), registry.project_id(id)) else {
            return;
        };
        let hook = self.core.open(id, app_locator(root.clone(), project_id));
        self.core.set_archiver(id, app_archiver(root, project_id));
        watches.on_tasks(id, hook);
    }

    /// Project `id` closed.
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

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Io(format!("tasks: {e}")))?
}

/// Runs the write `f` for open project `id` off the main thread, then derives the project's tasks at once (the UI
/// does not wait for inotify) and answers `then` of the result.
async fn write<T: Send + 'static, R: Send + 'static>(
    registry: &Registry,
    watches: &Watches,
    tasks: &Tasks,
    id: String,
    f: impl FnOnce(&At<'_>) -> AppResult<T> + Send + 'static,
    then: impl FnOnce(&TasksCore, &str, T) -> AppResult<R> + Send + 'static,
) -> AppResult<R> {
    let core = tasks.ensure(registry, watches, &id)?;
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    blocking(move || {
        let config_dir = crate::paths::config_dir();
        let home = resolve::home();
        let at = At {
            locks: Locks::global(),
            root: &root,
            project_id: &project_id,
            config_dir: config_dir.as_deref(),
            home: home.as_deref(),
        };
        let written = f(&at)?;
        core.refresh_now(&id)?;
        then(&core, &id, written)
    })
    .await
}

/// The written task as the state now shows it (the file written is the one derived, unless someone wrote again).
fn detail_of(core: &TasksCore, id: &str, written: TaskState) -> AppResult<TaskDetail> {
    let shown = core.show(id, &written.task.id);
    Ok(shown.unwrap_or(TaskDetail {
        revision: 0,
        archived: false,
        state: written,
    }))
}

/// Registers the calling page's receiver for tasks updates (any open project's; no event permission). Each webview
/// has its own (the main window, the Tasks window).
#[tauri::command]
pub fn tasks_listen<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    tasks: tauri::State<'_, Tasks>,
    on_change: Channel<TasksUpdate>,
) {
    tasks.listeners.listen(webview.label(), on_change);
}

/// Project `id`'s tasks summary: counts and entries in board order. `fresh`: the user's Refresh — derived now.
#[tauri::command]
pub async fn tasks_list(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    fresh: Option<bool>,
) -> AppResult<TasksSummary> {
    let core = tasks.ensure(&registry, &watches, &id)?;
    blocking(move || {
        if fresh == Some(true) {
            core.refresh_now(&id)
        } else {
            core.summary(&id)
        }
    })
    .await
}

/// Task `task_id` of project `id` in full: fields, description, done-when list, log, and its SHA-256 (passed back
/// with `task_update`). `NotFound` when there is no such valid task.
#[tauri::command]
pub async fn task_show(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
) -> AppResult<TaskDetail> {
    let core = tasks.ensure(&registry, &watches, &id)?;
    blocking(move || core.show(&id, &task_id)).await
}

/// The user's edit of task `task_id`'s fields (title, assignee, labels, refs, blocked reason, description, done-when
/// list), checked against `expected_sha256` — the version the edit started from: `Changed` when the file changed
/// since (nothing written). Logged as `user`.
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

/// The user moves task `task_id` to `status` (`reason`: needed for `blocked`, optional otherwise); logged as `user`.
#[tauri::command]
pub async fn task_set_status(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
    status: Status,
    reason: Option<String>,
) -> AppResult<TaskDetail> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| set_status_at(at, &task_id, status, reason, SystemTime::now()),
        detail_of,
    )
    .await
}

/// The user moves open task `task_id` in the backlog's order (`position`: top, bottom, or an index in the Todo
/// list); only `backlog.yaml` is written. Answers the new summary.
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

/// The user's comment on task `task_id`: one log line by `user` (line breaks become spaces).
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

/// Quick-add: a new todo task `title` in project `id`, created by the user and assigned to Claude, at the bottom of
/// the backlog (`top`: at the top). Makes `tasks/` when it is missing.
#[tauri::command]
pub async fn task_create(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    title: String,
    top: Option<bool>,
) -> AppResult<TaskDetail> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| create_at(at, &title, top == Some(true), SystemTime::now()),
        detail_of,
    )
    .await
}

/// The user moves done task `task_id` into `tasks/archive/<year>/` (TASK-000050): the file unchanged; refused unless
/// the task is done. Answers the new summary.
#[tauri::command]
pub async fn task_archive(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
    task_id: String,
) -> AppResult<TasksSummary> {
    write(
        &registry,
        &watches,
        &tasks,
        id,
        move |at| archive_at(at, &task_id, SystemTime::now()),
        |core, id, ()| core.summary(id),
    )
    .await
}

/// The user deletes task `task_id` after confirming it (TASK-000050): its ID is recorded in `tasks/deleted.yaml` (never
/// used again), its file removed and the ID taken out of the backlog's order. `expected_sha256`: the version the user
/// confirmed — `Changed` when the file changed since (nothing deleted). Answers the new summary.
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

/// Project `id`'s archived tasks (TASK-000050), read now from `tasks/archive/`, newest change first (read-only).
#[tauri::command]
pub async fn tasks_archived(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    tasks: tauri::State<'_, Tasks>,
    id: String,
) -> AppResult<Vec<TaskEntry>> {
    let core = tasks.ensure(&registry, &watches, &id)?;
    blocking(move || core.archived(&id)).await
}
