//! `$XDG_CONFIG_HOME/kodare/app.json` — application state written by the app (REQ-PER-04, REQ-PRJ-08).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned_private, Source, Versioned};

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
    /// The Tasks window with the kanban board (T-TASK-e): the same kind of state as the Inbox window's.
    #[serde(default)]
    pub tasks_window: InboxWindowState,
    /// The Documents window (TASK-000090): the same kind of state as the Inbox window's.
    #[serde(default)]
    pub documents_window: InboxWindowState,
    /// The Documents window's terminal pane (TASK-000100): shown or not, and its share of the window's height.
    #[serde(default)]
    pub documents_terminal: DocumentsTerminal,
    /// The setup guide (TASK-000087, DEC-000041) was finished or skipped. Missing in the file of an earlier Kodare:
    /// true — only a first start offers the guide by itself.
    #[serde(default = "guide_seen_when_missing")]
    pub guide_seen: bool,
}

fn guide_seen_when_missing() -> bool {
    true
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
            tasks_window: InboxWindowState::default(),
            documents_window: InboxWindowState::default(),
            documents_terminal: DocumentsTerminal::default(),
            guide_seen: false,
        }
    }
}

impl Versioned for AppState {
    const VERSION: u32 = APP_STATE_VERSION;
    /// After a downgrade the open projects and the window come back from a newer `app.json` as far as they read; the
    /// file itself is not written (T-INV-21, D-199).
    const READ_NEWER: bool = true;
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

/// The Documents window's terminal pane (TASK-000100, DEC-000049): whether it is shown, and the share of the window's
/// body (below its header) it takes. Hidden by default: the shell starts the first time the user shows it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DocumentsTerminal {
    pub visible: bool,
    /// The pane's share of the body's height, [`DocumentsTerminal::SPLIT_MIN`]..=[`DocumentsTerminal::SPLIT_MAX`].
    pub split: f64,
}

impl DocumentsTerminal {
    pub const SPLIT_MIN: f64 = 0.1;
    pub const SPLIT_MAX: f64 = 0.9;
    pub const SPLIT_DEFAULT: f64 = 0.35;

    /// A share within the bounds (a value that is not a number: the default).
    pub fn normalized(self) -> Self {
        let split = if self.split.is_finite() {
            self.split.clamp(Self::SPLIT_MIN, Self::SPLIT_MAX)
        } else {
            Self::SPLIT_DEFAULT
        };
        Self { split, ..self }
    }
}

impl Default for DocumentsTerminal {
    fn default() -> Self {
        Self {
            visible: false,
            split: Self::SPLIT_DEFAULT,
        }
    }
}

/// Bounds for a restored window position, in physical pixels (anything further out is not a real desktop).
pub const POSITION_LIMIT: i32 = 1_000_000;

impl InboxWindowState {
    /// A plausible size (else the default's), a position with both coordinates near a real desktop (else none), and
    /// a monitor name of a sane length (else none).
    fn normalize(&mut self) {
        let defaults = Self::default();
        let plausible = |v: f64| v.is_finite() && (WINDOW_MIN..=WINDOW_MAX).contains(&v);
        if !plausible(self.width) {
            self.width = defaults.width;
        }
        if !plausible(self.height) {
            self.height = defaults.height;
        }
        let near = |v: Option<i32>| v.filter(|v| v.abs() <= POSITION_LIMIT);
        let (x, y) = (near(self.x), near(self.y));
        // A position needs both coordinates.
        (self.x, self.y) = if x.is_some() && y.is_some() {
            (x, y)
        } else {
            (None, None)
        };
        if let Some(name) = &self.monitor {
            if name.is_empty() || name.len() > 256 {
                self.monitor = None;
            }
        }
    }
}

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
        self.inbox.normalize();
        self.tasks_window.normalize();
        self.documents_window.normalize();
        self.documents_terminal = self.documents_terminal.normalized();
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
    /// The home folder as `HOME` names it and, when different, its canonical path (Fedora Atomic's `/home` is a link
    /// to `/var/home`): the terminal header shows these as `~` (T-INV-57, UX-07). Empty without a usable `HOME`.
    pub homes: Vec<String>,
}

/// The home folder's spellings for [`AppStateLoaded::homes`]: `home` without a trailing slash, then its canonical
/// path when that differs. Nothing for a missing, relative, non-UTF-8 home or for `/` itself (every path would become
/// `~`).
pub fn home_folders(home: Option<&Path>) -> Vec<String> {
    let Some(home) = home.filter(|h| h.is_absolute()) else {
        return vec![];
    };
    let mut homes = Vec::new();
    let mut push = |p: &Path| {
        if let Some(s) = p.to_str() {
            let s = s.trim_end_matches('/');
            if !s.is_empty() && !homes.iter().any(|h| h == s) {
                homes.push(s.to_owned());
            }
        }
    };
    push(home);
    if let Ok(canonical) = std::fs::canonicalize(home) {
        push(&canonical);
    }
    homes
}

/// A recently opened folder and whether it is still there (`recent_projects`, T-INV-57, UX-03).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub root: String,
    /// The root is an existing folder (a missing one is listed as "Not found").
    pub exists: bool,
}

/// Each of `roots` with whether it is an existing folder (an absolute path only).
pub fn recent_status(roots: &[String]) -> Vec<RecentProject> {
    roots
        .iter()
        .take(MAX_RECENT)
        .map(|root| {
            let path = Path::new(root);
            RecentProject {
                root: root.clone(),
                exists: path.is_absolute() && path.is_dir(),
            }
        })
        .collect()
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
    // Not writable: an unusable file that could not be moved aside, or a newer Kodare's file (T-INV-21, D-199).
    let blocked = (!loaded.writable).then(|| {
        format!(
            "{} is kept as it is (see the notice at start), so it is not overwritten",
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
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Writes `snapshot`'s result; the caller holds `writer`.
    fn write(config_dir: &Path, snapshot: AppResult<AppState>) -> AppResult<()> {
        save_versioned_private(&app_state_path(config_dir), &snapshot?)
    }

    /// Reads `app.json` from `config_dir` on the first call (without a usable config directory: defaults with a
    /// notice); later calls return the in-memory state. Each load notice is returned once.
    pub fn load(&self, config_dir: Option<&Path>) -> AppStateLoaded {
        let mut inner = self.lock();
        let state = inner.ensure_loaded(config_dir).clone();
        AppStateLoaded {
            state,
            notices: std::mem::take(&mut inner.notices),
            homes: vec![],
        }
    }

    /// Replaces the frontend-owned part of the state and writes `app.json`.
    pub fn save_session(&self, config_dir: &Path, session: AppSession) -> AppResult<()> {
        let _writer = self
            .writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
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

    /// The recently opened roots as last saved by the frontend (or loaded), newest first; none before the load.
    pub fn recent(&self) -> Vec<String> {
        self.lock()
            .current
            .as_ref()
            .map(|s| s.recent.clone())
            .unwrap_or_default()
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

    /// The Tasks window's state recorded in memory (T-TASK-e).
    pub fn tasks_window(&self) -> Option<InboxWindowState> {
        self.lock().current.as_ref().map(|s| s.tasks_window.clone())
    }

    /// Changes the Tasks window's state in memory (ignored before the load); written by the next save.
    pub fn update_tasks_window(&self, change: impl FnOnce(&mut InboxWindowState)) {
        if let Some(current) = self.lock().current.as_mut() {
            change(&mut current.tasks_window);
            *current = current.clone().normalized();
        }
    }

    /// The Documents window's state recorded in memory (TASK-000090).
    pub fn documents_window(&self) -> Option<InboxWindowState> {
        self.lock()
            .current
            .as_ref()
            .map(|s| s.documents_window.clone())
    }

    /// Changes the Documents window's state in memory (ignored before the load); written by the next save.
    pub fn update_documents_window(&self, change: impl FnOnce(&mut InboxWindowState)) {
        if let Some(current) = self.lock().current.as_mut() {
            change(&mut current.documents_window);
            *current = current.clone().normalized();
        }
    }

    /// The Documents window's terminal pane recorded in memory (TASK-000100).
    pub fn documents_terminal(&self) -> Option<DocumentsTerminal> {
        self.lock().current.as_ref().map(|s| s.documents_terminal)
    }

    /// Records the Documents window's terminal pane in memory (ignored before the load); written by the next save.
    pub fn set_documents_terminal(&self, terminal: DocumentsTerminal) {
        if let Some(current) = self.lock().current.as_mut() {
            current.documents_terminal = terminal.normalized();
        }
    }

    /// Whether the setup guide was finished or skipped (TASK-000087); loads the state first.
    pub fn guide_seen(&self, config_dir: Option<&Path>) -> bool {
        self.lock().ensure_loaded(config_dir).guide_seen
    }

    /// Records that the setup guide was finished or skipped, and writes `app.json`.
    pub fn set_guide_seen(&self, config_dir: &Path) -> AppResult<()> {
        let _writer = self
            .writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let snapshot = {
            let mut inner = self.lock();
            inner.ensure_loaded(Some(config_dir)).guide_seen = true;
            inner.snapshot(config_dir)
        };
        Self::write(config_dir, snapshot)
    }

    /// Writes the current state, e.g. at exit to record the window geometry.
    pub fn save(&self, config_dir: &Path) -> AppResult<()> {
        let _writer = self
            .writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let snapshot = self.lock().snapshot(config_dir);
        Self::write(config_dir, snapshot)
    }
}

#[tauri::command(async)]
pub fn app_state_load(store: tauri::State<'_, AppStateStore>) -> AppResult<AppStateLoaded> {
    let mut loaded = store.load(crate::paths::config_dir().as_deref());
    let home = std::env::var_os("HOME").map(PathBuf::from);
    loaded.homes = home_folders(home.as_deref());
    Ok(loaded)
}

/// The recent folders Kodare knows (the frontend's last saved list) and which of them still exist, for the start
/// screen and the `+` menu (T-INV-57, UX-03). Only that list is checked: the page cannot probe other paths.
#[tauri::command(async)]
pub fn recent_projects(store: tauri::State<'_, AppStateStore>) -> Vec<RecentProject> {
    recent_status(&store.recent())
}

/// Whether Kodare offers the setup guide by itself now (TASK-000087): a first start — the guide was never finished or
/// skipped, and there is no global settings file yet (a Kodare that was set up some other way is not asked).
pub fn offers_guide(seen: bool, config_dir: Option<&Path>) -> bool {
    !seen && config_dir.is_some_and(|d| !d.join("settings.json").exists())
}

#[tauri::command(async)]
pub fn guide_status(store: tauri::State<'_, AppStateStore>) -> bool {
    let dir = crate::paths::config_dir();
    offers_guide(store.guide_seen(dir.as_deref()), dir.as_deref())
}

/// The setup guide was finished or skipped: not offered by itself again (Settings and the start screen still run it).
#[tauri::command(async)]
pub fn guide_done(store: tauri::State<'_, AppStateStore>) -> AppResult<()> {
    store.set_guide_seen(&crate::paths::ensure_config_dir()?)
}

#[tauri::command(async)]
pub fn app_state_save(
    store: tauri::State<'_, AppStateStore>,
    session: AppSession,
) -> AppResult<()> {
    store.save_session(&crate::paths::ensure_config_dir()?, session)
}
