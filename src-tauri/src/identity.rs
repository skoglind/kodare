//! Kodare's application identity (TASK-000043, T-PUB-07c; DEC-000016 `app_id`, D-181): `app.kodare.Kodare` for every
//! package, from the release after 26.4.0373 on. It is
//!
//! - the Tauri identifier (`tauri.conf.json`), which names the WebKit data folder (`$XDG_DATA_HOME/<id>`: its caches,
//!   cookies, HSTS list and web storage; Kodare's own config and state stay in `~/.config/kodare` and
//!   `~/.local/state/kodare`);
//! - the window's application id on the desktop ([`crate::platform::app_id`]): the Wayland `app_id` and the X11
//!   `WM_CLASS`, and the name of the desktop entry, `app.kodare.Kodare.desktop`, in the RPM, the .deb (and the AUR
//!   package made from it) and the Flatpak: KWin finds the title bar's icon by that name (TASK-000125;
//!   `build/release.sh` renames the bundler's `Kodare.desktop` with `kodare-repack`). The AppImage keeps the bundler's
//!   `Kodare.desktop` (desktop integration tools name the entry themselves); every entry also has
//!   `StartupWMClass=app.kodare.Kodare`, which docks and taskbars match windows by. One release
//!   went out without it (TASK-000093): an E2E drag test failed beside it, but by a race in the test (rows measured
//!   while the tree still re-listed folders), not by the program name;
//! - the release build's single-instance D-Bus name ([`crate::cli::dbus_id`]), which also keys the instance lock and
//!   the crash marker.
//!
//! Before, all three were [`LEGACY_APP_ID`]. For the move: a release build also hands a second start over to a Kodare
//! of the old identity that still runs, and refuses to start beside one ([`crate::cli::legacy_dbus_id`]); and the
//! first start with the new identity renames the old WebKit data folder to the new name ([`move_web_data`]).

use std::ffi::OsStr;
use std::path::Path;

/// The identity (the Tauri identifier, the window's app id, the release build's D-Bus name).
pub const APP_ID: &str = "app.kodare.Kodare";
/// The identity of Kodare up to 26.4.0373 and its pre-releases (TASK-000043).
pub const LEGACY_APP_ID: &str = "se.kodare.app";
/// The single-instance names a Kodare of the old identity owns: a release build's and a development build's. Both
/// used the WebKit data folder of [`LEGACY_APP_ID`] (the identifier is the same for every build).
pub const LEGACY_DBUS_IDS: [&str; 2] = ["se.kodare.app", "se.kodare.app.dev"];
/// The desktop entry of the RPM, the .deb and the Flatpak (without `.desktop`): the app id (TASK-000125).
pub const PACKAGE_DESKTOP_ENTRY: &str = APP_ID;

/// What the first start with the new identity does with the old WebKit data folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataMove {
    /// No old folder: nothing to move.
    NothingToMove,
    /// The new folder exists already (moved before, or made by a start that could not move): never overwritten.
    NewExists,
    /// A Kodare of the old identity runs and uses the old folder: left alone (WebKit has its databases open).
    OldInUse,
    /// Rename the old folder to the new name.
    Move,
}

/// The decision, from what is on disk and whether an old Kodare runs (`old_in_use` is asked only when it matters).
pub fn plan_data_move(
    old_exists: bool,
    new_exists: bool,
    old_in_use: impl FnOnce() -> bool,
) -> DataMove {
    if !old_exists {
        DataMove::NothingToMove
    } else if new_exists {
        DataMove::NewExists
    } else if old_in_use() {
        DataMove::OldInUse
    } else {
        DataMove::Move
    }
}

/// Moves the old WebKit data folder (`<parent of new_dir>/se.kodare.app`) to `new_dir` (Tauri's app local data folder,
/// `$XDG_DATA_HOME/app.kodare.Kodare`) when [`plan_data_move`] says so. Call before the first web view exists. The line
/// to log, when there is something to say (Err: a warning); None when there is nothing to move or it was moved before.
pub fn move_web_data(
    new_dir: &Path,
    old_in_use: impl FnOnce() -> bool,
) -> Option<Result<String, String>> {
    let old_dir = new_dir.parent()?.join(LEGACY_APP_ID);
    // symlink_metadata: a link or a file in the new folder's place counts as there (never replaced).
    let exists = |p: &Path| p.symlink_metadata().is_ok();
    match plan_data_move(exists(&old_dir), exists(new_dir), old_in_use) {
        DataMove::NothingToMove | DataMove::NewExists => None,
        DataMove::OldInUse => Some(Err(format!(
            "kodare: {} is in use by a running Kodare of the old identity; not moved to {} (the web view starts \
             with new data)",
            old_dir.display(),
            new_dir.display()
        ))),
        DataMove::Move => Some(match std::fs::rename(&old_dir, new_dir) {
            Ok(()) => Ok(format!(
                "kodare: moved the web view's data from {} to {} (the new app id, TASK-000043)",
                old_dir.display(),
                new_dir.display()
            )),
            Err(e) => Err(format!(
                "kodare: could not move the web view's data from {} to {}: {e} (the web view starts with new data)",
                old_dir.display(),
                new_dir.display()
            )),
        }),
    }
}

/// The desktop entry a notification names (its `desktop-entry` hint, the entry's name without `.desktop`): the one
/// Kodare was started from when the launcher says (`GIO_LAUNCHED_DESKTOP_FILE`: GNOME's dash, Files), else the
/// Flatpak's (`FLATPAK_ID`), else the packages' [`PACKAGE_DESKTOP_ENTRY`].
pub fn desktop_entry(gio_launched: Option<&OsStr>, flatpak_id: Option<&str>) -> String {
    let launched = gio_launched
        .map(Path::new)
        .filter(|p| p.extension() == Some(OsStr::new("desktop")))
        .and_then(Path::file_stem)
        .and_then(OsStr::to_str)
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control));
    if let Some(name) = launched {
        return name.to_owned();
    }
    match flatpak_id {
        Some(id) if !id.is_empty() && !id.chars().any(char::is_control) => id.to_owned(),
        _ => PACKAGE_DESKTOP_ENTRY.to_owned(),
    }
}

/// [`desktop_entry`] for this process.
pub fn this_desktop_entry() -> String {
    desktop_entry(
        std::env::var_os("GIO_LAUNCHED_DESKTOP_FILE").as_deref(),
        std::env::var("FLATPAK_ID").ok().as_deref(),
    )
}
