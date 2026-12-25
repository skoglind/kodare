//! The windows beside the main one (Decision Inbox, Tasks, Documents): opened, placed, saved and
//! closed in one way, from one description each ([`ALL`]). What each is sent is its own module's.
//! - A window is created hidden, placed, then shown. Only one the user asked for gets the keyboard
//!   focus, not one that Kodare opens again at start.
//! - Closing one never closes Kodare. One with unsaved work asks its page first; a page that does not
//!   say within [`HEARD_WAIT`] that it heard is asked for natively, so a page that hangs cannot keep
//!   its window open ([`CloseQuestions`]).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kodare_core::sync::lock;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};

use crate::app_state::{AppStateStore, WindowPart, WindowPlace};
use crate::error::{AppError, AppResult};
use crate::window::{CONFIRM_DEADLINE, MAIN_WINDOW};

pub static ALL: [&SideWindow; 3] = [
    &crate::inbox::WINDOW,
    &crate::tasks_window::WINDOW,
    &crate::documents_window::WINDOW,
];

pub fn of(label: &str) -> Option<&'static SideWindow> {
    ALL.into_iter().find(|w| w.label == label)
}

pub struct SideWindow {
    /// Its capability is scoped to it.
    pub label: &'static str,
    /// The app's own page in the window's mode.
    pub url: &'static str,
    /// Logical pixels.
    pub min_size: (f64, f64),
    /// As in "could not open the Tasks window".
    pub name: &'static str,
    pub log_source: &'static str,
    /// Its place and options in `app.json`.
    pub part: WindowPart,
    pub title: fn(&AppHandle) -> String,
    /// From `setup`; true when a request to open it came before.
    pub start: fn(&AppHandle) -> bool,
    /// Tells its page.
    pub set_always_on_top: fn(&AppHandle, bool),
    /// False: its page was asked about unsaved work, and closes the window once that is settled.
    pub close_requested: fn(&AppHandle) -> bool,
    /// What it was sent and told ends with the page: a part of [`crate::listeners::PageGone`].
    pub page_gone: fn(&AppHandle),
}

/// For a page's word that it heard the close question. One that works says so at once, whatever it
/// asks the user then.
pub const HEARD_WAIT: Duration = Duration::from_secs(5);

/// The close questions that no page has heard yet, per window label.
#[derive(Default)]
pub struct CloseQuestions {
    inner: Mutex<Unheard>,
}

#[derive(Default)]
struct Unheard {
    round: u64,
    waiting: HashMap<String, (u64, Instant)>,
}

impl CloseQuestions {
    /// The page was asked: the round of the wait that begins. None while an earlier one stands,
    /// natively asked or not, for at most [`CONFIRM_DEADLINE`].
    pub fn asked(&self, label: &str, now: Instant) -> Option<u64> {
        let mut inner = lock(&self.inner);
        if let Some((_, since)) = inner.waiting.get(label) {
            if now.saturating_duration_since(*since) < CONFIRM_DEADLINE {
                return None;
            }
        }
        inner.round += 1;
        let round = inner.round;
        inner.waiting.insert(label.to_owned(), (round, now));
        Some(round)
    }

    /// The page heard it, or is gone.
    pub fn heard(&self, label: &str) {
        lock(&self.inner).waiting.remove(label);
    }

    /// Whether `round` still waits.
    pub fn silent(&self, label: &str, round: u64) -> bool {
        let inner = lock(&self.inner);
        inner.waiting.get(label).is_some_and(|(r, _)| *r == round)
    }

    /// The native question's answer: true when the window closes now. A page that came back
    /// meanwhile asks itself, so nothing closes.
    pub fn answered(&self, label: &str, round: u64, close: bool) -> bool {
        let silent = self.silent(label, round);
        if silent {
            self.heard(label);
        }
        silent && close
    }
}

/// How much of the top-left corner must lie on the saved monitor's work area for the saved position
/// to count.
const CORNER: (i32, i32) = (48, 32);

/// In physical desktop pixels.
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

/// While its monitor is still connected and the window's corner is on its work area.
pub fn saved_place(
    x: Option<i32>,
    y: Option<i32>,
    monitor: Option<&str>,
    monitors: &[MonitorArea],
) -> Option<(i32, i32)> {
    let (x, y, name) = (x?, y?, monitor?);
    let m = monitors.iter().find(|m| m.name.as_deref() == Some(name))?;
    m.contains(x.saturating_add(CORNER.0), y.saturating_add(CORNER.1))
        .then_some((x, y))
}

/// [`saved_place`], else centered on `fallback`; None without one: the window system decides.
pub fn placement(
    saved: &WindowPlace,
    monitors: &[MonitorArea],
    fallback: Option<&MonitorArea>,
) -> Option<(i32, i32)> {
    if let Some(place) = saved_place(saved.x, saved.y, saved.monitor.as_deref(), monitors) {
        return Some(place);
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

/// As measured now, to record with [`Measured::apply`].
struct Measured {
    maximized: bool,
    size: Option<LogicalSize<f64>>,
    position: Option<PhysicalPosition<i32>>,
    monitor: Option<String>,
}

fn measure(window: &Window) -> Measured {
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
    /// Size and position only while the window is not maximized, so un-maximizing after a restart
    /// returns to the last normal geometry.
    fn apply(self, s: &mut WindowPlace) {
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

impl SideWindow {
    pub fn report(&self, what: &str, r: tauri::Result<()>) {
        if let Err(e) = r {
            crate::diag_warn!(
                self.log_source,
                "kodare: could not {what} {}: {e}",
                self.name
            );
        }
    }

    fn save(&self, app: &AppHandle) {
        let saved = crate::paths::ensure_config_dir()
            .and_then(|dir| app.state::<AppStateStore>().save(&dir));
        if let Err(e) = saved {
            crate::diag_warn!(
                self.log_source,
                "kodare: could not save the state of {}: {e}",
                self.name
            );
        }
    }

    fn saved(&self, app: &AppHandle) -> WindowPlace {
        app.state::<AppStateStore>()
            .side_window(self.part)
            .unwrap_or_default()
    }

    fn update(&self, app: &AppHandle, change: impl FnOnce(&mut WindowPlace)) -> bool {
        app.state::<AppStateStore>()
            .update_side_window(self.part, change)
    }

    /// Or shows it when it is open; `focus` false leaves the keyboard where it is.
    pub fn open(&self, app: &AppHandle, focus: bool) -> AppResult<()> {
        if let Some(window) = app.get_webview_window(self.label) {
            if window.is_minimized().unwrap_or(false) {
                self.report("unminimize", window.unminimize());
            }
            self.report("show", window.show());
            if focus {
                self.report("focus", window.set_focus());
            }
            return Ok(());
        }
        let saved = self.saved(app);
        // Built in the effective theme, so it does not flash.
        let look = crate::appearance::current(app);
        let window = WebviewWindowBuilder::new(app, self.label, WebviewUrl::App(self.url.into()))
            .title((self.title)(app))
            .inner_size(saved.width, saved.height)
            .min_inner_size(self.min_size.0, self.min_size.1)
            .resizable(true)
            .visible(false)
            .focused(focus)
            .always_on_top(saved.always_on_top)
            .background_color(look.palette.canvas())
            .theme(Some(look.theme.native()))
            .initialization_script(look.init_script())
            .build()
            .map_err(|e| AppError::Io(format!("could not open {}: {e}", self.name)))?;
        self.place_and_show(app, &window, &saved, focus);
        // A crash of its web process reloads it.
        crate::crash::watch_page(&window);
        self.update(app, |s| s.open = true);
        self.save(app);
        Ok(())
    }

    fn place_and_show(
        &self,
        app: &AppHandle,
        window: &WebviewWindow,
        saved: &WindowPlace,
        focus: bool,
    ) {
        self.report(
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
            self.report("place", window.set_position(PhysicalPosition::new(x, y)));
        }
        if saved.maximized {
            self.report("maximize", window.maximize());
        }
        self.report("show", window.show());
        if focus {
            self.report("focus", window.set_focus());
        }
    }

    fn track(&self, window: &Window) {
        let measured = measure(window);
        if self.update(window.app_handle(), |s| measured.apply(s)) {
            crate::app_state::save_soon(window.app_handle());
        }
    }

    pub fn on_window_event(&'static self, window: &Window, event: &WindowEvent) {
        let app = window.app_handle();
        match event {
            WindowEvent::Moved(_)
            | WindowEvent::Resized(_)
            | WindowEvent::ScaleFactorChanged { .. } => self.track(window),
            // The user closed it (Kodare's own exit destroys it without this event): not open at
            // the next start.
            WindowEvent::CloseRequested { api, .. } => {
                if !(self.close_requested)(app) {
                    api.prevent_close();
                    self.report("focus", window.set_focus());
                    self.wait_until_heard(app);
                    return;
                }
                self.track(window);
                self.update(app, |s| s.open = false);
                self.save(app);
            }
            WindowEvent::Destroyed => {
                app.state::<crate::listeners::PageGone>()
                    .tell(app, self.label);
            }
            _ => {}
        }
    }

    fn wait_until_heard(&'static self, app: &AppHandle) {
        let questions = app.state::<CloseQuestions>();
        let Some(round) = questions.asked(self.label, Instant::now()) else {
            return;
        };
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(HEARD_WAIT);
            if app.state::<CloseQuestions>().silent(self.label, round) {
                self.ask_natively(&app, round);
            }
        });
    }

    fn ask_natively(&'static self, app: &AppHandle, round: u64) {
        crate::diag_warn!(
            self.log_source,
            "kodare: the page of {} does not respond to the close question; asking natively",
            self.name
        );
        let handle = app.clone();
        let text = format!(
            "Kodare asked {} about its unsaved text and got no response in {} seconds.\n\nClose \
             without saving? Its unsaved text may be lost.",
            self.name,
            HEARD_WAIT.as_secs()
        );
        let buttons = crate::window::CLOSE_OR_WAIT;
        crate::window::ask_natively(app, "Window not responding", text, buttons, move |close| {
            let questions = handle.state::<CloseQuestions>();
            if !questions.answered(self.label, round, close == Some(true)) {
                return;
            }
            crate::diag_warn!(
                self.log_source,
                "kodare: closing {} without saving (confirmed by the user)",
                self.name
            );
            self.update(&handle, |s| s.open = false);
            self.save(&handle);
            if let Some(window) = handle.get_webview_window(self.label) {
                self.report("close", window.destroy());
            }
        });
    }

    /// Applied and saved.
    pub fn keep_on_top(&self, app: &AppHandle, on: bool) -> AppResult<()> {
        if let Some(window) = app.get_webview_window(self.label) {
            window
                .set_always_on_top(on)
                .map_err(|e| AppError::Io(format!("could not keep the window on top: {e}")))?;
        }
        self.update(app, |s| s.always_on_top = on);
        (self.set_always_on_top)(app, on);
        self.save(app);
        Ok(())
    }

    /// As the user's own close: with unsaved work its page is asked first.
    pub fn close(&self, app: &AppHandle) {
        if let Some(window) = app.get_webview_window(self.label) {
            self.report("close", window.close());
        }
    }
}

/// From a page asked about its unsaved work, before it asks the user.
#[tauri::command]
pub fn side_window_close_heard(
    webview: tauri::Webview,
    questions: tauri::State<'_, CloseQuestions>,
) {
    questions.heard(webview.label());
}

/// From `setup`, after the main window is shown: those the command line asked for, and those open
/// when Kodare last closed.
pub fn at_start(app: &AppHandle) {
    for side in ALL {
        let saved = side.saved(app);
        (side.set_always_on_top)(app, saved.always_on_top);
        let requested = (side.start)(app);
        if requested || saved.open {
            if let Err(e) = side.open(app, requested) {
                crate::diag_warn!(side.log_source, "kodare: {e}");
            }
        }
    }
}

/// After `app.json` was written, so they stay "open" for the next start.
pub fn close_at_exit(app: &AppHandle) {
    for side in ALL {
        if let Some(window) = app.get_webview_window(side.label) {
            side.report("close", window.destroy());
        }
    }
}
