//! The theme with its palette and accent colour, and the zoom, of every window.
//! - The backend owns the effective theme: `appearance.theme`, and for `system` the desktop's
//!   preference ([`crate::platform::portal`]). Every change goes to each listening page, to the
//!   native windows and dialogs (`set_theme`) and to every web view's zoom.
//! - No flash at start: a window is built with an initialization script that sets the theme before
//!   the page parses, and with the palette's `--bg` as its canvas.

use kodare_core::sync::lock;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Manager;

pub use kodare_core::settings::{
    Accent, DarkPalette, LightPalette, ThemePreference, ZOOM_DEFAULT, ZOOM_MAX, ZOOM_MIN,
};

use crate::listeners::Listeners;

/// How long the start waits for the portal before the first window is built: dark meanwhile, and a
/// later answer still switches it.
pub const START_WAIT: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Dark,
    Light,
}

impl Theme {
    /// `data-theme` on `<html>` (src/styles/theme.css).
    pub fn name(self) -> &'static str {
        match self {
            Theme::Dark => "dark",
            Theme::Light => "light",
        }
    }

    /// For `set_theme`.
    pub fn native(self) -> tauri::Theme {
        match self {
            Theme::Dark => tauri::Theme::Dark,
            Theme::Light => tauri::Theme::Light,
        }
    }
}

/// `data-palette` on `<html>` (src/styles/theme.css): the colours of a theme.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Palette {
    Dark,
    Soft,
    Black,
    Light,
    Warm,
}

impl Palette {
    pub const ALL: [Self; 5] = [Self::Dark, Self::Soft, Self::Black, Self::Light, Self::Warm];

    fn of(theme: Theme, look: &LookSettings) -> Self {
        match theme {
            Theme::Dark => match look.dark {
                DarkPalette::Dark => Self::Dark,
                DarkPalette::Soft => Self::Soft,
                DarkPalette::Black => Self::Black,
            },
            Theme::Light => match look.light {
                LightPalette::Light => Self::Light,
                LightPalette::Warm => Self::Warm,
            },
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Soft => "soft",
            Self::Black => "black",
            Self::Light => "light",
            Self::Warm => "warm",
        }
    }

    /// Its `--bg`: the window's canvas before any CSS. Dark is also `backgroundColor` in
    /// tauri.conf.json.
    pub fn canvas(self) -> tauri::window::Color {
        let (r, g, b) = match self {
            Self::Dark => (0x0b, 0x10, 0x17),
            Self::Soft => (0x1d, 0x24, 0x2d),
            Self::Black => (0x00, 0x00, 0x00),
            Self::Light => (0xf3, 0xf5, 0xf8),
            Self::Warm => (0xe4, 0xdd, 0xcd),
        };
        tauri::window::Color(r, g, b, 0xff)
    }
}

/// `color_scheme`: the portal's; None: no portal, or no answer.
pub fn resolve(preference: ThemePreference, color_scheme: Option<u32>) -> Theme {
    match preference {
        ThemePreference::Dark => Theme::Dark,
        ThemePreference::Light => Theme::Light,
        // 0 (no preference, GNOME's default) and 2: light, as libadwaita apps do. 1, an unknown
        // value and no portal: dark.
        ThemePreference::System => match color_scheme {
            Some(0) | Some(2) => Theme::Light,
            _ => Theme::Dark,
        },
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub theme: Theme,
    pub palette: Palette,
    pub accent: Accent,
    /// Percent.
    pub zoom: u32,
}

impl Look {
    /// Runs before the page's own scripts and styles. `<html>` may not exist yet: it is then set as
    /// soon as the parser adds it.
    pub fn init_script(&self) -> String {
        // The stylesheet's fonts and the page protocol's address depend on it; Linux needs none.
        let platform = if cfg!(target_os = "macos") {
            "r.dataset.platform=\"mac\";"
        } else if cfg!(windows) {
            "r.dataset.platform=\"windows\";"
        } else {
            ""
        };
        format!(
            "(()=>{{const set=()=>{{const r=document.documentElement;if(!r)return false;\
             r.dataset.theme=\"{}\";r.dataset.palette=\"{}\";r.dataset.accent=\"{}\";{platform}return true}};\
             if(!set()){{const o=new MutationObserver(()=>{{if(set())o.disconnect()}});\
             o.observe(document,{{childList:true}})}}}})()",
            self.theme.name(),
            self.palette.name(),
            self.accent.name()
        )
    }
}

/// What the settings say of the look besides the theme.
#[derive(Debug, Clone, PartialEq)]
pub struct LookSettings {
    pub dark: DarkPalette,
    pub light: LightPalette,
    pub accent: Accent,
    /// Percent.
    pub zoom: u32,
}

impl LookSettings {
    pub fn of(global: &kodare_core::settings::GlobalSettings) -> Self {
        let a = &global.appearance;
        Self {
            dark: a.dark_palette,
            light: a.light_palette,
            accent: a.accent,
            zoom: a.zoom,
        }
    }
}

impl Default for LookSettings {
    fn default() -> Self {
        Self::of(&kodare_core::settings::GlobalSettings::default())
    }
}

/// From percent, kept within its bounds.
pub fn zoom_factor(percent: u32) -> f64 {
    f64::from(percent.clamp(ZOOM_MIN, ZOOM_MAX)) / 100.0
}

struct State {
    preference: ThemePreference,
    color_scheme: Option<u32>,
    look: LookSettings,
}

impl State {
    fn effective(&self) -> Theme {
        resolve(self.preference, self.color_scheme)
    }

    fn look(&self) -> Look {
        let theme = self.effective();
        Look {
            theme,
            palette: Palette::of(theme, &self.look),
            accent: self.look.accent,
            zoom: self.look.zoom,
        }
    }
}

/// Clones share it: the portal's thread holds one.
#[derive(Clone)]
pub struct Appearance {
    state: Arc<Mutex<State>>,
    listeners: Arc<Listeners<Look>>,
    app: Arc<Mutex<Option<tauri::AppHandle>>>,
    /// Told after every change of the effective theme.
    on_change: Arc<Mutex<Option<ChangeHook>>>,
}

type ChangeHook = Box<dyn Fn(Theme) + Send + Sync>;

impl Appearance {
    /// No portal value yet; the default look.
    pub fn new(preference: ThemePreference) -> Self {
        Self::with_look(preference, LookSettings::default())
    }

    pub fn with_look(preference: ThemePreference, look: LookSettings) -> Self {
        Self {
            state: Arc::new(Mutex::new(State {
                preference,
                color_scheme: None,
                look,
            })),
            listeners: Arc::new(Listeners::default()),
            app: Arc::new(Mutex::new(None)),
            on_change: Arc::new(Mutex::new(None)),
        }
    }

    /// Reads the global settings, follows the portal, and waits up to [`START_WAIT`] for its first
    /// answer when the setting is `system`.
    pub fn start(config_dir: Option<&std::path::Path>) -> Self {
        let (preference, look) = settings_in(config_dir);
        let appearance = Self::with_look(preference, look);
        let answered = follow_portal(appearance.clone());
        if appearance.preference() == ThemePreference::System {
            let _ = answered.recv_timeout(START_WAIT);
        }
        appearance
    }

    pub fn preference(&self) -> ThemePreference {
        self.lock().preference
    }

    pub fn effective(&self) -> Theme {
        self.lock().effective()
    }

    pub fn look(&self) -> Look {
        self.lock().look()
    }

    pub fn zoom_factor(&self) -> f64 {
        zoom_factor(self.lock().look.zoom)
    }

    /// None: the portal is gone or did not answer. The new theme when that changes it.
    pub fn set_color_scheme(&self, color_scheme: Option<u32>) -> Option<Theme> {
        self.update(|s| s.color_scheme = color_scheme)
    }

    /// The global settings file changed: the new theme when that changes it.
    pub fn reload_settings(&self, config_dir: Option<&std::path::Path>) -> Option<Theme> {
        let (preference, look) = settings_in(config_dir);
        self.update(|s| {
            s.preference = preference;
            s.look = look;
        })
    }

    /// Returns the look now; the page applies it at once.
    pub fn listen(&self, label: &str, channel: Channel<Look>) -> Look {
        // Under the state's lock, so a change between the answer and the registration is not lost.
        let state = self.lock();
        self.listeners.listen(label, channel);
        state.look()
    }

    /// The page is reloading: its channel is gone.
    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }

    /// From here on a change also sets the native theme and the web views' zoom; sets both now.
    pub fn attach(&self, app: tauri::AppHandle) {
        app.set_theme(Some(self.effective().native()));
        set_zoom_everywhere(&app, self.zoom_factor());
        *lock(&self.app) = Some(app);
    }

    /// Not called for the theme at start; replaces an earlier hook.
    pub fn on_change(&self, hook: impl Fn(Theme) + Send + Sync + 'static) {
        *lock(&self.on_change) = Some(Box::new(hook));
    }

    /// Pushes the look when it changed; returns the new theme when the theme did.
    fn update(&self, change: impl FnOnce(&mut State)) -> Option<Theme> {
        let mut state = self.lock();
        let before = state.look();
        change(&mut state);
        let look = state.look();
        if look == before {
            return None;
        }
        self.listeners.send(&look);
        drop(state);
        let app = lock(&self.app).clone();
        if look.zoom != before.zoom {
            if let Some(app) = &app {
                set_zoom_everywhere(app, zoom_factor(look.zoom));
            }
        }
        let now = look.theme;
        if now == before.theme {
            return None;
        }
        if let Some(app) = &app {
            app.set_theme(Some(now.native()));
        }
        if let Some(hook) = lock(&self.on_change).as_ref() {
            hook(now);
        }
        Some(now)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        lock(&self.state)
    }
}

fn settings_in(config_dir: Option<&std::path::Path>) -> (ThemePreference, LookSettings) {
    let mut notices = Vec::new();
    config_dir
        .map(|dir| {
            let global = kodare_core::settings::load_global(
                &kodare_core::settings::global_settings_path(dir),
                &mut notices,
            );
            (global.appearance.theme, LookSettings::of(&global))
        })
        .unwrap_or_default()
}

fn set_zoom_everywhere(app: &tauri::AppHandle, factor: f64) {
    for webview in app.webview_windows().values() {
        if let Err(e) = webview.set_zoom(factor) {
            crate::diag_warn!(
                "appearance",
                "kodare: could not zoom {}: {e}",
                webview.label()
            );
        }
    }
}

/// On a thread of its own for the app's life. The receiver hears once the first read is done, and
/// disconnects without a session bus or portal.
pub fn follow_portal(appearance: Appearance) -> mpsc::Receiver<()> {
    let (answered, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("kodare-appearance".into())
        .spawn(move || {
            let follow = |scheme| {
                appearance.set_color_scheme(scheme);
            };
            if let Err(e) = crate::platform::portal::watch_color_scheme(follow, answered) {
                // No portal is normal (minimal desktops, E2E's private bus): dark.
                crate::diag_warn!(
                    "appearance",
                    "kodare: not following the desktop's light/dark preference: {e}"
                );
            }
        });
    if let Err(e) = spawned {
        crate::diag_warn!(
            "appearance",
            "kodare: could not start following the desktop's light/dark preference: {e}"
        );
    }
    rx
}

/// Resolves to the look now.
#[tauri::command]
pub fn appearance_listen(
    webview: tauri::Webview,
    appearance: tauri::State<'_, Appearance>,
    on_change: Channel<Look>,
) -> Look {
    appearance.listen(webview.label(), on_change)
}

/// For a window that is being built.
pub fn current(app: &impl Manager<tauri::Wry>) -> Look {
    app.state::<Appearance>().look()
}
