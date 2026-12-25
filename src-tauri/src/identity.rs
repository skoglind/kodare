//! Kodare's application identity: the Tauri identifier, which names the WebKit data folder; the
//! Wayland `app_id` or X11 `WM_CLASS`; the release build's D-Bus name, instance lock and crash
//! marker; and the desktop entry's name in the RPM and .deb, by which KWin finds the title bar's
//! icon. The AppImage keeps the bundler's `Kodare.desktop`; every entry has `StartupWMClass`, by
//! which docks match windows.

use std::ffi::OsStr;
use std::path::Path;

/// Also `identifier` in `tauri.conf.json`.
pub const APP_ID: &str = "app.kodare.Kodare";
/// Of the RPM and the .deb, without `.desktop`.
pub const PACKAGE_DESKTOP_ENTRY: &str = APP_ID;

/// For a notification's `desktop-entry` hint: the entry Kodare was started from when the launcher
/// says so (`GIO_LAUNCHED_DESKTOP_FILE`), else the packages'.
fn desktop_entry(gio_launched: Option<&OsStr>) -> String {
    let launched = gio_launched
        .map(Path::new)
        .filter(|p| p.extension() == Some(OsStr::new("desktop")))
        .and_then(Path::file_stem)
        .and_then(OsStr::to_str)
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control));
    launched.map_or_else(|| PACKAGE_DESKTOP_ENTRY.to_owned(), str::to_owned)
}

/// For this process.
pub fn this_desktop_entry() -> String {
    desktop_entry(std::env::var_os("GIO_LAUNCHED_DESKTOP_FILE").as_deref())
}
