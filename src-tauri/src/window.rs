//! The main window: its geometry, and the close handshake that lets the page save its state first.
//! - A close is given to the page, which may hold it while it asks the user; it closes at
//!   `window_close_ready`, or after [`CLOSE_TIMEOUT`].
//! - A held close is never forced while the page's heartbeat arrives. Once it has been silent for
//!   [`HEARTBEAT_STALE`] a further request asks natively, and only "Close without saving" closes;
//!   without a native dialog the force is refused.
//! - A session end cannot wait for answers: the page flushes without asking, no hold or cancel
//!   counts, and the window closes after [`SESSION_END_DEADLINE`] at the latest.
//! - `app.json` is written before the window is destroyed, on every path.

use kodare_core::sync::lock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow, Window, WindowEvent,
};

use crate::app_state::{AppStateStore, WindowState, WINDOW_MIN};
use crate::platform::QuitReply;
use crate::side_window::{saved_place, MonitorArea};

pub const MAIN_WINDOW: &str = "main";
/// For the page's flush; then the window closes anyway.
pub const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
/// Without a heartbeat this long the page counts as not responding.
pub const HEARTBEAT_STALE: Duration = Duration::from_secs(10);
/// Then a further confirmation may be shown: the answer to one may never arrive.
pub const CONFIRM_DEADLINE: Duration = Duration::from_secs(60);
/// For the page's flush at a session end: logind's default delay limit is 5 s.
pub const SESSION_END_DEADLINE: Duration = Duration::from_secs(3);
/// After the session-end close; then the process is ended outright.
pub const SESSION_END_EXIT_GRACE: Duration = Duration::from_secs(2);

/// As the page is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CloseReason {
    /// The close button, Quit, the window manager: the close questions are asked.
    User,
    /// Logout, shutdown, a signal: nothing is asked.
    SessionEnd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionEndStep {
    /// The window is already closed.
    Finished,
    /// The page was told: wait for `window_close_ready` or [`SESSION_END_DEADLINE`].
    Wait,
    /// No page listens: save and close now.
    FinishNow,
    /// A second signal: close now.
    Again,
}

/// Without an open project; also in `tauri.conf.json`.
pub const MAIN_TITLE: &str = "Kodare";

/// The active project's folder name first ("my-project — Kodare"), so the task switcher shows which
/// one it is.
pub fn main_title(projects: &[crate::side_page::SideProject], active: Option<&str>) -> String {
    match active.and_then(|id| projects.iter().find(|p| p.id == id)) {
        Some(p) => format!("{} — {MAIN_TITLE}", crate::inbox::visible_name(&p.name)),
        None => MAIN_TITLE.to_owned(),
    }
}

/// What the window system adds around the page (title bar, frame, a panel), in logical pixels. GTK
/// on Wayland reports the whole monitor as the work area, so the default size is checked with this
/// room to spare.
const FRAME_ALLOWANCE: (f64, f64) = (32.0, 96.0);

/// The normal size (logical pixels), and whether to maximize.
#[derive(Debug, Clone, Copy, PartialEq)]
struct FirstGeometry {
    pub width: f64,
    pub height: f64,
    pub maximize: bool,
}

/// For the saved state on `area`, the monitor's work area. A window that fits opens as saved. One
/// that does not (the default size on a small screen, or a size saved on a larger monitor) opens
/// maximized, and its normal size is shrunk to fit, never below [`WINDOW_MIN`]. As saved without an
/// area, or with one smaller than [`WINDOW_MIN`], which is not trusted.
fn first_geometry(state: &WindowState, area: Option<&MonitorArea>) -> FirstGeometry {
    let saved = FirstGeometry {
        width: state.width,
        height: state.height,
        maximize: state.maximized,
    };
    let Some(area) = area.filter(|a| a.scale.is_finite() && a.scale > 0.0) else {
        return saved;
    };
    let available = (
        (f64::from(area.width) / area.scale).floor(),
        (f64::from(area.height) / area.scale).floor(),
    );
    if available.0 < WINDOW_MIN || available.1 < WINDOW_MIN {
        return saved;
    }
    let default = WindowState::default();
    let spare = if (state.width, state.height) == (default.width, default.height) {
        FRAME_ALLOWANCE
    } else {
        (0.0, 0.0)
    };
    if state.width + spare.0 <= available.0 && state.height + spare.1 <= available.1 {
        return saved;
    }
    let fit = |size: f64, available: f64, room: f64| size.min((available - room).max(WINDOW_MIN));
    FirstGeometry {
        width: fit(state.width, available.0, FRAME_ALLOWANCE.0),
        height: fit(state.height, available.1, FRAME_ALLOWANCE.1),
        maximize: true,
    }
}

/// Then shows the window, also when applying failed, so the app is never invisible.
pub fn restore(window: &WebviewWindow, state: &WindowState) {
    let report = |what: &str, r: tauri::Result<()>| {
        if let Err(e) = r {
            crate::diag_warn!("window", "kodare: could not restore window {what}: {e}");
        }
    };
    // A window not shown yet has no monitor on Wayland, and GTK names no primary one there: then
    // the first monitor.
    let monitors: Vec<MonitorArea> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(MonitorArea::from_monitor)
        .collect();
    let place = saved_place(state.x, state.y, state.monitor.as_deref(), &monitors);
    let area = match place {
        Some(_) => monitors.iter().find(|m| m.name == state.monitor).cloned(),
        None => window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())
            .map(|m| MonitorArea::from_monitor(&m))
            .or_else(|| monitors.first().cloned()),
    };
    if let Some((x, y)) = place {
        report("position", window.set_position(PhysicalPosition::new(x, y)));
    }
    let first = first_geometry(state, area.as_ref());
    if let (true, false, Some(a), Some(log)) = (
        first.maximize,
        state.maximized,
        &area,
        crate::diagnostics::log(),
    ) {
        let _ = log.append(
            "window",
            &format!(
                "kodare: {}×{} does not fit the monitor's work area ({}×{} at scale {}): maximized, normal size {}×{}",
                state.width, state.height, a.width, a.height, a.scale, first.width, first.height
            ),
        );
    }
    report(
        "size",
        window.set_size(LogicalSize::new(first.width, first.height)),
    );
    if first.maximize {
        report("maximized state", window.maximize());
    }
    if state.fullscreen {
        report("fullscreen state", window.set_fullscreen(true));
    }
    report("visibility", window.show());
}

/// The size is recorded only while the window is neither maximized nor fullscreen, so un-maximizing
/// after a restart returns to the last normal size.
fn next_geometry(
    previous: &WindowState,
    maximized: bool,
    fullscreen: bool,
    logical_size: Option<(f64, f64)>,
) -> WindowState {
    let mut next = WindowState {
        maximized,
        fullscreen,
        ..previous.clone()
    };
    if let (false, false, Some((width, height))) = (maximized, fullscreen, logical_size) {
        next.width = width;
        next.height = height;
    }
    next
}

/// The position is recorded only in the normal state. A window maximized or fullscreen on another monitor gets that
/// one's corner, so it comes back there.
fn next_place(
    mut state: WindowState,
    position: Option<(i32, i32)>,
    area: Option<&MonitorArea>,
) -> WindowState {
    let monitor = area.and_then(|a| a.name.clone());
    let place = if !state.maximized && !state.fullscreen {
        position
    } else if monitor.is_some() && monitor != state.monitor {
        area.map(|a| (a.x, a.y))
    } else {
        None
    };
    if let Some((x, y)) = place {
        (state.x, state.y, state.monitor) = (Some(x), Some(y), monitor);
    }
    state
}

fn track(window: &Window) {
    let store = window.state::<AppStateStore>();
    let Some(previous) = store.window() else {
        return;
    };
    let size = window
        .inner_size()
        .and_then(|s| Ok(s.to_logical::<f64>(window.scale_factor()?)))
        .ok()
        .map(|s| (s.width, s.height));
    let next = next_geometry(
        &previous,
        window.is_maximized().unwrap_or(previous.maximized),
        window.is_fullscreen().unwrap_or(previous.fullscreen),
        size,
    );
    let area = window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| MonitorArea::from_monitor(&m));
    let position = window.outer_position().ok().map(|p| (p.x, p.y));
    if store.set_window(next_place(next, position, area.as_ref())) {
        crate::app_state::save_soon(window.app_handle());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseStep {
    /// The handshake already finished (destroying the window failed, say): the native close goes
    /// on, so the window can always be closed.
    Allow,
    /// A close is already in progress; its timeout still applies.
    Ignore,
    /// The page was told: wait for `window_close_ready` or [`CLOSE_TIMEOUT`].
    Wait,
    /// No page listens: save and close now.
    FinishNow,
    /// Held, and the page is silent: ask natively, and close only on that answer
    /// ([`CloseCoordinator::force_answered`]).
    ConfirmForce,
}

/// The close handshake's state, without Tauri but for the channel, so it can be tested.
#[derive(Default)]
pub struct CloseCoordinator {
    listener: Mutex<Option<Channel<CloseReason>>>,
    requested: AtomicBool,
    /// No hold, no cancel; closed by the deadline at the latest.
    session_ending: AtomicBool,
    finished: AtomicBool,
    /// The page is asking the user: no timeout.
    held: AtomicBool,
    /// The page's last heartbeat, or when it registered its listener.
    last_beat: Mutex<Option<Instant>>,
    /// When the native confirmation was shown: further requests are ignored until it is answered, a
    /// heartbeat arrives, or [`CONFIRM_DEADLINE`] has passed.
    confirming: Mutex<Option<Instant>>,
    /// Which close request a timeout belongs to: a cancelled one's does nothing.
    round: AtomicU64,
}

impl CloseCoordinator {
    /// Replaces an earlier listener.
    pub fn listen(&self, channel: Channel<CloseReason>) {
        self.listen_at(channel, Instant::now());
    }

    /// Registering counts as a sign of life.
    pub fn listen_at(&self, channel: Channel<CloseReason>, now: Instant) {
        *lock(&self.listener) = Some(channel);
        self.heartbeat_at(now);
    }

    /// Also ends the force-close latch: should the page fall silent again, a further request may
    /// ask once more.
    pub fn heartbeat_at(&self, now: Instant) {
        *lock(&self.last_beat) = Some(now);
        *lock(&self.confirming) = None;
    }

    /// Takes the force-close latch: false while a confirmation shown less than [`CONFIRM_DEADLINE`]
    /// ago is unanswered.
    fn start_confirming(&self, now: Instant) -> bool {
        let mut confirming = lock(&self.confirming);
        if confirming.is_some_and(|since| now.saturating_duration_since(since) < CONFIRM_DEADLINE) {
            return false;
        }
        *confirming = Some(now);
        true
    }

    /// Within [`HEARTBEAT_STALE`] before `now`.
    pub fn responding_at(&self, now: Instant) -> bool {
        lock(&self.last_beat)
            .is_some_and(|beat| now.saturating_duration_since(beat) < HEARTBEAT_STALE)
    }

    /// The page is reloading: its channel is gone, though a send would still succeed. Until the new
    /// page listens, a close request closes at once.
    pub fn page_loading(&self) {
        *lock(&self.listener) = None;
        // A close the old page was asking about is over.
        self.cancel();
    }

    /// The timeout no longer applies. False when no close was requested.
    pub fn hold(&self) -> bool {
        if !self.requested.load(Ordering::SeqCst) || self.is_session_ending() {
            return false;
        }
        self.held.store(true, Ordering::SeqCst);
        true
    }

    /// The user answered and the close goes on: the flush that follows has a timeout of its own, and
    /// the first one, still running after a quick answer, does nothing.
    pub fn release(&self) {
        self.round.fetch_add(1, Ordering::SeqCst);
        self.held.store(false, Ordering::SeqCst);
    }

    /// The next close request starts over, and a pending timeout does nothing. Ignored while the
    /// session ends.
    pub fn cancel(&self) {
        if self.is_session_ending() {
            return;
        }
        self.round.fetch_add(1, Ordering::SeqCst);
        self.held.store(false, Ordering::SeqCst);
        self.requested.store(false, Ordering::SeqCst);
    }

    /// For its timeout.
    pub fn round(&self) -> u64 {
        self.round.load(Ordering::SeqCst)
    }

    /// Whether the timeout of close request `round` closes the window now.
    pub fn timeout_closes(&self, round: u64) -> bool {
        !self.is_finished()
            && self.requested.load(Ordering::SeqCst)
            && !self.held.load(Ordering::SeqCst)
            && self.round() == round
    }

    pub fn on_close_requested(&self) -> CloseStep {
        self.on_close_requested_at(Instant::now())
    }

    /// Tells the page on the first request. A further one while held never closes while the page
    /// responds; with the page silent it asks for the native confirmation, once at a time.
    pub fn on_close_requested_at(&self, now: Instant) -> CloseStep {
        if self.finished.load(Ordering::SeqCst) {
            return CloseStep::Allow;
        }
        if self.requested.swap(true, Ordering::SeqCst) {
            if self.held.load(Ordering::SeqCst)
                && !self.responding_at(now)
                && self.start_confirming(now)
            {
                return CloseStep::ConfirmForce;
            }
            return CloseStep::Ignore;
        }
        // Nothing held from an earlier close.
        self.held.store(false, Ordering::SeqCst);
        let notified = lock(&self.listener)
            .as_ref()
            .is_some_and(|channel| channel.send(CloseReason::User).is_ok());
        if notified {
            CloseStep::Wait
        } else {
            CloseStep::FinishNow
        }
    }

    /// The page is told to flush without asking, also when a user's close is open: its questions
    /// can no longer be answered.
    pub fn on_session_end(&self) -> SessionEndStep {
        if self.is_finished() {
            return SessionEndStep::Finished;
        }
        if self.session_ending.swap(true, Ordering::SeqCst) {
            return SessionEndStep::Again;
        }
        self.requested.store(true, Ordering::SeqCst);
        self.held.store(false, Ordering::SeqCst);
        let notified = lock(&self.listener)
            .as_ref()
            .is_some_and(|channel| channel.send(CloseReason::SessionEnd).is_ok());
        if notified {
            SessionEndStep::Wait
        } else {
            SessionEndStep::FinishNow
        }
    }

    pub fn is_session_ending(&self) -> bool {
        self.session_ending.load(Ordering::SeqCst)
    }

    /// `close`: "Close without saving". True when the window is to close now: the same close is
    /// still requested and not finished.
    pub fn force_answered(&self, round: u64, close: bool) -> bool {
        *lock(&self.confirming) = None;
        close
            && !self.is_finished()
            && self.requested.load(Ordering::SeqCst)
            && self.round() == round
    }

    /// Only after a close request.
    pub fn ready_closes(&self) -> bool {
        self.requested.load(Ordering::SeqCst)
    }

    /// True exactly once: the caller then saves and destroys the window.
    pub fn begin_finish(&self) -> bool {
        !self.finished.swap(true, Ordering::SeqCst)
    }

    pub fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }
}

/// Registered in `lib.rs`.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let Some(side) = crate::side_window::of(window.label()) {
        side.on_window_event(window, event);
        return;
    }
    if window.label() != MAIN_WINDOW {
        return;
    }
    match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. } => track(window),
        WindowEvent::DragDrop(event) => crate::files::drop::on_drag_drop(window, event),
        WindowEvent::CloseRequested { api, .. } => {
            let app = window.app_handle();
            match app.state::<CloseCoordinator>().on_close_requested() {
                CloseStep::Allow => {}
                CloseStep::Ignore => api.prevent_close(),
                CloseStep::FinishNow => {
                    api.prevent_close();
                    finish(app);
                }
                CloseStep::Wait => {
                    api.prevent_close();
                    start_timeout(app);
                }
                CloseStep::ConfirmForce => {
                    api.prevent_close();
                    confirm_force(app);
                }
            }
        }
        _ => {}
    }
}

/// Unless the current close request finished, was cancelled or is held.
fn start_timeout(app: &AppHandle) {
    let app = app.clone();
    let round = app.state::<CloseCoordinator>().round();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_TIMEOUT);
        if app.state::<CloseCoordinator>().timeout_closes(round) {
            crate::diag_warn!(
                "window",
                "kodare: the frontend did not finish saving in time; closing anyway"
            );
            finish(&app);
        }
    });
}

pub(crate) const CLOSE_OR_WAIT: [&str; 2] = ["Close without saving", "Keep waiting"];

/// For a page that cannot ask itself. True: the first of `buttons`; false: the second, or the question was closed;
/// None: it could not be asked (no dialog plugin).
pub(crate) fn ask_natively(
    app: &AppHandle,
    title: &str,
    text: String,
    buttons: [&str; 2],
    answer: impl FnOnce(Option<bool>) + Send + 'static,
) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    if app
        .try_state::<tauri_plugin_dialog::Dialog<tauri::Wry>>()
        .is_none()
    {
        crate::diag_warn!(
            "window",
            "kodare: no native dialog is available to ask: {title}"
        );
        answer(None);
        return;
    }
    app.dialog()
        .message(text)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            buttons[0].into(),
            buttons[1].into(),
        ))
        .show(|first| answer(Some(first)));
}

fn confirm_force(app: &AppHandle) {
    let round = app.state::<CloseCoordinator>().round();
    let seconds = HEARTBEAT_STALE.as_secs();
    let handle = app.clone();
    let text = format!(
        "Kodare has not responded for {seconds} seconds while it asks about closing.\n\nClose without saving? \
         Unsaved documents and anything not yet written will be lost."
    );
    ask_natively(
        app,
        "Kodare is not responding",
        text,
        CLOSE_OR_WAIT,
        move |close| {
            if handle
                .state::<CloseCoordinator>()
                .force_answered(round, close == Some(true))
            {
                crate::diag_warn!("window", "kodare: the page stopped responding; closing without saving (confirmed by the user)");
                finish(&handle);
            }
        },
    );
}

/// `why`: the signal or logind. The page flushes without asking, then the window closes; at once on
/// a second signal. Should the process still run [`SESSION_END_EXIT_GRACE`] later (a stuck event
/// loop), the terminals are ended and it exits.
pub fn session_end(app: &AppHandle, why: &str) {
    let step = app.state::<CloseCoordinator>().on_session_end();
    crate::diag_warn!("window", "kodare: {why}: saving the state and closing");
    app.state::<crate::documents_window::DocumentsWindowHub>()
        .session_end();
    let watchdog = |app: &AppHandle, wait: Duration| {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            if !app.state::<CloseCoordinator>().is_finished() {
                crate::diag_warn!(
                    "window",
                    "kodare: the frontend did not finish saving in time; closing anyway"
                );
                finish(&app);
            }
            std::thread::sleep(SESSION_END_EXIT_GRACE);
            crate::diag_warn!("window", "kodare: still running after the close; exiting");
            app.state::<crate::terminals::Terminals>().close(false);
            // `RunEvent::Exit` does not run on this path: the running marker is settled here.
            app.state::<crate::crash::RunState>().at_exit();
            std::process::exit(0);
        });
    };
    match step {
        SessionEndStep::Wait => watchdog(app, SESSION_END_DEADLINE),
        SessionEndStep::FinishNow | SessionEndStep::Again | SessionEndStep::Finished => {
            finish(app);
            if step != SessionEndStep::Again {
                watchdog(app, Duration::ZERO);
            }
        }
    }
}

/// [`QuitReply::Now`] once the close has finished, else the user's close ([`QuitReply::Cancel`]) or
/// the session end's ([`QuitReply::Later`]).
pub fn quit_reply(finished: bool, session_end: bool) -> QuitReply {
    match (finished, session_end) {
        (true, _) => QuitReply::Now,
        (false, false) => QuitReply::Cancel,
        (false, true) => QuitReply::Later,
    }
}

/// A quit of the whole app (macOS), sent through the close handshake; `ends_session`: the one that
/// asks nothing. Never blocks: the close starts on a thread of its own, after AppKit has had its
/// answer.
pub fn quit_requested(app: &AppHandle, ends_session: bool) -> QuitReply {
    let finished = app.state::<CloseCoordinator>().is_finished();
    let reply = quit_reply(finished, ends_session);
    match reply {
        QuitReply::Now => {}
        QuitReply::Cancel => {
            let Some(main) = app.get_webview_window(MAIN_WINDOW) else {
                return QuitReply::Now;
            };
            // The same request as the close button's: `on_window_event` takes it from here.
            std::thread::spawn(move || {
                if let Err(e) = main.close() {
                    crate::diag_warn!("window", "kodare: could not ask the window to close: {e}");
                }
            });
        }
        QuitReply::Later => {
            let app = app.clone();
            std::thread::spawn(move || {
                session_end(&app, "the session ends (logout, restart or shutdown)");
            });
        }
    }
    reply
}

fn save_state_at_exit(app: &AppHandle) {
    let saved =
        crate::paths::ensure_config_dir().and_then(|dir| app.state::<AppStateStore>().save(&dir));
    if let Err(e) = saved {
        crate::diag_warn!(
            "window",
            "kodare: could not save the application state at exit: {e}"
        );
    }
}

/// At `RunEvent::Exit` (macOS): should the app end by a path that bypassed the close, `app.json` is
/// still written.
pub fn flush_at_exit(app: &AppHandle) {
    if app.state::<CloseCoordinator>().is_finished() {
        return;
    }
    save_state_at_exit(app);
}

fn finish(app: &AppHandle) {
    if !app.state::<CloseCoordinator>().begin_finish() {
        return;
    }
    save_state_at_exit(app);
    // The other windows close with Kodare and keep their "open" state: the next start opens them again.
    crate::side_window::close_at_exit(app);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        if let Err(e) = window.destroy() {
            crate::diag_warn!("window", "kodare: could not close the window: {e}");
        }
    }
}

/// For the user who asked for it from elsewhere: another window, a notification, a second start.
pub fn raise_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let report = |what: &str, r: tauri::Result<()>| {
        if let Err(e) = r {
            crate::diag_warn!("window", "kodare: could not {what} the window: {e}");
        }
    };
    report("unminimize", window.unminimize());
    report("show", window.show());
    report("focus", window.set_focus());
}

/// Replaces an earlier listener.
#[tauri::command]
pub fn window_close_listen(
    coordinator: tauri::State<'_, CloseCoordinator>,
    on_close: Channel<CloseReason>,
) {
    coordinator.listen(on_close);
}

/// Sent about once a second: a held close is never forced while these arrive. The first one follows
/// the main window's first paint: the start-up time is taken from it.
#[tauri::command]
pub fn window_heartbeat(coordinator: tauri::State<'_, CloseCoordinator>) {
    coordinator.heartbeat_at(Instant::now());
    crate::diagnostics::note_ready();
}

/// `hold`: the page asks the user, and the close waits without a timeout. `!hold`: the user
/// answered, and the timeout applies again to the flush that follows.
#[tauri::command]
pub fn window_close_hold(app: AppHandle, hold: bool) -> bool {
    let coordinator = app.state::<CloseCoordinator>();
    if hold {
        return coordinator.hold();
    }
    coordinator.release();
    start_timeout(&app);
    true
}

#[tauri::command]
pub fn window_close_cancel(coordinator: tauri::State<'_, CloseCoordinator>) {
    coordinator.cancel();
}

/// The page has flushed its state. Ignored when no close was requested.
#[tauri::command(async)]
pub fn window_close_ready(app: AppHandle) {
    if app.state::<CloseCoordinator>().ready_closes() {
        finish(&app);
    }
}
