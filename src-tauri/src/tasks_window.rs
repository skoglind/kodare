//! The Tasks window with the kanban board, built like the Decision Inbox window ([`crate::inbox`]).
//! - It loads the same page (`index.html?mode=tasks`) with a minimal capability
//!   (`capabilities/tasks-window.json`): the tasks, their edits and comments, the board's order; no
//!   files, terminals or settings, and no new tasks.
//! - It follows the main window's active project unless the user pinned one; an open request may
//!   name another.
//! - Closing it never closes Kodare. What is half-written there is kept as drafts
//!   ([`crate::window_forms`]); its page asks about task edits it could not keep.

use kodare_core::sync::lock;
use std::sync::Mutex;

use kodare_core::tasks::model::is_task_id;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::inbox::{InboxHub, OpenNow};
use crate::main_window::MainWindowEvent;
use crate::side_page::SideProject;
use crate::side_page::{Side, SideSnapshot};
use crate::side_window::SideWindow;
use crate::window_forms::{KeepAsk, WindowForms};

/// Its capability is scoped to this label.
pub const TASKS_WINDOW: &str = "tasks";
pub const TASKS_URL: &str = "index.html?mode=tasks";
/// Logical pixels: two columns of cards still fit, the rest scrolls.
pub const TASKS_MIN: (f64, f64) = (420.0, 320.0);
/// Always this: no project in the title.
pub const TITLE: &str = "Tasks — Kodare";

/// "Show this project", once: `seq` grows with each request.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksWindowRequest {
    pub seq: u64,
    /// Its session id, from the main window.
    pub project_id: Option<String>,
    /// A canonical root from the command line, matched once that project is open.
    pub root: Option<String>,
}

pub type TasksWindowSnapshot = SideSnapshot<TasksWindowRequest>;

/// Shared state, without Tauri but for the channel, so it can be tested.
#[derive(Default)]
pub struct TasksWindowHub {
    inner: Mutex<HubInner>,
}

/// A task the window holds unsaved edits of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEditRef {
    pub project_id: String,
    pub task_id: String,
}

/// More are ignored.
pub const MAX_EDITS: usize = 200;

#[derive(Default)]
struct HubInner {
    side: Side<TasksWindowRequest>,
    /// Unsaved in the window's page.
    edits: Vec<TaskEditRef>,
}

impl TasksWindowHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HubInner> {
        lock(&self.inner)
    }

    /// An active id that is not among `projects` counts as none.
    pub fn sync(&self, projects: Vec<SideProject>, active: Option<String>) {
        self.lock().side.sync(projects, active);
    }

    pub fn set_always_on_top(&self, always_on_top: bool) {
        self.lock().side.set_always_on_top(always_on_top);
    }

    pub fn set_keep_drafts(&self, on: bool) {
        self.lock().side.set_keep_drafts(on);
    }

    /// False when no page listens.
    pub fn ask_keep(&self, ask: KeepAsk) -> bool {
        self.lock().side.ask_keep(ask)
    }

    /// By session id or root; neither: the active one. Says whether to open the window now or once
    /// Kodare has started.
    pub fn request_open(&self, project_id: Option<String>, root: Option<String>) -> OpenNow {
        self.lock().side.request(|seq| TasksWindowRequest {
            seq,
            project_id,
            root,
        })
    }

    /// From `setup`; true when a request arrived before.
    pub fn start(&self) -> bool {
        self.lock().side.start()
    }

    /// Gets the snapshot at once; replaces an earlier channel.
    pub fn listen(&self, channel: Channel<TasksWindowSnapshot>) {
        self.lock().side.listen(channel);
    }

    /// The page is reloading or the window closed. True when it held unsaved task edits: the main
    /// window is told they are gone.
    pub fn page_loading(&self) -> bool {
        let mut inner = self.lock();
        inner.side.page_loading();
        !std::mem::take(&mut inner.edits).is_empty()
    }

    pub fn edits(&self) -> Vec<TaskEditRef> {
        self.lock().edits.clone()
    }

    /// Only of open projects, at most [`MAX_EDITS`]; returns the list as kept.
    pub fn set_edits(&self, edits: Vec<TaskEditRef>) -> Vec<TaskEditRef> {
        let mut inner = self.lock();
        let edits: Vec<TaskEditRef> = edits
            .into_iter()
            .filter(|e| is_task_id(&e.task_id) && inner.side.has_project(&e.project_id))
            .take(MAX_EDITS)
            .collect();
        inner.edits.clone_from(&edits);
        edits
    }

    /// True when it may close now; false when its page was asked, which closes it with `tasks_window_close`.
    pub fn close_requested(&self, unsettled: bool) -> bool {
        self.lock().side.close_requested(unsettled)
    }

    pub fn snapshot(&self) -> TasksWindowSnapshot {
        self.lock().side.snapshot()
    }

    /// Opens a card's task as a document in the main window. Refused unless the project is open
    /// there and the id is a task ID (`TASK-` and six digits, not all zero).
    pub fn open_task_event(&self, project_id: &str, task_id: &str) -> AppResult<MainWindowEvent> {
        if !self.lock().side.has_project(project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        if !is_task_id(task_id) || task_id == "TASK-000000" {
            return Err(AppError::Invalid("not a task ID".into()));
        }
        Ok(MainWindowEvent::OpenTask {
            project_id: project_id.to_owned(),
            task_id: task_id.to_owned(),
        })
    }
}

/// `--tasks` before a `--`.
pub fn wants_tasks_window<S: AsRef<std::ffi::OsStr>>(args: &[S]) -> bool {
    kodare_core::cli::has_switch(args, "--tasks")
}

pub static WINDOW: SideWindow = SideWindow {
    label: TASKS_WINDOW,
    url: TASKS_URL,
    min_size: TASKS_MIN,
    name: "the Tasks window",
    log_source: "tasks-window",
    part: |s| &mut s.tasks_window,
    title: |_| TITLE.to_owned(),
    start: |app| app.state::<TasksWindowHub>().start(),
    set_always_on_top: |app, on| app.state::<TasksWindowHub>().set_always_on_top(on),
    close_requested: |app| {
        let unsettled = app.state::<WindowForms>().unsettled(TASKS_WINDOW);
        app.state::<TasksWindowHub>().close_requested(unsettled)
    },
    page_gone,
};

/// Its unsaved edits go with it: the main window is told.
fn page_gone(app: &AppHandle) {
    if app.state::<TasksWindowHub>().page_loading() {
        app.state::<InboxHub>()
            .send_to_main(MainWindowEvent::TaskEdits { edits: Vec::new() });
    }
}

/// On project `project_id`, else the active one.
#[tauri::command(async)]
pub fn tasks_window_open(app: AppHandle, project_id: Option<String>) -> AppResult<()> {
    app.state::<TasksWindowHub>().request_open(project_id, None);
    WINDOW.open(&app, true)
}

/// The projects, the open request and the options are sent at once.
#[tauri::command]
pub fn tasks_window_listen(
    hub: tauri::State<'_, TasksWindowHub>,
    on_change: Channel<TasksWindowSnapshot>,
) {
    hub.listen(on_change);
}

/// Applied and saved.
#[tauri::command(async)]
pub fn tasks_window_options_set(app: AppHandle, always_on_top: bool) -> AppResult<()> {
    WINDOW.keep_on_top(&app, always_on_top)
}

/// Kodare goes on.
#[tauri::command(async)]
pub fn tasks_window_close(app: AppHandle) {
    WINDOW.close(&app);
}

/// The whole list, on every change, for Kodare's close question.
#[tauri::command]
pub fn tasks_window_edited(app: AppHandle, edits: Vec<TaskEditRef>) {
    let edits = app.state::<TasksWindowHub>().set_edits(edits);
    app.state::<InboxHub>()
        .send_to_main(MainWindowEvent::TaskEdits { edits });
}

/// As a document in the main window, which comes to the front.
#[tauri::command]
pub fn tasks_window_open_task(
    app: AppHandle,
    project_id: String,
    task_id: String,
) -> AppResult<()> {
    let event = app
        .state::<TasksWindowHub>()
        .open_task_event(&project_id, &task_id)?;
    if !app.state::<InboxHub>().send_to_main(event) {
        return Err(AppError::Unavailable(
            "Kodare's main window is not ready".into(),
        ));
    }
    crate::window::raise_main(&app);
    Ok(())
}
