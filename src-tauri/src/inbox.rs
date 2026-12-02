//! The Decision Inbox as a window of its own (T-M7-06; D-160 (a), D-164; AC-M7-09, -11, -12).
//!
//! A second webview window, label [`INBOX_WINDOW`], of the running Kodare — never a second process: the same backend
//! state, write gate and lock as the main window. It loads the same frontend in its `inbox` mode
//! (`index.html?mode=inbox`) and has its own minimal capability (`capabilities/decisions-window.json`): the decision
//! commands and its own window commands here, nothing of the files, terminals or settings.
//!
//! - **Opened** from the main window (`inbox_open`: the Decisions widget's "Open Inbox window"), by
//!   `kodare --decisions [<project path>]` (the single-instance hand-over forwards it, [`crate::cli`]), by the desktop
//!   action "Decision Inbox" (the same command line), and at start when it was open last time and its "Open at start"
//!   option is on. At most one: a second open focuses it.
//! - **Which project:** the main window reports its open projects and the active tab (`inbox_sync`, on every change);
//!   the window gets them over its channel ([`InboxSnapshot`]) and follows the active project unless the user pinned
//!   one. An open request carries a project (the widget's) or a root (the command line's) as a numbered
//!   [`InboxRequest`]: the window switches to it once.
//! - **Geometry** (D-164): created hidden, then given its saved size, position and maximized state, then shown
//!   (F-M0-18). The position is used only while the monitor it was on is still there and the window's top-left corner
//!   is on that monitor's work area ([`placement`]); otherwise it is centered on the main window's monitor. Under
//!   Wayland the compositor places windows itself; the size is still restored. Tracked in `app.json` ([`AppStateStore`]).
//! - **Closing it** never closes Kodare (its "open" state is recorded false). Closing Kodare closes it, and it keeps
//!   "open" so "Open at start" can bring it back.
//! - **Unsent answers** (T-M7-07, D-188): the window reports the decisions it holds an unsent answer for
//!   (`inbox_drafts`). Closing the window then asks first (its page is told over its channel, `closeAsked`); the
//!   main window gets the list over its own channel (`inbox_main_listen`) and names them in Kodare's close question.
//! - **File links** (T-M7-07): a project file named in a decision opens in the main window's Documents
//!   (`inbox_open_file` → the main window's channel); the main window reads it through its own path guard.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};

use crate::app_state::{AppStateStore, InboxWindowState};
use crate::error::{AppError, AppResult};
use crate::window::MAIN_WINDOW;

/// The Decision Inbox window's label (its capability is scoped to it).
pub const INBOX_WINDOW: &str = "decisions";
/// The page it loads: the app's own page in its inbox mode.
pub const INBOX_URL: &str = "index.html?mode=inbox";
/// Its smallest size (logical pixels): the list alone, or one decision, still fits.
pub const INBOX_MIN: (f64, f64) = (360.0, 320.0);
/// How much of the window's top-left corner must lie on the saved monitor's work area for the saved position to count.
const CORNER: (i32, i32) = (48, 32);
/// The title without a project.
pub const TITLE: &str = "Decisions — Kodare";

/// An open project as the main window has it (its session id, the tab label, the canonical root).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxProject {
    pub id: String,
    pub name: String,
    pub root: String,
}

/// "Show this project": the window switches to it once (`seq` grows with each request).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxRequest {
    pub seq: u64,
    /// The project's session id (from the main window).
    pub project_id: Option<String>,
    /// A canonical project root (from the command line); matched once that project is open.
    pub root: Option<String>,
    /// The decision to select (the main window's close question shows an unsent answer).
    pub decision_id: Option<String>,
}

/// A decision the Inbox window holds an unsent answer for (`inbox_drafts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxDraft {
    pub project_id: String,
    pub decision_id: String,
    /// The decision's title, for the close question (shortened, control characters dropped).
    pub title: String,
}

/// What the main window's Inbox channel (`inbox_main_listen`) carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum InboxMainEvent {
    /// The Inbox window's unsent answers now (whole).
    Drafts { drafts: Vec<InboxDraft> },
    /// Open a task as its document (a card of the Tasks window, T-TASK-e).
    #[serde(rename_all = "camelCase")]
    OpenTask { project_id: String, task_id: String },
    /// Open a project file in Documents, at `line` when given (a link in a decision shown in the Inbox window).
    #[serde(rename_all = "camelCase")]
    OpenFile {
        project_id: String,
        path: String,
        line: Option<u32>,
    },
    /// Open a decision (its desktop notification was clicked, D-187).
    #[serde(rename_all = "camelCase")]
    OpenDecision {
        project_id: String,
        decision_id: String,
    },
    /// Make a project the active one (a clicked notification that Claude Code asks or waits there, T-INV-19).
    #[serde(rename_all = "camelCase")]
    ShowProject { project_id: String },
    /// Open Settings › Project › Decisions (the Inbox window's auto mode chip, T-INV-48).
    #[serde(rename_all = "camelCase")]
    OpenSettings { project_id: String },
}

/// At most this many unsent answers are kept (a decision folder has few open ones; the rest is ignored).
pub const MAX_DRAFTS: usize = 200;
/// The longest relative path `inbox_open_file` passes on (bytes).
const MAX_PATH: usize = 4096;

/// What the Inbox window's channel carries: everything it needs, whole, on every change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxSnapshot {
    /// The main window's open projects in tab order.
    pub projects: Vec<InboxProject>,
    /// The main window's active project.
    pub active: Option<String>,
    /// The latest open request.
    pub request: Option<InboxRequest>,
    pub always_on_top: bool,
    pub reopen_at_start: bool,
    /// Grows each time a close of the window waits for the user (unsent answers): the page asks once per value.
    pub close_asked: u64,
}

/// What [`InboxHub::request_open`] says to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenNow {
    /// Open (or focus) the window now.
    Now,
    /// Kodare is still starting: `setup` opens it ([`InboxHub::start`]).
    AtStart,
}

/// The Inbox window's shared state: the projects, the open request, its options and its channel. Tauri-free apart
/// from the channel, so it is unit-tested (`tests/inbox.rs`).
#[derive(Default)]
pub struct InboxHub {
    inner: Mutex<HubInner>,
}

#[derive(Default)]
struct HubInner {
    projects: Vec<InboxProject>,
    active: Option<String>,
    request: Option<InboxRequest>,
    seq: u64,
    always_on_top: bool,
    reopen_at_start: bool,
    listener: Option<Channel<InboxSnapshot>>,
    started: bool,
    open_at_start: bool,
    drafts: Vec<InboxDraft>,
    close_asked: u64,
    main: Option<Channel<InboxMainEvent>>,
}

impl HubInner {
    fn snapshot(&self) -> InboxSnapshot {
        InboxSnapshot {
            projects: self.projects.clone(),
            active: self.active.clone(),
            request: self.request.clone(),
            always_on_top: self.always_on_top,
            reopen_at_start: self.reopen_at_start,
            close_asked: self.close_asked,
        }
    }

    /// Sends `event` to the main window; false (and the channel dropped) when it is not listening.
    fn send_main(&mut self, event: InboxMainEvent) -> bool {
        let sent = self
            .main
            .as_ref()
            .is_some_and(|channel| channel.send(event).is_ok());
        if !sent {
            self.main = None;
        }
        sent
    }

    /// Keeps only the unsent answers of open projects and tells the main window when that changed.
    fn put_drafts(&mut self, drafts: Vec<InboxDraft>) {
        let drafts: Vec<InboxDraft> = drafts
            .into_iter()
            .filter(|d| self.projects.iter().any(|p| p.id == d.project_id))
            .collect();
        if drafts == self.drafts {
            return;
        }
        self.drafts = drafts.clone();
        self.send_main(InboxMainEvent::Drafts { drafts });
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

impl InboxHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HubInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The main window's open projects and its active one (an active id that is not among them counts as none).
    pub fn sync(&self, projects: Vec<InboxProject>, active: Option<String>) {
        let mut inner = self.lock();
        inner.active = active.filter(|a| projects.iter().any(|p| p.id == *a));
        inner.projects = projects;
        // A closed project's unsent answers are gone with it.
        let drafts = inner.drafts.clone();
        inner.put_drafts(drafts);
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
        self.request_decision(project_id, root, None)
    }

    /// [`Self::request_open`] that also selects decision `decision_id` (a well-formed `DEC-NNNNNN` only).
    pub fn request_decision(
        &self,
        project_id: Option<String>,
        root: Option<String>,
        decision_id: Option<String>,
    ) -> OpenNow {
        let mut inner = self.lock();
        inner.seq += 1;
        inner.request = Some(InboxRequest {
            seq: inner.seq,
            project_id,
            root,
            decision_id: decision_id.filter(|id| is_decision_id(id)),
        });
        inner.send();
        if inner.started {
            OpenNow::Now
        } else {
            inner.open_at_start = true;
            OpenNow::AtStart
        }
    }

    /// Kodare has started (`setup`); true when a request arrived before (the window is to open now). Requests after
    /// this open at once ([`OpenNow::Now`]).
    pub fn start(&self) -> bool {
        let mut inner = self.lock();
        inner.started = true;
        std::mem::take(&mut inner.open_at_start)
    }

    /// The window's page listens; it gets the current snapshot at once (a later call replaces the channel).
    pub fn listen(&self, channel: Channel<InboxSnapshot>) {
        let mut inner = self.lock();
        inner.listener = Some(channel);
        inner.send();
    }

    /// The window's page is (re)loading or the window closed: its channel is gone, and with it its unsent answers.
    pub fn page_loading(&self) {
        let mut inner = self.lock();
        inner.listener = None;
        inner.put_drafts(Vec::new());
    }

    /// The Inbox window's unsent answers now (whole; `inbox_drafts`): at most [`MAX_DRAFTS`], only of open projects
    /// and with a well-formed decision ID; titles cleaned for the close question.
    pub fn set_drafts(&self, drafts: Vec<InboxDraft>) {
        let drafts = drafts
            .into_iter()
            .filter(|d| is_decision_id(&d.decision_id))
            .take(MAX_DRAFTS)
            .map(|d| InboxDraft {
                title: visible_text(&d.title, 200),
                ..d
            })
            .collect();
        self.lock().put_drafts(drafts);
    }

    /// The unsent answers held by the Inbox window.
    pub fn drafts(&self) -> Vec<InboxDraft> {
        self.lock().drafts.clone()
    }

    /// The main window listens for the Inbox window's unsent answers and file links; it gets the unsent answers at
    /// once (a later call replaces the channel).
    pub fn listen_main(&self, channel: Channel<InboxMainEvent>) {
        let mut inner = self.lock();
        inner.main = Some(channel);
        let drafts = inner.drafts.clone();
        inner.send_main(InboxMainEvent::Drafts { drafts });
    }

    /// Sends `event` to the main window; false when it does not listen.
    pub fn send_to_main(&self, event: InboxMainEvent) -> bool {
        self.lock().send_main(event)
    }

    /// The main window's page is (re)loading: its channel is gone.
    pub fn main_loading(&self) {
        self.lock().main = None;
    }

    /// The user asks to close the Inbox window: true when it may close now; false when it holds unsent answers and
    /// its page was asked to confirm (it closes again with `inbox_close` once they are discarded). A page that does
    /// not listen cannot ask: the window closes.
    pub fn close_requested(&self) -> bool {
        let mut inner = self.lock();
        if inner.drafts.is_empty() || inner.listener.is_none() {
            return true;
        }
        inner.close_asked += 1;
        inner.send();
        // The page was gone after all: close.
        inner.listener.is_none()
    }

    /// A project file named in a decision of the Inbox window, for the main window's Documents. Refused unless the
    /// project is open and the path is relative and inside it ([`is_project_path`]); the main window then reads it
    /// through its path guard like any other file.
    pub fn open_file(&self, project_id: &str, path: &str, line: Option<u32>) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.projects.iter().any(|p| p.id == project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        if !is_project_path(path) {
            return Err(AppError::Invalid(
                "not a file path inside the project".into(),
            ));
        }
        let sent = inner.send_main(InboxMainEvent::OpenFile {
            project_id: project_id.to_owned(),
            path: path.to_owned(),
            line: line.filter(|l| *l > 0),
        });
        if sent {
            Ok(())
        } else {
            Err(AppError::Unavailable(
                "Kodare's main window is not ready".into(),
            ))
        }
    }

    /// The auto mode setting of a project of the Inbox window (its header chip, T-INV-48), for the main window's
    /// Settings. Refused unless the project is open; the level itself is changed only there.
    pub fn open_settings(&self, project_id: &str) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.projects.iter().any(|p| p.id == project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        let sent = inner.send_main(InboxMainEvent::OpenSettings {
            project_id: project_id.to_owned(),
        });
        if sent {
            Ok(())
        } else {
            Err(AppError::Unavailable(
                "Kodare's main window is not ready".into(),
            ))
        }
    }

    pub fn snapshot(&self) -> InboxSnapshot {
        self.lock().snapshot()
    }
}

/// A folder name for the title bar: control characters dropped, at most 80 characters.
pub(crate) fn visible_name(name: &str) -> String {
    let clean = visible_text(name, 80);
    if clean.is_empty() {
        "Kodare".into()
    } else {
        clean
    }
}

/// `text` without control characters, at most `max` characters.
pub(crate) fn visible_text(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// `DEC-` and six digits, not all zero (the protocol's decision ID).
pub fn is_decision_id(id: &str) -> bool {
    id.len() == 10
        && id.starts_with("DEC-")
        && id[4..].bytes().all(|b| b.is_ascii_digit())
        && &id[4..] != "000000"
}

/// A path relative to the project root that stays inside it: not empty or absolute, no `.` / `..` / empty component,
/// no backslash or control character, at most [`MAX_PATH`] bytes.
pub fn is_project_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_PATH
        && !path.chars().any(|c| c.is_control() || c == '\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// Whether a command line asks for the Decision Inbox (`--decisions`, before a `--`).
pub fn wants_inbox<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .take_while(|a| *a != "--")
        .any(|a| a == "--decisions")
}

/// A monitor's work area in physical desktop pixels.
#[derive(Debug, Clone, PartialEq)]
pub struct MonitorArea {
    pub name: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

impl MonitorArea {
    fn contains(&self, x: i32, y: i32) -> bool {
        let (right, bottom) = (
            i64::from(self.x) + i64::from(self.width),
            i64::from(self.y) + i64::from(self.height),
        );
        x >= self.x && y >= self.y && i64::from(x) < right && i64::from(y) < bottom
    }

    pub(crate) fn from_monitor(m: &tauri::Monitor) -> Self {
        let area = m.work_area();
        Self {
            name: m.name().cloned(),
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
            scale: m.scale_factor(),
        }
    }
}

/// Where to put the window: its saved position while the monitor it was on is still connected and the window's
/// top-left corner is on that monitor's work area; else centered on `fallback` (the main window's monitor), sized at
/// the saved logical size; None when there is no fallback either (the window system decides).
pub fn placement(
    saved: &InboxWindowState,
    monitors: &[MonitorArea],
    fallback: Option<&MonitorArea>,
) -> Option<(i32, i32)> {
    if let (Some(x), Some(y), Some(name)) = (saved.x, saved.y, saved.monitor.as_deref()) {
        let on = monitors.iter().find(|m| m.name.as_deref() == Some(name));
        if let Some(m) = on {
            if m.contains(x.saturating_add(CORNER.0), y.saturating_add(CORNER.1)) {
                return Some((x, y));
            }
        }
    }
    let m = fallback?;
    let w = (saved.width * m.scale).round() as i64;
    let h = (saved.height * m.scale).round() as i64;
    let x = i64::from(m.x) + (i64::from(m.width) - w).max(0) / 2;
    let y = i64::from(m.y) + (i64::from(m.height) - h).max(0) / 2;
    Some((
        x.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        y.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
    ))
}

/// Opens the Inbox window (or brings it to the front). Created hidden, placed, then shown (F-M0-18).
pub fn open<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(INBOX_WINDOW) {
        report("unminimize", window.unminimize());
        report("show", window.show());
        report("focus", window.set_focus());
        return Ok(());
    }
    let store = app.state::<AppStateStore>();
    let saved = store.inbox().unwrap_or_default();
    // T-THEME-c: built in the effective theme (canvas, GTK theme, `<html data-theme>` before the page paints).
    let theme = crate::appearance::current(app);
    let window = WebviewWindowBuilder::new(app, INBOX_WINDOW, WebviewUrl::App(INBOX_URL.into()))
        .title(TITLE)
        .inner_size(saved.width, saved.height)
        .min_inner_size(INBOX_MIN.0, INBOX_MIN.1)
        .resizable(true)
        .visible(false)
        .always_on_top(saved.always_on_top)
        .background_color(theme.canvas())
        .theme(Some(theme.native()))
        .initialization_script(theme.init_script())
        .build()
        .map_err(|e| AppError::Io(format!("could not open the Decision Inbox window: {e}")))?;
    restore(app, &window, &saved);
    // A crash of its page's web process reloads it (T-INV-16).
    crate::crash::watch_page(&window);
    store.update_inbox(|s| s.open = true);
    save(app);
    Ok(())
}

fn restore<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>, saved: &InboxWindowState) {
    place_and_show(app, window, saved, &report);
}

/// Gives a secondary window (the Inbox window, the Tasks window) its saved size, position ([`placement`]) and
/// maximized state, then shows and focuses it; `report` names a failed step.
pub(crate) fn place_and_show<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    saved: &InboxWindowState,
    report: &dyn Fn(&str, tauri::Result<()>),
) {
    report(
        "set the size of",
        window.set_size(LogicalSize::new(saved.width, saved.height)),
    );
    let monitors: Vec<MonitorArea> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(MonitorArea::from_monitor)
        .collect();
    let fallback = app
        .get_webview_window(MAIN_WINDOW)
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .map(|m| MonitorArea::from_monitor(&m));
    if let Some((x, y)) = placement(saved, &monitors, fallback.as_ref()) {
        report("place", window.set_position(PhysicalPosition::new(x, y)));
    }
    if saved.maximized {
        report("maximize", window.maximize());
    }
    report("show", window.show());
    report("focus", window.set_focus());
}

fn report(what: &str, r: tauri::Result<()>) {
    if let Err(e) = r {
        crate::diag_warn!(
            "inbox",
            "kodare: could not {what} the Decision Inbox window: {e}"
        );
    }
}

fn save<R: Runtime>(app: &AppHandle<R>) {
    let saved =
        crate::paths::ensure_config_dir().and_then(|dir| app.state::<AppStateStore>().save(&dir));
    if let Err(e) = saved {
        crate::diag_warn!(
            "inbox",
            "kodare: could not save the Decision Inbox window's state: {e}"
        );
    }
}

/// A secondary window's geometry as measured now ([`measure`]), to record with [`Measured::apply`].
pub(crate) struct Measured {
    maximized: bool,
    size: Option<LogicalSize<f64>>,
    position: Option<PhysicalPosition<i32>>,
    monitor: Option<String>,
}

/// Measures a secondary window's size, position, monitor and maximized state.
pub(crate) fn measure<R: Runtime>(window: &Window<R>) -> Measured {
    Measured {
        maximized: window.is_maximized().unwrap_or(false),
        size: window
            .inner_size()
            .and_then(|s| Ok(s.to_logical::<f64>(window.scale_factor()?)))
            .ok(),
        position: window.outer_position().ok(),
        monitor: window
            .current_monitor()
            .ok()
            .flatten()
            .and_then(|m| m.name().cloned()),
    }
}

impl Measured {
    /// Records it (the size and position only while the window is not maximized, so un-maximizing after a restart
    /// returns to the last normal geometry).
    pub(crate) fn apply(self, s: &mut InboxWindowState) {
        s.maximized = self.maximized;
        if self.maximized {
            return;
        }
        if let Some(size) = self.size {
            s.width = size.width;
            s.height = size.height;
        }
        if let Some(p) = self.position {
            (s.x, s.y) = (Some(p.x), Some(p.y));
            s.monitor = self.monitor;
        }
    }
}

/// Records the window's size, position, monitor and maximized state.
fn track<R: Runtime>(window: &Window<R>) {
    let measured = measure(window);
    window
        .state::<AppStateStore>()
        .update_inbox(|s| measured.apply(s));
}

/// Window events of the Inbox window (called from [`crate::window::on_window_event`]).
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. } => track(window),
        // The user closed it (Kodare's own exit destroys it without this event): not open at the next start. Unsent
        // answers: its page asks first (T-M7-07) and closes it again once they are discarded.
        WindowEvent::CloseRequested { api, .. } => {
            if !window.state::<InboxHub>().close_requested() {
                api.prevent_close();
                report("focus", window.set_focus());
                return;
            }
            track(window);
            window
                .state::<AppStateStore>()
                .update_inbox(|s| s.open = false);
            save(window.app_handle());
        }
        WindowEvent::Destroyed => {
            window.state::<InboxHub>().page_loading();
            window
                .state::<crate::decisions::Decisions>()
                .page_loading(INBOX_WINDOW);
        }
        _ => {}
    }
}

/// At Kodare's exit (after `app.json` was written): closes the Inbox window, keeping its "open" state.
pub fn close_at_exit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(INBOX_WINDOW) {
        report("close", window.destroy());
    }
}

/// At start (`setup`, after the main window is shown): opens the window when `--decisions` asked for it (the first
/// start's own command line, or a hand-over that arrived meanwhile), or when it was open last time and "Open at start"
/// is on.
pub fn at_start<R: Runtime>(app: &AppHandle<R>) {
    let hub = app.state::<InboxHub>();
    let saved = app.state::<AppStateStore>().inbox().unwrap_or_default();
    hub.set_options(saved.always_on_top, saved.reopen);
    let requested = hub.start();
    if requested || (saved.open && saved.reopen) {
        if let Err(e) = open(app) {
            crate::diag_warn!("inbox", "kodare: {e}");
        }
    } else if saved.open {
        // Not reopened: it is closed now.
        app.state::<AppStateStore>()
            .update_inbox(|s| s.open = false);
    }
}

// ---- Commands -----------------------------------------------------------------------------------------------------

/// Main window: opens the Inbox window (or focuses it) on project `project_id` (the widget's), else the active one;
/// with `decision_id`, that decision selected (an unsent answer named in the close question).
#[tauri::command(async)]
pub fn inbox_open<R: Runtime>(
    app: AppHandle<R>,
    project_id: Option<String>,
    decision_id: Option<String>,
) -> AppResult<()> {
    app.state::<InboxHub>()
        .request_decision(project_id, None, decision_id);
    open(&app)
}

/// Main window: receives the Inbox window's unsent answers (at once, and on every change) and its file links.
#[tauri::command]
pub fn inbox_main_listen(hub: tauri::State<'_, InboxHub>, on_event: Channel<InboxMainEvent>) {
    hub.listen_main(on_event);
}

/// Inbox window: the decisions it holds an unsent answer for now (the whole list, on every change).
#[tauri::command]
pub fn inbox_drafts(hub: tauri::State<'_, InboxHub>, drafts: Vec<InboxDraft>) {
    hub.set_drafts(drafts);
}

/// Inbox window: a project file named in a decision, opened in the main window's Documents (which comes to the
/// front).
#[tauri::command]
pub fn inbox_open_file<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
    path: String,
    line: Option<u32>,
) -> AppResult<()> {
    app.state::<InboxHub>()
        .open_file(&project_id, &path, line)?;
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        if let Err(e) = main.set_focus() {
            crate::diag_warn!(
                "inbox",
                "kodare: could not bring the main window to the front: {e}"
            );
        }
    }
    Ok(())
}

/// Inbox window: the auto mode chip — Settings › Project › Decisions of an open project in the main window (which
/// comes to the front; T-INV-48).
#[tauri::command]
pub fn inbox_open_settings<R: Runtime>(app: AppHandle<R>, project_id: String) -> AppResult<()> {
    app.state::<InboxHub>().open_settings(&project_id)?;
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        if let Err(e) = main.set_focus() {
            crate::diag_warn!(
                "inbox",
                "kodare: could not bring the main window to the front: {e}"
            );
        }
    }
    Ok(())
}

/// Main window: its open projects in tab order and the active one, on every change — for the Inbox window and the
/// Tasks window (T-TASK-e) alike. The main window's own title names the active project ("my-project — Kodare",
/// T-INV-57, UX-17), so the task switcher shows it.
#[tauri::command]
pub fn inbox_sync<R: Runtime>(
    app: AppHandle<R>,
    hub: tauri::State<'_, InboxHub>,
    tasks_window: tauri::State<'_, crate::tasks_window::TasksWindowHub>,
    documents_window: tauri::State<'_, crate::documents_window::DocumentsWindowHub>,
    projects: Vec<InboxProject>,
    active: Option<String>,
) {
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        let title = crate::window::main_title(&projects, active.as_deref());
        if let Err(e) = main.set_title(&title) {
            crate::diag_warn!("inbox", "kodare: could not set the window title: {e}");
        }
    }
    tasks_window.sync(projects.clone(), active.clone());
    // The Documents window (TASK-000090) follows the active project; its title names it.
    documents_window.sync(projects.clone(), active.clone());
    crate::documents_window::follow_title(&app);
    hub.sync(projects, active);
}

/// Inbox window: its receiver for the projects, the open requests and its options (sent at once).
#[tauri::command]
pub fn inbox_listen(hub: tauri::State<'_, InboxHub>, on_change: Channel<InboxSnapshot>) {
    hub.listen(on_change);
}

/// Inbox window: its options — keep it above other windows, open it at start when it was open — applied and saved.
#[tauri::command(async)]
pub fn inbox_options_set<R: Runtime>(
    app: AppHandle<R>,
    always_on_top: bool,
    reopen_at_start: bool,
) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(INBOX_WINDOW) {
        window
            .set_always_on_top(always_on_top)
            .map_err(|e| AppError::Io(format!("could not keep the window on top: {e}")))?;
    }
    app.state::<AppStateStore>().update_inbox(|s| {
        s.always_on_top = always_on_top;
        s.reopen = reopen_at_start;
    });
    app.state::<InboxHub>()
        .set_options(always_on_top, reopen_at_start);
    save(&app);
    Ok(())
}

/// Inbox window: Ctrl+W — closes it (Kodare goes on).
#[tauri::command(async)]
pub fn inbox_close<R: Runtime>(app: AppHandle<R>) {
    if let Some(window) = app.get_webview_window(INBOX_WINDOW) {
        report("close", window.close());
    }
}
