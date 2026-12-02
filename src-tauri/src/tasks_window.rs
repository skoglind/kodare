//! The Tasks window with the kanban board (T-TASK-e; D-200, spec T-TASK-00 "The Tasks window"), built like the
//! Decision Inbox window ([`crate::inbox`], D-165 / T-M7-06).
//!
//! A webview window of the running Kodare, label [`TASKS_WINDOW`], never a second process: the same backend state,
//! write gate and lock as the main window. It loads the same frontend in its `tasks` mode (`index.html?mode=tasks`)
//! and has its own minimal capability (`capabilities/tasks-window.json`): reading the tasks, the board's two changes
//! (a task's status, the backlog's order), the task pane's edits (a task's fields, a comment; TASK-000053) and its own
//! window commands here — nothing of the files, terminals or settings, and no task is created from it.
//!
//! - **Opened** from the main window (`tasks_window_open`: the Tasks widget's and tab's "Open Tasks window"), by
//!   `kodare --tasks [<project path>]` (the single-instance hand-over forwards it, [`crate::cli`]), and at start when
//!   it was open last time and its "Open at start" option is on. At most one: a second open focuses it.
//! - **Which project:** the main window's open projects and active tab come with `inbox_sync` (one report for both
//!   secondary windows); the window gets them over its channel ([`TasksWindowSnapshot`]) and follows the active
//!   project unless the user pinned one. An open request carries a project (the widget's) or a root (the command
//!   line's), numbered: the window switches to it once.
//! - **Geometry** as the Inbox window's (D-164; [`crate::inbox::place_and_show`], [`crate::inbox::measure`]): saved in
//!   `app.json` (`tasksWindow`).
//! - **Closing it** never closes Kodare; closing Kodare closes it and keeps "open" for "Open at start".
//! - **A card opens its task** in the window, beside the board (TASK-000053, frontend only); the pane's "Open in main
//!   window" opens it as the `task:` document there (`tasks_window_open_task`, over the main window's channel of the
//!   Inbox hub, [`InboxMainEvent::OpenTask`]).
//! - **Title:** always [`TITLE`] ("Tasks — Kodare"; the user, TASK-000053), not the project's folder name.

use std::sync::Mutex;

use kodare_core::tasks::model::is_task_id;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

use crate::app_state::AppStateStore;
use crate::error::{AppError, AppResult};
use crate::inbox::{InboxHub, InboxMainEvent, InboxProject, OpenNow};
use crate::window::MAIN_WINDOW;

/// The Tasks window's label (its capability is scoped to it).
pub const TASKS_WINDOW: &str = "tasks";
/// The page it loads: the app's own page in its tasks mode.
pub const TASKS_URL: &str = "index.html?mode=tasks";
/// Its smallest size (logical pixels): two columns of cards still fit, the rest scrolls.
pub const TASKS_MIN: (f64, f64) = (420.0, 320.0);
/// The title without a project.
pub const TITLE: &str = "Tasks — Kodare";

/// "Show this project": the window switches to it once (`seq` grows with each request).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksWindowRequest {
    pub seq: u64,
    /// The project's session id (from the main window).
    pub project_id: Option<String>,
    /// A canonical project root (from the command line); matched once that project is open.
    pub root: Option<String>,
}

/// What the Tasks window's channel carries: everything it needs, whole, on every change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksWindowSnapshot {
    /// The main window's open projects in tab order.
    pub projects: Vec<InboxProject>,
    /// The main window's active project.
    pub active: Option<String>,
    /// The latest open request.
    pub request: Option<TasksWindowRequest>,
    pub always_on_top: bool,
    pub reopen_at_start: bool,
}

/// The Tasks window's shared state: the projects, the open request, its options and its channel. Tauri-free apart
/// from the channel, so it is unit-tested (`tests/tasks_window.rs`).
#[derive(Default)]
pub struct TasksWindowHub {
    inner: Mutex<HubInner>,
}

#[derive(Default)]
struct HubInner {
    projects: Vec<InboxProject>,
    active: Option<String>,
    request: Option<TasksWindowRequest>,
    seq: u64,
    always_on_top: bool,
    reopen_at_start: bool,
    listener: Option<Channel<TasksWindowSnapshot>>,
    started: bool,
    open_at_start: bool,
}

impl HubInner {
    fn snapshot(&self) -> TasksWindowSnapshot {
        TasksWindowSnapshot {
            projects: self.projects.clone(),
            active: self.active.clone(),
            request: self.request.clone(),
            always_on_top: self.always_on_top,
            reopen_at_start: self.reopen_at_start,
        }
    }

    fn send(&mut self) {
        let snapshot = self.snapshot();
        let sent = self
            .listener
            .as_ref()
            .is_some_and(|channel| channel.send(snapshot).is_ok());
        if !sent {
            self.listener = None;
        }
    }
}

impl TasksWindowHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HubInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The main window's open projects and its active one (an active id that is not among them counts as none).
    pub fn sync(&self, projects: Vec<InboxProject>, active: Option<String>) {
        let mut inner = self.lock();
        inner.active = active.filter(|a| projects.iter().any(|p| p.id == *a));
        inner.projects = projects;
        inner.send();
    }

    /// The window's two options as loaded or set.
    pub fn set_options(&self, always_on_top: bool, reopen_at_start: bool) {
        let mut inner = self.lock();
        inner.always_on_top = always_on_top;
        inner.reopen_at_start = reopen_at_start;
        inner.send();
    }

    /// Asks the window to show a project (by session id or root; neither: the active one) and says whether to open it
    /// now or once Kodare has started. Numbered so the window acts on each request once.
    pub fn request_open(&self, project_id: Option<String>, root: Option<String>) -> OpenNow {
        let mut inner = self.lock();
        inner.seq += 1;
        inner.request = Some(TasksWindowRequest {
            seq: inner.seq,
            project_id,
            root,
        });
        inner.send();
        if inner.started {
            OpenNow::Now
        } else {
            inner.open_at_start = true;
            OpenNow::AtStart
        }
    }

    /// Kodare has started (`setup`); true when a request arrived before (the window is to open now).
    pub fn start(&self) -> bool {
        let mut inner = self.lock();
        inner.started = true;
        std::mem::take(&mut inner.open_at_start)
    }

    /// The window's page listens; it gets the current snapshot at once (a later call replaces the channel).
    pub fn listen(&self, channel: Channel<TasksWindowSnapshot>) {
        let mut inner = self.lock();
        inner.listener = Some(channel);
        inner.send();
    }

    /// The window's page is (re)loading or the window closed: its channel is gone.
    pub fn page_loading(&self) {
        self.lock().listener = None;
    }

    pub fn snapshot(&self) -> TasksWindowSnapshot {
        self.lock().snapshot()
    }

    /// A card's "open the task": the event for the main window, refused unless the project is open there and the id
    /// is a task ID the frontend opens (`TASK-` and six digits, not all zero): it becomes a main-window document.
    pub fn open_task_event(&self, project_id: &str, task_id: &str) -> AppResult<InboxMainEvent> {
        if !self.lock().projects.iter().any(|p| p.id == project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        if !is_task_id(task_id) || task_id == "TASK-000000" {
            return Err(AppError::Invalid("not a task ID".into()));
        }
        Ok(InboxMainEvent::OpenTask {
            project_id: project_id.to_owned(),
            task_id: task_id.to_owned(),
        })
    }
}

/// Whether a command line asks for the Tasks window (`--tasks`, before a `--`).
pub fn wants_tasks_window<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .take_while(|a| *a != "--")
        .any(|a| a == "--tasks")
}

fn report(what: &str, r: tauri::Result<()>) {
    if let Err(e) = r {
        crate::diag_warn!(
            "tasks-window",
            "kodare: could not {what} the Tasks window: {e}"
        );
    }
}

fn save<R: Runtime>(app: &AppHandle<R>) {
    let saved =
        crate::paths::ensure_config_dir().and_then(|dir| app.state::<AppStateStore>().save(&dir));
    if let Err(e) = saved {
        crate::diag_warn!(
            "tasks-window",
            "kodare: could not save the Tasks window's state: {e}"
        );
    }
}

/// Opens the Tasks window (or brings it to the front). Created hidden, placed, then shown (F-M0-18).
pub fn open<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(TASKS_WINDOW) {
        report("unminimize", window.unminimize());
        report("show", window.show());
        report("focus", window.set_focus());
        return Ok(());
    }
    let store = app.state::<AppStateStore>();
    let saved = store.tasks_window().unwrap_or_default();
    // T-THEME-c: built in the effective theme (canvas, GTK theme, `<html data-theme>` before the page paints).
    let theme = crate::appearance::current(app);
    let window = WebviewWindowBuilder::new(app, TASKS_WINDOW, WebviewUrl::App(TASKS_URL.into()))
        .title(TITLE)
        .inner_size(saved.width, saved.height)
        .min_inner_size(TASKS_MIN.0, TASKS_MIN.1)
        .resizable(true)
        .visible(false)
        .always_on_top(saved.always_on_top)
        .background_color(theme.canvas())
        .theme(Some(theme.native()))
        .initialization_script(theme.init_script())
        .build()
        .map_err(|e| AppError::Io(format!("could not open the Tasks window: {e}")))?;
    crate::inbox::place_and_show(app, &window, &saved, &report);
    // A crash of its page's web process reloads it (T-INV-16).
    crate::crash::watch_page(&window);
    store.update_tasks_window(|s| s.open = true);
    save(app);
    Ok(())
}

/// Records the window's geometry.
fn track<R: Runtime>(window: &Window<R>) {
    let measured = crate::inbox::measure(window);
    window
        .state::<AppStateStore>()
        .update_tasks_window(|s| measured.apply(s));
}

/// Window events of the Tasks window (called from [`crate::window::on_window_event`]).
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. } => track(window),
        // The user closed it (Kodare's own exit destroys it without this event): not open at the next start.
        WindowEvent::CloseRequested { .. } => {
            track(window);
            window
                .state::<AppStateStore>()
                .update_tasks_window(|s| s.open = false);
            save(window.app_handle());
        }
        WindowEvent::Destroyed => {
            window.state::<TasksWindowHub>().page_loading();
            window
                .state::<crate::tasks::Tasks>()
                .page_loading(TASKS_WINDOW);
            window
                .state::<crate::appearance::Appearance>()
                .page_loading(TASKS_WINDOW);
        }
        _ => {}
    }
}

/// At Kodare's exit (after `app.json` was written): closes the Tasks window, keeping its "open" state.
pub fn close_at_exit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(TASKS_WINDOW) {
        report("close", window.destroy());
    }
}

/// At start (`setup`, after the main window is shown): opens the window when `--tasks` asked for it, or when it was
/// open last time and "Open at start" is on.
pub fn at_start<R: Runtime>(app: &AppHandle<R>) {
    let hub = app.state::<TasksWindowHub>();
    let saved = app
        .state::<AppStateStore>()
        .tasks_window()
        .unwrap_or_default();
    hub.set_options(saved.always_on_top, saved.reopen);
    let requested = hub.start();
    if requested || (saved.open && saved.reopen) {
        if let Err(e) = open(app) {
            crate::diag_warn!("tasks-window", "kodare: {e}");
        }
    } else if saved.open {
        // Not reopened: it is closed now.
        app.state::<AppStateStore>()
            .update_tasks_window(|s| s.open = false);
    }
}

// ---- Commands -----------------------------------------------------------------------------------------------------

/// Main window: opens the Tasks window (or focuses it) on project `project_id` (the widget's), else the active one.
#[tauri::command(async)]
pub fn tasks_window_open<R: Runtime>(
    app: AppHandle<R>,
    project_id: Option<String>,
) -> AppResult<()> {
    app.state::<TasksWindowHub>().request_open(project_id, None);
    open(&app)
}

/// Tasks window: its receiver for the projects, the open requests and its options (sent at once).
#[tauri::command]
pub fn tasks_window_listen(
    hub: tauri::State<'_, TasksWindowHub>,
    on_change: Channel<TasksWindowSnapshot>,
) {
    hub.listen(on_change);
}

/// Tasks window: its options — keep it above other windows, open it at start when it was open — applied and saved.
#[tauri::command(async)]
pub fn tasks_window_options_set<R: Runtime>(
    app: AppHandle<R>,
    always_on_top: bool,
    reopen_at_start: bool,
) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(TASKS_WINDOW) {
        window
            .set_always_on_top(always_on_top)
            .map_err(|e| AppError::Io(format!("could not keep the window on top: {e}")))?;
    }
    app.state::<AppStateStore>().update_tasks_window(|s| {
        s.always_on_top = always_on_top;
        s.reopen = reopen_at_start;
    });
    app.state::<TasksWindowHub>()
        .set_options(always_on_top, reopen_at_start);
    save(&app);
    Ok(())
}

/// Tasks window: Ctrl+W — closes it (Kodare goes on).
#[tauri::command(async)]
pub fn tasks_window_close<R: Runtime>(app: AppHandle<R>) {
    if let Some(window) = app.get_webview_window(TASKS_WINDOW) {
        report("close", window.close());
    }
}

/// Tasks window: a card's task, opened as its document in the main window (which comes to the front).
#[tauri::command]
pub fn tasks_window_open_task<R: Runtime>(
    app: AppHandle<R>,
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
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        if let Err(e) = main.set_focus() {
            crate::diag_warn!(
                "tasks-window",
                "kodare: could not bring the main window to the front: {e}"
            );
        }
    }
    Ok(())
}
