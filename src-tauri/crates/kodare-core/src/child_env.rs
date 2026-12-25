//! The environment of what Kodare starts: its own, without what is Kodare's alone
//! ([`keep_from_children`], the Jira token) and what an AppImage added. The AppImage's scripts save
//! no original value, so [`changes`] reverses them; Kodare itself keeps its environment, which GTK
//! and WebKit need.

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::Mutex;

use crate::platform::os::bytes::{bytes, from_pieces as os_string, piece as os_str};
use crate::sync::lock;

/// Taken out of the environment at the app's start; never given to a program Kodare starts.
pub const JIRA_TOKEN: &str = "KODARE_JIRA_TOKEN";

static OWN: Mutex<Vec<&str>> = Mutex::new(Vec::new());

/// From now on no child inherits `name`, which Kodare set for itself.
pub fn keep_from_children(name: &'static str) {
    lock(&OWN).push(name);
}

/// Lists separated by `:`, which lose their entries inside `$APPDIR`.
const APPDIR_LISTS: &[&str] = &[
    // Set by AppImageKit's `AppRun.wrapped`.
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
    // Set by linuxdeploy's GTK hook.
    "GTK_DATA_PREFIX",
    "GI_TYPELIB_PATH",
    "GIO_MODULE_DIR",
    "GTK_EXE_PREFIX",
    "GTK_PATH",
    "GTK_IM_MODULE_FILE",
    "GDK_PIXBUF_MODULE_FILE",
];

/// Set outright, whatever was there. The runtime's own too: an Electron updater that reads
/// `APPIMAGE` would take itself for this AppImage.
const SET_BY_CHAIN: &[&str] = &[
    "GTK_THEME",
    "PYTHONDONTWRITEBYTECODE",
    "APPDIR",
    "APPIMAGE",
    "ARGV0",
    "OWD",
];

/// (name, Some(value)) sets, (name, None) removes. Empty when `APPDIR` is not an absolute path
/// below `/`.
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

/// For `XDG_DATA_DIRS` also without the hook's `/usr/share` right after them. None: nothing
/// changes; Some(None): nothing is left.
fn without_appdir(value: &OsStr, appdir: &Path, data_dirs: bool) -> Option<Option<OsString>> {
    let mut kept: Vec<&[u8]> = Vec::new();
    let mut after_appdir = false;
    let mut changed = false;
    for entry in bytes(value).split(|b| *b == b':') {
        let path = Path::new(os_str(entry));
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
    // Only the chain's trailing `:` after an unset variable: it was not set.
    if kept.iter().all(|e| e.is_empty()) {
        return Some(None);
    }
    Some(Some(os_string(kept.join(&b':'))))
}

/// [`changes`] for this process, and without the Jira token and what Kodare set for its own web
/// processes: a WebKit app started from a Kodare terminal keeps its own choice.
pub fn current() -> Vec<(OsString, Option<OsString>)> {
    let mut out = changes(std::env::vars_os());
    let own = lock(&OWN);
    out.extend(own.iter().chain(&[JIRA_TOKEN]).map(|k| (k.into(), None)));
    out
}

/// The value of `name` a child gets, before its own additions.
pub fn var_os(name: &str) -> Option<OsString> {
    match current().into_iter().find(|(k, _)| k == name) {
        Some((_, value)) => value,
        None => std::env::var_os(name),
    }
}
