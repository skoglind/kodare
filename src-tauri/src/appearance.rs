//! The light or dark theme of every window (T-THEME-c, TH-02, D-198, DEC-000017).
//!
//! The backend owns the effective theme. It resolves `appearance.theme` (`dark` | `light` | `system`, default
//! `system`): for `system` it follows the desktop's preference, read from the XDG desktop portal
//! ([`crate::platform::portal`]: `org.freedesktop.portal.Settings`, namespace `org.freedesktop.appearance`, key
//! `color-scheme`: 0 no preference, 1 prefer dark, 2 prefer light) and kept current through its `SettingChanged` signal; light for no preference
//! (GNOME's Default style, DEC-000020), dark when there is no portal (no session bus, E2E's private bus). On any change — the setting (the global
//! settings file's watch, or a write from Settings) or the portal — every listening page gets the theme over its
//! channel (`appearance_listen`, both windows), and the GTK theme preference follows (`AppHandle::set_theme`), which
//! also flips WebKitGTK's `prefers-color-scheme` and the native dialogs.
//!
//! No flash at start: each window is built with the theme of the moment as an initialization script that sets
//! `<html data-theme>` before the page parses, and with that palette's `--bg` as its loading canvas
//! ([`Theme::canvas`]); the page then asks `appearance_listen` for the current theme (a reload after a later switch
//! still starts from the theme the window was built with, and corrects itself on that answer).
//!
//! The rest of the look follows the same way (T-INV-73, SET-08, DOC-06, UX-15, D-197, D-198): the channel carries a
//! [`Look`] — the theme, `appearance.zoom`, the terminal's font and cursor, the editor's font and size — and every
//! change of any of them reaches every listening page. The zoom is the webview's own (`Webview::set_zoom`, WebKitGTK's
//! zoom level, so pointer positions in xterm and CodeMirror stay right): set on every webview when it changes and on
//! each page load, so any Kodare window has it without code of its own.

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Manager;

pub use kodare_core::settings::{CursorStyle, ThemePreference, ZOOM_DEFAULT, ZOOM_MAX, ZOOM_MIN};

use crate::decisions::Listeners;

/// How long the start waits for the portal's answer before the first window is built (dark meanwhile; a later answer
/// still switches it).
pub const START_WAIT: Duration = Duration::from_millis(400);

/// The theme the windows show.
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

    /// The palette's `--bg` (src/styles/theme.css): the window's canvas before any CSS exists. Dark equals
    /// `backgroundColor` in tauri.conf.json (page.rs and tests/theme-literals.test.ts check both).
    pub fn canvas(self) -> tauri::window::Color {
        match self {
            Theme::Dark => tauri::window::Color(0x0b, 0x10, 0x17, 0xff),
            Theme::Light => tauri::window::Color(0xf3, 0xf5, 0xf8, 0xff),
        }
    }

    /// The GTK theme preference of the windows (`set_theme`).
    pub fn native(self) -> tauri::Theme {
        match self {
            Theme::Dark => tauri::Theme::Dark,
            Theme::Light => tauri::Theme::Light,
        }
    }

    /// A window's initialization script: `data-theme` on `<html>` before the page's own scripts and styles. At
    /// document start `<html>` may not exist yet; it is then set as soon as the parser adds it.
    pub fn init_script(self) -> String {
        // macOS (TASK-000122): `<html data-platform="mac">` too, before the first paint — the stylesheet's macOS
        // fonts (`ui-monospace, Menlo`, the system UI font) key on it; Windows (TASK-000132) `data-platform="windows"`
        // (its fonts, the page protocol's address). Linux's script is unchanged.
        let platform = if cfg!(target_os = "macos") {
            "r.dataset.platform=\"mac\";"
        } else if cfg!(windows) {
            "r.dataset.platform=\"windows\";"
        } else {
            ""
        };
        format!(
            "(()=>{{const t=\"{}\";const set=()=>{{const r=document.documentElement;if(!r)return false;\
             r.dataset.theme=t;{platform}return true}};if(!set()){{const o=new MutationObserver(()=>{{if(set())o.disconnect()}});\
             o.observe(document,{{childList:true}})}}}})()",
            self.name()
        )
    }
}

/// The effective theme of `preference` with the portal's `color-scheme` (None: no portal, or it did not answer).
pub fn resolve(preference: ThemePreference, color_scheme: Option<u32>) -> Theme {
    match preference {
        ThemePreference::Dark => Theme::Dark,
        ThemePreference::Light => Theme::Light,
        // 0 (no preference: GNOME's Default style) and 2 (prefer light): light (DEC-000020, as libadwaita apps do);
        // 1 (prefer dark), an unknown value and no portal: dark (DEC-000017).
        ThemePreference::System => match color_scheme {
            Some(0) | Some(2) => Theme::Light,
            _ => Theme::Dark,
        },
    }
}

/// What every window shows (T-INV-73): the effective theme and the look settings. Pushed over `appearance_listen`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub theme: Theme,
    #[serde(flatten)]
    pub settings: LookSettings,
}

/// The look settings of the global file besides the theme (T-INV-73).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookSettings {
    /// `appearance.zoom`: every window's zoom, percent.
    pub zoom: u32,
    pub terminal: TerminalLook,
    pub editor: EditorLook,
}

/// The terminals' font and cursor (`terminal.fontFamily`, `.cursorStyle`, `.cursorBlink`); the size stays
/// `terminal.fontSize` (its keys and its own save, REQ-TERM-14).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLook {
    /// Empty: Kodare's monospace font.
    pub font_family: String,
    pub cursor_style: CursorStyle,
    pub cursor_blink: bool,
}

/// The editor's font (`documents.fontFamily`, `documents.fontSize`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorLook {
    /// Empty: Kodare's monospace font.
    pub font_family: String,
    pub font_size: f64,
}

impl LookSettings {
    /// The look keys of `global`.
    pub fn of(global: &kodare_core::settings::GlobalSettings) -> Self {
        Self {
            zoom: global.appearance.zoom,
            terminal: TerminalLook {
                font_family: global.terminal.font_family.clone(),
                cursor_style: global.terminal.cursor_style,
                cursor_blink: global.terminal.cursor_blink,
            },
            editor: EditorLook {
                font_family: global.documents.font_family.clone(),
                font_size: global.documents.font_size,
            },
        }
    }
}

impl Default for LookSettings {
    fn default() -> Self {
        Self::of(&kodare_core::settings::GlobalSettings::default())
    }
}

/// The webview zoom factor of `appearance.zoom` (percent), kept within its bounds.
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
        Look {
            theme: self.effective(),
            settings: self.look.clone(),
        }
    }
}

/// The managed appearance state: the setting, the portal's value, the listening pages and (once the app runs) its
/// handle for `set_theme`. Cloning shares it (the portal thread holds one).
#[derive(Clone)]
pub struct Appearance {
    state: Arc<Mutex<State>>,
    listeners: Arc<Listeners<Look>>,
    app: Arc<Mutex<Option<tauri::AppHandle>>>,
    /// Told after every change of the effective theme (T-THEME-d: Claude Code's theme follows).
    on_change: Arc<Mutex<Option<ChangeHook>>>,
}

type ChangeHook = Box<dyn Fn(Theme) + Send + Sync>;

impl Appearance {
    /// With the setting's value and the default look; no portal value yet.
    pub fn new(preference: ThemePreference) -> Self {
        Self::with_look(preference, LookSettings::default())
    }

    /// With the settings' values; no portal value yet.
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

    /// Reads `appearance.theme` from the global settings, starts following the portal, and waits up to
    /// [`START_WAIT`] for its first answer when the setting follows the system.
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

    /// The theme the windows show now.
    pub fn effective(&self) -> Theme {
        self.lock().effective()
    }

    /// Everything the windows show now (T-INV-73).
    pub fn look(&self) -> Look {
        self.lock().look()
    }

    /// The webview zoom factor of `appearance.zoom` now.
    pub fn zoom_factor(&self) -> f64 {
        zoom_factor(self.lock().look.zoom)
    }

    /// The look settings changed (T-INV-73); whether that changes what the windows show (pushed to every window, the
    /// zoom set on every webview).
    pub fn set_look(&self, look: LookSettings) -> bool {
        let before = self.look();
        self.update(|s| s.look = look);
        self.look() != before
    }

    /// The setting changed; the new theme when that changes it (pushed to every window).
    pub fn set_preference(&self, preference: ThemePreference) -> Option<Theme> {
        self.update(|s| s.preference = preference)
    }

    /// The portal's `color-scheme` changed (None: the portal is gone or did not answer); the new theme when that
    /// changes it (pushed to every window).
    pub fn set_color_scheme(&self, color_scheme: Option<u32>) -> Option<Theme> {
        self.update(|s| s.color_scheme = color_scheme)
    }

    /// Reads `appearance.theme` and the look settings again (the global settings file changed or was written); the
    /// new theme when that changes it.
    pub fn reload_settings(&self, config_dir: Option<&std::path::Path>) -> Option<Theme> {
        let (preference, look) = settings_in(config_dir);
        self.update(|s| {
            s.preference = preference;
            s.look = look;
        })
    }

    /// Webview `label`'s page listens; returns the look now (the page applies it at once).
    pub fn listen(&self, label: &str, channel: Channel<Look>) -> Look {
        // Under the state's lock, so a change between the answer and the registration is not lost.
        let state = self.lock();
        self.listeners.listen(label, channel);
        state.look()
    }

    /// Webview `label`'s page is (re)loading: its channel is gone.
    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }

    /// The running app: from here on a change also sets the GTK theme preference and the webviews' zoom; sets both
    /// now.
    pub fn attach(&self, app: tauri::AppHandle) {
        app.set_theme(Some(self.effective().native()));
        set_zoom_everywhere(&app, self.zoom_factor());
        *self.app.lock().unwrap_or_else(|e| e.into_inner()) = Some(app);
    }

    /// Calls `hook` with the new theme after every change of the effective theme (not for the theme at start);
    /// replaces an earlier one.
    pub fn on_change(&self, hook: impl Fn(Theme) + Send + Sync + 'static) {
        *self.on_change.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(hook));
    }

    /// Applies `change`; pushes the look when it changed; returns the new theme when the theme changed (the GTK
    /// theme and the change hook follow only then).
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
        let app = self.app.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if look.settings.zoom != before.settings.zoom {
            if let Some(app) = &app {
                set_zoom_everywhere(app, zoom_factor(look.settings.zoom));
            }
        }
        let now = look.theme;
        if now == before.theme {
            return None;
        }
        if let Some(app) = &app {
            app.set_theme(Some(now.native()));
        }
        if let Some(hook) = self
            .on_change
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            hook(now);
        }
        Some(now)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// `appearance.theme` and the look settings in the global settings (the defaults when there is no config directory).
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

/// Sets every webview's zoom (T-INV-73): the main window, the Inbox, and any later window.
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

/// Follows the portal's `color-scheme` on a thread of its own for the app's life: subscribes to `SettingChanged`
/// first, then reads the value once (so no change is missed). The returned receiver hears once the first read is done
/// or failed (it disconnects when there is no session bus or portal).
pub fn follow_portal(appearance: Appearance) -> mpsc::Receiver<()> {
    let (answered, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("kodare-appearance".into())
        .spawn(move || {
            let follow = |scheme| {
                appearance.set_color_scheme(scheme);
            };
            if let Err(e) = crate::platform::portal::watch_color_scheme(follow, answered) {
                // No portal is normal (E2E's private bus, minimal desktops): dark, as decided.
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

/// The calling page listens for changes of the look (the theme, T-THEME-c; the zoom and the fonts, T-INV-73); resolves
/// to the look now. Every window.
#[tauri::command]
pub fn appearance_listen(
    webview: tauri::Webview,
    appearance: tauri::State<'_, Appearance>,
    on_change: Channel<Look>,
) -> Look {
    appearance.listen(webview.label(), on_change)
}

/// The theme a window is built with now (its canvas, GTK theme and initialization script).
pub fn current<R: tauri::Runtime>(app: &impl Manager<R>) -> Theme {
    app.state::<Appearance>().effective()
}
