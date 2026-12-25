//! `$XDG_CONFIG_HOME/kodare/app.json`: application state written by the app.

use kodare_core::sync::lock;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned_private, Source, Versioned};

pub const APP_STATE_VERSION: u32 = 1;
const MAX_RECENT: usize = 10;
/// In logical pixels.
pub const WINDOW_MIN: f64 = 200.0;
pub const WINDOW_MAX: f64 = 32_768.0;
pub const SAVE_SOON: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    pub version: u32,
    /// In tab order.
    #[serde(default)]
    pub projects: Vec<String>,
    /// Index into `projects`.
    #[serde(default)]
    pub active: Option<usize>,
    #[serde(default)]
    pub window: WindowState,
    /// Newest first, at most [`MAX_RECENT`].
    #[serde(default)]
    pub recent: Vec<String>,
    #[serde(default)]
    pub inbox: WindowPlace,
    #[serde(default)]
    pub tasks_window: WindowPlace,
    #[serde(default)]
    pub documents_window: WindowPlace,
    /// Finished or skipped. Missing in the file of an earlier Kodare: true, as only a first start offers the guide.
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
            inbox: WindowPlace::default(),
            tasks_window: WindowPlace::default(),
            documents_window: WindowPlace::default(),
            guide_seen: false,
        }
    }
}

impl Versioned for AppState {
    const VERSION: u32 = APP_STATE_VERSION;
    /// After a downgrade the state comes back from a newer file as far as it reads; that file is not written.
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
    /// The outer position in physical pixels, when the window system reports one (Wayland does not).
    pub x: Option<i32>,
    pub y: Option<i32>,
    /// The position is used only while that monitor is still there.
    pub monitor: Option<String>,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: 1400.0,
            height: 900.0,
            maximized: false,
            fullscreen: false,
            x: None,
            y: None,
            monitor: None,
        }
    }
}

/// The state of a window beside the main one (Decision Inbox, Tasks, Documents).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowPlace {
    /// Logical (CSS) pixels of the inner size when not maximized.
    pub width: f64,
    pub height: f64,
    /// The outer position in physical pixels, when the window system reports one.
    pub x: Option<i32>,
    pub y: Option<i32>,
    /// The position is used only while that monitor is still there.
    pub monitor: Option<String>,
    pub maximized: bool,
    /// Open when Kodare last closed (or now): the next start opens it again.
    pub open: bool,
    /// The user's option.
    pub always_on_top: bool,
}

/// Which of the windows' states in [`AppState`].
pub type WindowPart = fn(&mut AppState) -> &mut WindowPlace;

impl Default for WindowPlace {
    fn default() -> Self {
        Self {
            width: 1100.0,
            height: 720.0,
            x: None,
            y: None,
            monitor: None,
            maximized: false,
            open: false,
            always_on_top: false,
        }
    }
}

/// In physical pixels: anything further out is not a real desktop.
pub const POSITION_LIMIT: i32 = 1_000_000;

impl WindowPlace {
    /// An implausible size becomes the default's; an implausible position or monitor name none.
    fn normalize(&mut self) {
        let defaults = Self::default();
        let plausible = |v: f64| v.is_finite() && (WINDOW_MIN..=WINDOW_MAX).contains(&v);
        if !plausible(self.width) {
            self.width = defaults.width;
        }
        if !plausible(self.height) {
            self.height = defaults.height;
        }
        plausible_place(&mut self.x, &mut self.y, &mut self.monitor);
    }
}

fn plausible_place(x: &mut Option<i32>, y: &mut Option<i32>, monitor: &mut Option<String>) {
    let near =
        |v: Option<i32>| v.is_some_and(|v| v.unsigned_abs() <= POSITION_LIMIT.unsigned_abs());
    if !near(*x) || !near(*y) {
        (*x, *y) = (None, None);
    }
    if monitor
        .as_ref()
        .is_some_and(|name| name.is_empty() || name.len() > 256)
    {
        *monitor = None;
    }
}

impl AppState {
    /// Enforces the invariants on data from disk or the frontend. `active` follows its root when duplicates go.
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
        plausible_place(
            &mut self.window.x,
            &mut self.window.y,
            &mut self.window.monitor,
        );
        self.inbox.normalize();
        self.tasks_window.normalize();
        self.documents_window.normalize();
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
    /// The home folder as `HOME` names it and, when different, its canonical path (Fedora Atomic's `/home` is a
    /// link).
    pub homes: Vec<String>,
}

/// Nothing for a missing, relative or non-UTF-8 home, or for `/` (every path would become `~`).
fn home_folders(home: Option<&Path>) -> Vec<String> {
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
    if let Ok(canonical) = kodare_core::platform::os::canonicalize(home) {
        push(&canonical);
    }
    homes
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub root: String,
    /// The root is an existing folder.
    pub exists: bool,
}

/// Only absolute paths count as existing.
fn recent_status(roots: &[String]) -> Vec<RecentProject> {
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

/// The part the frontend owns; the backend tracks the window geometry itself (`crate::window`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSession {
    pub projects: Vec<String>,
    pub active: Option<usize>,
    pub recent: Vec<String>,
}

/// The state in memory and the single writer of `app.json`, which is read once. If an unusable file could not be
/// moved aside at load, every save is refused, so the user's file is never replaced.
#[derive(Default)]
pub struct AppStateStore {
    inner: Mutex<Inner>,
    /// Held for a whole write, so writes stay in order. `inner` is held only for the snapshot: the UI thread
    /// waits for the disk only at the close.
    writer: Mutex<()>,
    /// A write is on its way ([`save_soon`]).
    soon: AtomicBool,
}

#[derive(Default)]
struct Inner {
    /// `None` until the first load.
    current: Option<AppState>,
    /// Not yet handed to the frontend.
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
    // An unusable file that could not be moved aside, or a newer Kodare's file.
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
        lock(&self.inner)
    }

    /// The caller holds `writer`.
    fn write(config_dir: &Path, snapshot: AppResult<AppState>) -> AppResult<()> {
        save_versioned_private(&app_state_path(config_dir), &snapshot?)
    }

    /// Before there is a page: the load notices are kept for it.
    pub fn at_setup(&self, config_dir: Option<&Path>) -> AppState {
        self.lock().ensure_loaded(config_dir).clone()
    }

    /// The page's. Each load notice is returned once.
    pub fn load(&self, config_dir: Option<&Path>) -> AppStateLoaded {
        let mut inner = self.lock();
        let state = inner.ensure_loaded(config_dir).clone();
        AppStateLoaded {
            state,
            notices: std::mem::take(&mut inner.notices),
            homes: vec![],
        }
    }

    pub fn save_session(&self, config_dir: &Path, session: AppSession) -> AppResult<()> {
        let _writer = lock(&self.writer);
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

    /// None before the load.
    fn read<T>(&self, part: impl FnOnce(&AppState) -> T) -> Option<T> {
        self.lock().current.as_ref().map(part)
    }

    /// Ignored before the load; written by the next save. Whether anything changed.
    fn change(&self, change: impl FnOnce(&mut AppState)) -> bool {
        let mut inner = self.lock();
        let Some(current) = inner.current.as_mut() else {
            return false;
        };
        let mut next = current.clone();
        change(&mut next);
        let next = next.normalized();
        let changed = next != *current;
        *current = next;
        changed
    }

    pub fn window(&self) -> Option<WindowState> {
        self.read(|s| s.window.clone())
    }

    pub fn set_window(&self, window: WindowState) -> bool {
        self.change(|s| s.window = window)
    }

    /// The root of the project the user looks at, as last saved by the frontend.
    pub fn active_root(&self) -> Option<PathBuf> {
        self.read(|s| s.projects.get(s.active?).map(PathBuf::from))?
    }

    pub fn recent(&self) -> Vec<String> {
        self.lock()
            .current
            .as_ref()
            .map(|s| s.recent.clone())
            .unwrap_or_default()
    }

    pub fn side_window(&self, part: WindowPart) -> Option<WindowPlace> {
        self.read(|s| part(&mut s.clone()).clone())
    }

    pub fn update_side_window(
        &self,
        part: WindowPart,
        change: impl FnOnce(&mut WindowPlace),
    ) -> bool {
        self.change(|s| change(part(s)))
    }

    /// Loads the state first.
    pub fn guide_seen(&self, config_dir: Option<&Path>) -> bool {
        self.lock().ensure_loaded(config_dir).guide_seen
    }

    pub fn set_guide_seen(&self, config_dir: &Path) -> AppResult<()> {
        let _writer = lock(&self.writer);
        let snapshot = {
            let mut inner = self.lock();
            inner.ensure_loaded(Some(config_dir)).guide_seen = true;
            inner.snapshot(config_dir)
        };
        Self::write(config_dir, snapshot)
    }

    pub fn save(&self, config_dir: &Path) -> AppResult<()> {
        let _writer = lock(&self.writer);
        let snapshot = self.lock().snapshot(config_dir);
        Self::write(config_dir, snapshot)
    }
}

/// After a window was moved or resized, so a crash does not lose it: at most one write per [`SAVE_SOON`].
pub fn save_soon(app: &tauri::AppHandle) {
    use tauri::Manager;
    if app
        .state::<AppStateStore>()
        .soon
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SAVE_SOON);
        let store = app.state::<AppStateStore>();
        store.soon.store(false, Ordering::SeqCst);
        if let Err(e) = crate::paths::ensure_config_dir().and_then(|dir| store.save(&dir)) {
            crate::diag_warn!("window", "kodare: could not save the windows' places: {e}");
        }
    });
}

#[tauri::command(async)]
pub fn app_state_load(
    store: tauri::State<'_, AppStateStore>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
) -> AppResult<AppStateLoaded> {
    let mut loaded = store.load(crate::paths::config_dir().as_deref());
    // Of a page that is gone, which had not saved them: their terminals run.
    let open = registry.roots().into_iter();
    let open = open.filter_map(|(_, root)| root.into_os_string().into_string().ok());
    loaded.state.projects.extend(open);
    dedupe(&mut loaded.state.projects);
    let home = crate::xdg::home();
    loaded.homes = home_folders(home.as_deref());
    Ok(loaded)
}

/// Only the list Kodare saved is checked: the page cannot probe other paths.
#[tauri::command(async)]
pub fn recent_projects(store: tauri::State<'_, AppStateStore>) -> Vec<RecentProject> {
    recent_status(&store.recent())
}

/// A first start: the guide was never finished or skipped, and there is no global settings file yet.
fn offers_guide(seen: bool, config_dir: Option<&Path>) -> bool {
    !seen && config_dir.is_some_and(|d| !kodare_core::settings::global_settings_path(d).exists())
}

#[tauri::command(async)]
pub fn guide_status(store: tauri::State<'_, AppStateStore>) -> bool {
    let dir = crate::paths::config_dir();
    offers_guide(store.guide_seen(dir.as_deref()), dir.as_deref())
}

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
