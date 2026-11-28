//! `$XDG_CONFIG_HOME/kodare/app.json` — application state written by the app (REQ-PER-04, REQ-PRJ-08).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned, Source, Versioned};

pub const APP_STATE_VERSION: u32 = 1;
pub const MAX_RECENT: usize = 10;
/// Bounds for a restored window dimension, in logical pixels.
pub const WINDOW_MIN: f64 = 200.0;
pub const WINDOW_MAX: f64 = 32_768.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    pub version: u32,
    /// Open project roots in tab order.
    #[serde(default)]
    pub projects: Vec<String>,
    /// Index into `projects` of the active tab.
    #[serde(default)]
    pub active: Option<usize>,
    #[serde(default)]
    pub window: WindowState,
    /// Most recently opened roots, newest first, at most [`MAX_RECENT`].
    #[serde(default)]
    pub recent: Vec<String>,
    /// The Decision Inbox window (T-M7-06): its geometry, whether it was open, and its two options.
    #[serde(default)]
    pub inbox: InboxWindowState,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            version: APP_STATE_VERSION,
            projects: vec![],
            active: None,
            window: WindowState::default(),
            recent: vec![],
            inbox: InboxWindowState::default(),
        }
    }
}

impl Versioned for AppState {
    const VERSION: u32 = APP_STATE_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowState {
    /// Logical (CSS) pixels of the inner size when neither maximized nor fullscreen.
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
    pub fullscreen: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: 1400.0,
            height: 900.0,
            maximized: false,
            fullscreen: false,
        }
    }
}

/// The Decision Inbox window's state (T-M7-06, D-164): tracked by the backend like the main window's geometry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct InboxWindowState {
    /// Logical (CSS) pixels of the inner size when not maximized.
    pub width: f64,
    pub height: f64,
    /// The outer position in physical pixels (desktop coordinates), when the window system reports one.
    pub x: Option<i32>,
    pub y: Option<i32>,
    /// The name of the monitor it was on: the position is used only while that monitor is still there.
    pub monitor: Option<String>,
    pub maximized: bool,
    /// Open when Kodare last closed (or now).
    pub open: bool,
    /// Open it again at start when it was open (the user's option in the window).
    pub reopen: bool,
    /// Keep it above other windows (the user's option in the window).
    pub always_on_top: bool,
}

impl Default for InboxWindowState {
    fn default() -> Self {
        Self {
            width: 1100.0,
            height: 720.0,
            x: None,
            y: None,
            monitor: None,
            maximized: false,
            open: false,
            reopen: false,
            always_on_top: false,
        }
    }
}

/// Bounds for a restored window position, in physical pixels (anything further out is not a real desktop).
pub const POSITION_LIMIT: i32 = 1_000_000;

impl AppState {
    /// Enforces invariants on data from disk or from the frontend: current version, at most [`MAX_RECENT`] recent
    /// roots, no duplicate roots (first occurrence wins; `active` follows its root), a valid `active` index and a
    /// plausible window size (each dimension finite and within [`WINDOW_MIN`, `WINDOW_MAX`], else its default).
    pub fn normalized(mut self) -> Self {
        self.version = APP_STATE_VERSION;
        let active_root = self.active.and_then(|i| self.projects.get(i).cloned());
        dedupe(&mut self.projects);
        self.active = active_root.and_then(|r| self.projects.iter().position(|p| *p == r));
        dedupe(&mut self.recent);
        self.recent.truncate(MAX_RECENT);
        let defaults = WindowState::default();
        let plausible = |v: f64| v.is_finite() && (WINDOW_MIN..=WINDOW_MAX).contains(&v);
        if !plausible(self.window.width) {
            self.window.width = defaults.width;
        }
        if !plausible(self.window.height) {
            self.window.height = defaults.height;
        }
        let inbox = InboxWindowState::default();
        if !plausible(self.inbox.width) {
            self.inbox.width = inbox.width;
        }
        if !plausible(self.inbox.height) {
            self.inbox.height = inbox.height;
        }
        let near = |v: Option<i32>| v.filter(|v| v.abs() <= POSITION_LIMIT);
        let (x, y) = (near(self.inbox.x), near(self.inbox.y));
        // A position needs both coordinates.
        (self.inbox.x, self.inbox.y) = if x.is_some() && y.is_some() {
            (x, y)
        } else {
            (None, None)
        };
        if let Some(name) = &self.inbox.monitor {
            if name.is_empty() || name.len() > 256 {
                self.inbox.monitor = None;
            }
        }
        self
    }
}

fn dedupe(items: &mut Vec<String>) {
    let mut seen = std::collections::HashSet::new();
    items.retain(|i| seen.insert(i.clone()));
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStateLoaded {
    pub state: AppState,
    pub notices: Vec<String>,
}

pub fn app_state_path(config_dir: &Path) -> PathBuf {
    config_dir.join("app.json")
}

/// The part of [`AppState`] the frontend owns and saves (`app_state_save`). The window geometry is tracked by the
/// backend itself (see `crate::window`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSession {
    pub projects: Vec<String>,
    pub active: Option<usize>,
    pub recent: Vec<String>,
}

/// The in-memory application state and the single writer of `app.json`.
///
/// The file is read once (at startup, before the window is shown); later loads return the in-memory state. Saves
/// write the whole state: the frontend's session merged with the backend-tracked window geometry. If an unusable
/// file could not be moved aside at load, every save is refused so the user's file is never replaced (REQ-PER-08).
#[derive(Default)]
pub struct AppStateStore {
    inner: Mutex<Inner>,
    /// Held for a whole write (snapshot + disk I/O), so writes stay in order. `inner` is held only for the
    /// snapshot: window tracking on the UI thread never waits for the disk (F-T-M1-07-04).
    writer: Mutex<()>,
}

#[derive(Default)]
struct Inner {
    /// `None` until the first load.
    current: Option<AppState>,
    /// Load notices not yet handed to the frontend.
    notices: Vec<String>,
    blocked: Option<String>,
}

impl Inner {
    fn ensure_loaded(&mut self, config_dir: Option<&Path>) -> &mut AppState {
        if self.current.is_none() {
            let (state, notices, blocked) = read(config_dir);
            self.notices = notices;
            self.blocked = blocked;
            self.current = Some(state);
        }
        self.current.get_or_insert_with(AppState::default)
    }

    /// The state to write, or why it must not be written.
    fn snapshot(&mut self, config_dir: &Path) -> AppResult<AppState> {
        let state = self.ensure_loaded(Some(config_dir)).clone();
        match &self.blocked {
            Some(reason) => Err(AppError::NotWritable(reason.clone())),
            None => Ok(state),
        }
    }
}

fn read(config_dir: Option<&Path>) -> (AppState, Vec<String>, Option<String>) {
    let Some(dir) = config_dir else {
        return (
            AppState::default(),
            vec![
                "Neither XDG_CONFIG_HOME nor HOME is usable; open projects will not be remembered."
                    .into(),
            ],
            None,
        );
    };
    let path = app_state_path(dir);
    let loaded = load_app_state::<AppState>(&path, Source::Config);
    let blocked = (!loaded.writable).then(|| {
        format!(
            "{} could not be preserved, so it is not overwritten",
            path.display()
        )
    });
    (
        loaded.value.normalized(),
        loaded.notice.into_iter().collect(),
        blocked,
    )
}

impl AppStateStore {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("app state lock poisoned")
    }

    /// Writes `snapshot`'s result; the caller holds `writer`.
    fn write(config_dir: &Path, snapshot: AppResult<AppState>) -> AppResult<()> {
        save_versioned(&app_state_path(config_dir), &snapshot?)
    }

    /// Reads `app.json` from `config_dir` on the first call (without a usable config directory: defaults with a
    /// notice); later calls return the in-memory state. Each load notice is returned once.
    pub fn load(&self, config_dir: Option<&Path>) -> AppStateLoaded {
        let mut inner = self.lock();
        let state = inner.ensure_loaded(config_dir).clone();
        AppStateLoaded {
            state,
            notices: std::mem::take(&mut inner.notices),
        }
    }

    /// Replaces the frontend-owned part of the state and writes `app.json`.
    pub fn save_session(&self, config_dir: &Path, session: AppSession) -> AppResult<()> {
        let _writer = self.writer.lock().expect("app state writer poisoned");
        let snapshot = {
            let mut inner = self.lock();
            let current = inner.ensure_loaded(Some(config_dir));
            *current = AppState {
                projects: session.projects,
                active: session.active,
                recent: session.recent,
                ..current.clone()
            }
            .normalized();
            inner.snapshot(config_dir)
        };
        Self::write(config_dir, snapshot)
    }

    /// The window geometry recorded in memory (written with the next save).
    pub fn window(&self) -> Option<WindowState> {
        self.lock().current.as_ref().map(|s| s.window.clone())
    }

    /// Records the window geometry in memory; ignored before the state is loaded (the window is shown only after
    /// the load). Written by the next save.
    pub fn set_window(&self, window: WindowState) {
        if let Some(current) = self.lock().current.as_mut() {
            current.window = window;
            *current = current.clone().normalized();
        }
    }

    /// The Decision Inbox window's state recorded in memory.
    pub fn inbox(&self) -> Option<InboxWindowState> {
        self.lock().current.as_ref().map(|s| s.inbox.clone())
    }

    /// Changes the Decision Inbox window's state in memory (ignored before the load); written by the next save.
    pub fn update_inbox(&self, change: impl FnOnce(&mut InboxWindowState)) {
        if let Some(current) = self.lock().current.as_mut() {
            change(&mut current.inbox);
            *current = current.clone().normalized();
        }
    }

    /// Writes the current state, e.g. at exit to record the window geometry.
    pub fn save(&self, config_dir: &Path) -> AppResult<()> {
        let _writer = self.writer.lock().expect("app state writer poisoned");
        let snapshot = self.lock().snapshot(config_dir);
        Self::write(config_dir, snapshot)
    }
}

#[tauri::command(async)]
pub fn app_state_load(store: tauri::State<'_, AppStateStore>) -> AppResult<AppStateLoaded> {
    Ok(store.load(crate::paths::config_dir().as_deref()))
}

#[tauri::command(async)]
pub fn app_state_save(
    store: tauri::State<'_, AppStateStore>,
    session: AppSession,
) -> AppResult<()> {
    store.save_session(&crate::paths::ensure_config_dir()?, session)
}
