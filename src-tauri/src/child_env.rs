//! The environment of what Kodare starts when it runs from an AppImage (T-INV-12, PLAT-03): terminals, `proc::run`
//! children, the statusline chain and links or files opened with the desktop's handler.
//!
//! The AppImage's chain (verified in the released v26.4.373 AppImage) is: the runtime sets `APPDIR`, `APPIMAGE`,
//! `ARGV0` and `OWD`; `AppRun` (linuxdeploy) sources `apprun-hooks/linuxdeploy-plugin-gtk.sh`, which sets
//! `GTK_DATA_PREFIX`, `GTK_THEME`, `GSETTINGS_SCHEMA_DIR`, `GI_TYPELIB_PATH`, `GIO_MODULE_DIR`, `GTK_EXE_PREFIX`,
//! `GTK_PATH`, `GTK_IM_MODULE_FILE` and `GDK_PIXBUF_MODULE_FILE` outright and prepends `$APPDIR/usr/share:/usr/share` to
//! `XDG_DATA_DIRS`; then `AppRun.wrapped` (AppImageKit) prepends `$APPDIR` entries to `PATH`, `LD_LIBRARY_PATH`,
//! `PYTHONPATH`, `XDG_DATA_DIRS`, `PERLLIB`, `GSETTINGS_SCHEMA_DIR`, `QT_PLUGIN_PATH`, `GST_PLUGIN_SYSTEM_PATH(_1_0)`
//! and sets `PYTHONHOME=$APPDIR/usr/` and `PYTHONDONTWRITEBYTECODE=1`. Nothing in the chain saves an original value,
//! so the scrub reverses it: `$APPDIR` entries leave the list variables (the user's own entries keep their order and
//! an emptied variable is removed, as it was before the chain), the hook's `/usr/share` after them leaves
//! `XDG_DATA_DIRS`, and what was set outright is removed. Kodare itself keeps its environment (GTK and WebKit need
//! it). Without `$APPDIR` nothing changes.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;

/// Variables whose entries inside `$APPDIR` are removed (`:`-separated; a single path is a list of one).
const APPDIR_LISTS: &[&str] = &[
    // AppRun.wrapped.
    "PATH",
    "LD_LIBRARY_PATH",
    "PYTHONHOME",
    "PYTHONPATH",
    "PERLLIB",
    "XDG_DATA_DIRS",
    "GSETTINGS_SCHEMA_DIR",
    "QT_PLUGIN_PATH",
    "GST_PLUGIN_SYSTEM_PATH",
    "GST_PLUGIN_SYSTEM_PATH_1_0",
    // The GTK hook.
    "GTK_DATA_PREFIX",
    "GI_TYPELIB_PATH",
    "GIO_MODULE_DIR",
    "GTK_EXE_PREFIX",
    "GTK_PATH",
    "GTK_IM_MODULE_FILE",
    "GDK_PIXBUF_MODULE_FILE",
];

/// Variables the chain sets outright, whatever was there: removed. The runtime's own (`APPDIR`, `APPIMAGE`, `ARGV0`,
/// `OWD`) too, so a program started from a Kodare terminal does not take itself for this AppImage (an Electron
/// updater reads `APPIMAGE`).
const SET_BY_CHAIN: &[&str] = &[
    "GTK_THEME",
    "PYTHONDONTWRITEBYTECODE",
    "APPDIR",
    "APPIMAGE",
    "ARGV0",
    "OWD",
];

/// The changes that give a child the environment from before the AppImage's chain, for the environment `vars`:
/// (name, Some(value)) sets, (name, None) removes. Empty when `APPDIR` is not an absolute path below `/`.
pub fn changes(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
) -> Vec<(OsString, Option<OsString>)> {
    let vars: Vec<(OsString, OsString)> = vars.into_iter().collect();
    let Some(appdir) = vars
        .iter()
        .find(|(k, _)| k == "APPDIR")
        .map(|(_, v)| Path::new(v))
        .filter(|d| d.is_absolute() && d.parent().is_some())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (key, value) in &vars {
        if SET_BY_CHAIN.iter().any(|k| key == k) {
            out.push((key.clone(), None));
        } else if APPDIR_LISTS.iter().any(|k| key == k) {
            if let Some(change) = without_appdir(value, appdir, key == "XDG_DATA_DIRS") {
                out.push((key.clone(), change));
            }
        }
    }
    out
}

/// `value` without its entries inside `appdir` (and, for `XDG_DATA_DIRS`, the hook's `/usr/share` right after them):
/// None when nothing changes, Some(None) when nothing is left.
fn without_appdir(value: &OsStr, appdir: &Path, data_dirs: bool) -> Option<Option<OsString>> {
    let mut kept: Vec<&[u8]> = Vec::new();
    let mut after_appdir = false;
    let mut changed = false;
    for entry in value.as_bytes().split(|b| *b == b':') {
        let path = Path::new(OsStr::from_bytes(entry));
        if path.is_absolute() && path.starts_with(appdir) {
            after_appdir = true;
            changed = true;
            continue;
        }
        if data_dirs && after_appdir && path == Path::new("/usr/share") {
            after_appdir = false;
            continue;
        }
        after_appdir = false;
        kept.push(entry);
    }
    if !changed {
        return None;
    }
    // Only empty entries left (the chain's trailing ':' after an unset variable): it was not set.
    if kept.iter().all(|e| e.is_empty()) {
        return Some(None);
    }
    Some(Some(OsString::from_vec(kept.join(&b':'))))
}

/// [`changes`] for this process's environment, and without `WEBKIT_FORCE_SANDBOX` (T-INV-29) or
/// `WEBKIT_DISABLE_DMABUF_RENDERER` (T-INV-72) when Kodare set them for its own web processes: a WebKit app started
/// from a Kodare terminal keeps its own choice.
pub fn current() -> Vec<(OsString, Option<OsString>)> {
    let mut out = changes(std::env::vars_os());
    if crate::platform::web_sandbox::set_by_kodare() {
        out.push((crate::platform::web_sandbox::FORCE.into(), None));
    }
    if crate::platform::rendering::set_by_kodare() {
        out.push((crate::platform::rendering::DMABUF.into(), None));
    }
    out
}

/// The value of `name` a child gets (before its own additions): e.g. the `PATH` to look programs up in.
pub fn var_os(name: &str) -> Option<OsString> {
    match current().into_iter().find(|(k, _)| k == name) {
        Some((_, value)) => value,
        None => std::env::var_os(name),
    }
}

/// Applies [`current`] to a `std::process::Command` (before the caller's own changes).
pub fn apply(command: &mut std::process::Command) {
    for (key, value) in current() {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
}
