//! The main window: geometry restore and tracking (REQ-PER-04, F-M0-18) and the close handshake that lets the
//! frontend flush pending state before exit (REQ-PER-01, AC-M1-20).
//!
//! The window is created hidden (`tauri.conf.json`). At startup the backend reads `app.json`, applies the saved size,
//! maximized and fullscreen state, and only then shows the window, so it never appears at the default size first.
//! The frontend needs no window permissions for any of this.
//!
//! Close: the backend prevents the native close, notifies the frontend over a [`Channel`] registered with
//! `window_close_listen`, and closes when the frontend answers `window_close_ready` — or after [`CLOSE_TIMEOUT`],
//! or at once when no frontend listens. Either way the current `app.json` (with the window geometry) is written
//! before the window is destroyed. While the frontend asks the user (unsaved documents, running jobs: T-M4-06) it
//! holds the close with `window_close_hold`, which stops the timeout; `window_close_cancel` ends the close (the user
//! chose Cancel).
//!
//! Force close (J2, AC-M4-25): the page sends `window_heartbeat` about once a second. A further close request while
//! the close is held never closes the window as long as a heartbeat arrived within [`HEARTBEAT_STALE`]: the page is
//! alive and its question is open. Only when the page has been silent that long does a further request show a native
//! confirmation ("Close without saving" / "Keep waiting"); the window closes only on "Close without saving". Without a
//! native dialog the force is refused and logged — never forced without telling the user. While that confirmation is
//! open further requests are ignored; the latch ends with its answer, with the next heartbeat, or after
//! [`CONFIRM_DEADLINE`] (RV-10), so a dialog whose answer never arrives cannot block every later force.
//!
//! Session end (S-B5, T-P10-02): logout, shutdown or a signal ([`crate::session_end`]) cannot wait for answers. The
//! frontend is told [`CloseReason::SessionEnd`] (it asks nothing, types nothing into Claude Code and flushes its state),
//! a hold is refused and a cancel ignored, and the window closes at `window_close_ready` or after
//! [`SESSION_END_DEADLINE`] at the latest — the forced-close path: `app.json` is written, unsaved document text is
//! lost (no drafts yet, J12).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, LogicalSize, Manager, Runtime, WebviewWindow, Window, WindowEvent};

use crate::app_state::{AppStateStore, WindowState};

pub const MAIN_WINDOW: &str = "main";
/// How long a close waits for the frontend to flush before closing anyway.
pub const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long without a heartbeat before the page counts as not responding (J2).
pub const HEARTBEAT_STALE: Duration = Duration::from_secs(10);
/// How long an unanswered force-close confirmation blocks further ones (RV-10: its answer may never arrive).
pub const CONFIRM_DEADLINE: Duration = Duration::from_secs(60);
/// How long a session end waits for the frontend's flush before closing anyway (logind's default delay limit,
/// `InhibitDelayMaxSec`, is 5 s).
pub const SESSION_END_DEADLINE: Duration = Duration::from_secs(3);
/// After the session-end close, how long before the process is ended outright if it has not exited by itself.
pub const SESSION_END_EXIT_GRACE: Duration = Duration::from_secs(2);

/// Why the window is to close, as the frontend is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CloseReason {
    /// The close button, Quit, the window manager: the close questions are asked.
    User,
    /// Logout, shutdown, a signal: nothing is asked, the state is flushed (S-B5).
    SessionEnd,
}

/// What to do when the session ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionEndStep {
    /// The window is already closed.
    Finished,
    /// The frontend was told: wait for `window_close_ready` or [`SESSION_END_DEADLINE`].
    Wait,
    /// No frontend listens: save and close now.
    FinishNow,
    /// The session end was already under way (a second signal): close now.
    Again,
}

/// Applies the saved geometry, then shows the window (also when applying failed, so the app is never invisible).
pub fn restore<R: Runtime>(window: &WebviewWindow<R>, state: &WindowState) {
    let report = |what: &str, r: tauri::Result<()>| {
        if let Err(e) = r {
            eprintln!("kodare: could not restore window {what}: {e}");
        }
    };
    report(
        "size",
        window.set_size(LogicalSize::new(state.width, state.height)),
    );
    if state.maximized {
        report("maximized state", window.maximize());
    }
    if state.fullscreen {
        report("fullscreen state", window.set_fullscreen(true));
    }
    report("visibility", window.show());
}

/// The geometry to remember after a resize. The size is recorded only while the window is neither maximized nor
/// fullscreen, so un-maximizing after a restart returns to the last normal size.
pub fn next_geometry(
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

fn track<R: Runtime>(window: &Window<R>) {
    let store = window.state::<AppStateStore>();
    let Some(previous) = store.window() else {
        return;
    };
    let size = window
        .inner_size()
        .and_then(|s| Ok(s.to_logical::<f64>(window.scale_factor()?)))
        .ok()
        .map(|s| (s.width, s.height));
    store.set_window(next_geometry(
        &previous,
        window.is_maximized().unwrap_or(previous.maximized),
        window.is_fullscreen().unwrap_or(previous.fullscreen),
        size,
    ));
}

/// What to do with a native close request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseStep {
    /// The handshake already finished (e.g. destroying the window failed): let the native close proceed, so the
    /// window can always be closed (F-T-M1-07-06).
    Allow,
    /// A close is already in progress: keep waiting (the timeout still applies).
    Ignore,
    /// The frontend was notified: wait for `window_close_ready` or [`CLOSE_TIMEOUT`].
    Wait,
    /// No frontend listens: save and close now.
    FinishNow,
    /// Held, and the page has sent no heartbeat for [`HEARTBEAT_STALE`]: ask natively whether to close without
    /// saving; close only on that answer ([`CloseCoordinator::force_answered`]).
    ConfirmForce,
}

/// State of the close handshake. Pure apart from the channel, so it is unit-tested (`tests/window.rs`).
#[derive(Default)]
pub struct CloseCoordinator {
    listener: Mutex<Option<Channel<CloseReason>>>,
    requested: AtomicBool,
    /// The session is ending (S-B5): no hold, no cancel; closed by the deadline at the latest.
    session_ending: AtomicBool,
    finished: AtomicBool,
    /// The frontend is asking the user: no timeout (T-M4-06).
    held: AtomicBool,
    /// The page's last sign of life: its last heartbeat, or when it registered its listener.
    last_beat: Mutex<Option<Instant>>,
    /// When the native force-close confirmation was shown: further requests are ignored until it is answered, a
    /// heartbeat arrives, or [`CONFIRM_DEADLINE`] has passed (RV-10).
    confirming: Mutex<Option<Instant>>,
    /// Which close request a timeout belongs to: a cancelled request's timeout does nothing.
    round: AtomicU64,
}

impl CloseCoordinator {
    /// Registers the frontend's close listener (a later call replaces it, e.g. after a reload).
    pub fn listen(&self, channel: Channel<CloseReason>) {
        self.listen_at(channel, Instant::now());
    }

    /// [`Self::listen`] at `now`: registering counts as a sign of life.
    pub fn listen_at(&self, channel: Channel<CloseReason>, now: Instant) {
        *self.listener.lock().expect("close listener poisoned") = Some(channel);
        self.heartbeat_at(now);
    }

    /// The page is alive (`window_heartbeat`). It also ends the force-close latch (RV-10): while the page responds no
    /// force is offered anyway, and should it fall silent again a further request may ask once more.
    pub fn heartbeat_at(&self, now: Instant) {
        *self.last_beat.lock().expect("heartbeat poisoned") = Some(now);
        *self.confirming.lock().expect("confirming poisoned") = None;
    }

    /// Takes the force-close latch at `now`: false while a confirmation shown less than [`CONFIRM_DEADLINE`] ago is
    /// still unanswered.
    fn start_confirming(&self, now: Instant) -> bool {
        let mut confirming = self.confirming.lock().expect("confirming poisoned");
        if confirming.is_some_and(|since| now.saturating_duration_since(since) < CONFIRM_DEADLINE) {
            return false;
        }
        *confirming = Some(now);
        true
    }

    /// Whether the page gave a sign of life within [`HEARTBEAT_STALE`] before `now`.
    pub fn responding_at(&self, now: Instant) -> bool {
        self.last_beat
            .lock()
            .expect("heartbeat poisoned")
            .is_some_and(|beat| now.saturating_duration_since(beat) < HEARTBEAT_STALE)
    }

    /// The page is (re)loading: its channel is gone (a send would still succeed as a script evaluated in the new
    /// page). Until the new page listens, a close request closes at once (F-T-M1-08-01).
    pub fn page_loading(&self) {
        *self.listener.lock().expect("close listener poisoned") = None;
        // A close the old page was asking about is over.
        self.cancel();
    }

    /// The frontend asks the user before closing: the timeout no longer applies. False when no close was requested.
    pub fn hold(&self) -> bool {
        if !self.requested.load(Ordering::SeqCst) || self.is_session_ending() {
            return false;
        }
        self.held.store(true, Ordering::SeqCst);
        true
    }

    /// The user answered and the close goes on: the flush that follows has the timeout again (F-T-M4-06-04).
    pub fn release(&self) {
        self.held.store(false, Ordering::SeqCst);
    }

    /// The user cancelled the close: the next close request starts over; a pending timeout does nothing. Ignored
    /// while the session ends.
    pub fn cancel(&self) {
        if self.is_session_ending() {
            return;
        }
        self.round.fetch_add(1, Ordering::SeqCst);
        self.held.store(false, Ordering::SeqCst);
        self.requested.store(false, Ordering::SeqCst);
    }

    /// The current close request, for its timeout.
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

    /// Records a native close request and notifies the frontend on the first one.
    pub fn on_close_requested(&self) -> CloseStep {
        self.on_close_requested_at(Instant::now())
    }

    /// [`Self::on_close_requested`] at `now`. A further request while held never closes while the page responds
    /// (J2); with the page silent for [`HEARTBEAT_STALE`] it asks for the native confirmation, once at a time.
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
        // A new close: nothing held from an earlier one (F-T-M4-06-11).
        self.held.store(false, Ordering::SeqCst);
        let notified = self
            .listener
            .lock()
            .expect("close listener poisoned")
            .as_ref()
            .is_some_and(|channel| channel.send(CloseReason::User).is_ok());
        if notified {
            CloseStep::Wait
        } else {
            CloseStep::FinishNow
        }
    }

    /// The session ends (logout, shutdown, a signal; S-B5): the frontend is told to flush without asking — also when
    /// a user close is open (its questions can no longer be answered). A hold is dropped and no longer possible.
    pub fn on_session_end(&self) -> SessionEndStep {
        if self.is_finished() {
            return SessionEndStep::Finished;
        }
        if self.session_ending.swap(true, Ordering::SeqCst) {
            return SessionEndStep::Again;
        }
        self.requested.store(true, Ordering::SeqCst);
        self.held.store(false, Ordering::SeqCst);
        let notified = self
            .listener
            .lock()
            .expect("close listener poisoned")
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

    /// The native force-close confirmation of close request `round` was answered (`close`: "Close without saving").
    /// True when the window is to close now: the same close is still requested (the page did not cancel it
    /// meanwhile) and not finished.
    pub fn force_answered(&self, round: u64, close: bool) -> bool {
        *self.confirming.lock().expect("confirming poisoned") = None;
        close
            && !self.is_finished()
            && self.requested.load(Ordering::SeqCst)
            && self.round() == round
    }

    /// Whether `window_close_ready` should close the window (only after a close request).
    pub fn ready_closes(&self) -> bool {
        self.requested.load(Ordering::SeqCst)
    }

    /// True exactly once: the caller then performs the final save and destroys the window.
    pub fn begin_finish(&self) -> bool {
        !self.finished.swap(true, Ordering::SeqCst)
    }

    pub fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }
}

/// Window event hook (registered in `lib.rs`).
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if window.label() == crate::inbox::INBOX_WINDOW {
        crate::inbox::on_window_event(window, event);
        return;
    }
    if window.label() != MAIN_WINDOW {
        return;
    }
    match event {
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => track(window),
        WindowEvent::DragDrop(event) => crate::fs::drop::on_drag_drop(window, event),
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

/// Closes the window after [`CLOSE_TIMEOUT`] unless the current close request finished, was cancelled or is held.
fn start_timeout<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    let round = app.state::<CloseCoordinator>().round();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_TIMEOUT);
        if app.state::<CloseCoordinator>().timeout_closes(round) {
            eprintln!("kodare: the frontend did not finish saving in time; closing anyway");
            finish(&app);
        }
    });
}

/// The page has not responded for [`HEARTBEAT_STALE`] while it held a close: asks natively whether to close without
/// saving (J2). Without the dialog plugin nothing is forced.
fn confirm_force<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let coordinator = app.state::<CloseCoordinator>();
    let round = coordinator.round();
    if app.try_state::<tauri_plugin_dialog::Dialog<R>>().is_none() {
        coordinator.force_answered(round, false);
        eprintln!("kodare: Kodare is not responding, but no native dialog is available to confirm closing without saving; not forcing the close");
        return;
    }
    let seconds = HEARTBEAT_STALE.as_secs();
    let handle = app.clone();
    app.dialog()
        .message(format!(
            "Kodare has not responded for {seconds} seconds while it asks about closing.\n\nClose without saving? \
             Unsaved documents and anything not yet written will be lost."
        ))
        .title("Kodare is not responding")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Close without saving".into(),
            "Keep waiting".into(),
        ))
        .show(move |close| {
            if handle
                .state::<CloseCoordinator>()
                .force_answered(round, close)
            {
                eprintln!("kodare: the page stopped responding; closing without saving (confirmed by the user)");
                finish(&handle);
            }
        });
}

/// The session ends (`why`: the signal or logind; S-B5): the frontend flushes without asking, then the window closes
/// — at `window_close_ready`, after [`SESSION_END_DEADLINE`] at the latest, at once on a second signal. Should the
/// process still run [`SESSION_END_EXIT_GRACE`] after that (a stuck event loop), the terminals are ended and it
/// exits.
pub fn session_end<R: Runtime>(app: &AppHandle<R>, why: &str) {
    let step = app.state::<CloseCoordinator>().on_session_end();
    eprintln!("kodare: {why}: saving the state and closing");
    let watchdog = |app: &AppHandle<R>, wait: Duration| {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            if !app.state::<CloseCoordinator>().is_finished() {
                eprintln!("kodare: the frontend did not finish saving in time; closing anyway");
                finish(&app);
            }
            std::thread::sleep(SESSION_END_EXIT_GRACE);
            eprintln!("kodare: still running after the close; exiting");
            app.state::<crate::pty::manager::PtyManager>().kill_all();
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

/// Writes `app.json` (with the current window geometry) and destroys the windows, once.
fn finish<R: Runtime>(app: &AppHandle<R>) {
    if !app.state::<CloseCoordinator>().begin_finish() {
        return;
    }
    let saved =
        crate::paths::ensure_config_dir().and_then(|dir| app.state::<AppStateStore>().save(&dir));
    if let Err(e) = saved {
        eprintln!("kodare: could not save the application state at exit: {e}");
    }
    // The Decision Inbox window closes with Kodare (T-M7-06), keeping its "open" state for "Open at start".
    crate::inbox::close_at_exit(app);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        if let Err(e) = window.destroy() {
            eprintln!("kodare: could not close the window: {e}");
        }
    }
}

/// Registers the frontend's close listener (a later call replaces it, e.g. after a reload).
#[tauri::command]
pub fn window_close_listen(
    coordinator: tauri::State<'_, CloseCoordinator>,
    on_close: Channel<CloseReason>,
) {
    coordinator.listen(on_close);
}

/// The page is alive (sent about once a second, J2): a held close is never forced while these arrive.
#[tauri::command]
pub fn window_heartbeat(coordinator: tauri::State<'_, CloseCoordinator>) {
    coordinator.heartbeat_at(Instant::now());
}

/// `hold`: the frontend asks the user before closing (unsaved documents, running jobs): the close waits without a
/// timeout. `!hold`: the user answered and the close goes on: the timeout applies again to the flush that follows.
#[tauri::command]
pub fn window_close_hold<R: Runtime>(app: AppHandle<R>, hold: bool) -> bool {
    let coordinator = app.state::<CloseCoordinator>();
    if hold {
        return coordinator.hold();
    }
    coordinator.release();
    start_timeout(&app);
    true
}

/// The user cancelled the close.
#[tauri::command]
pub fn window_close_cancel(coordinator: tauri::State<'_, CloseCoordinator>) {
    coordinator.cancel();
}

/// The frontend has flushed its state after a close request: close now. Ignored when no close was requested.
#[tauri::command(async)]
pub fn window_close_ready<R: Runtime>(app: AppHandle<R>) {
    if app.state::<CloseCoordinator>().ready_closes() {
        finish(&app);
    }
}
