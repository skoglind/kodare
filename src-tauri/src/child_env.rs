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
//!
//! The classic snap (T-PUB-08c, [`snap_changes`]): `snap run` adds `SNAP` and `SNAP_*` (snapd's `snap/snapenv`; a
//! classic app keeps `HOME` and `XDG_RUNTIME_DIR`), `snap-exec` adds the app's `environment:` from `meta/snap.yaml`
//! (GTK's, Mesa's and GStreamer's paths inside `$SNAP`), and an older snapd's menu entry runs it through
//! `env BAMF_DESKTOP_FILE_HINT=/var/lib/snapd/desktop/applications/<snap>_<app>.desktop`. The scrub removes `SNAP`
//! and `SNAP_*` (as VS Code's terminals do), every entry inside `$SNAP` from any variable (a variable left empty is
//! removed, as is one left at the program's default, `SNAP_DEFAULTS`), snapd's `SNAP_LIBRARY_PATH` entries from
//! `LD_LIBRARY_PATH` and that menu hint. Without `$SNAP` nothing changes.
//!
//! Windows (TASK-000132): neither `APPDIR` nor `SNAP` is set there, so nothing changes; the code is the same (the
//! values' bytes are their WTF-8 form, [`bytes`]).

use std::ffi::{OsStr, OsString};
#[cfg(unix)]
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;

/// The bytes of `s`: Unix's own; on Windows its WTF-8 form (UTF-8 for any valid Unicode).
fn bytes(s: &OsStr) -> &[u8] {
    #[cfg(unix)]
    let b = s.as_bytes();
    #[cfg(windows)]
    let b = s.as_encoded_bytes();
    b
}

/// [`bytes`] back: `b` is a piece of a value's bytes split at `:` (or such pieces joined with `:`).
fn os_str(b: &[u8]) -> &OsStr {
    #[cfg(unix)]
    let s = OsStr::from_bytes(b);
    // SAFETY: `b` is a piece of `as_encoded_bytes` split before or after an ASCII `:`, which the encoding allows.
    #[cfg(windows)]
    let s = unsafe { OsStr::from_encoded_bytes_unchecked(b) };
    s
}

/// [`os_str`], owned.
fn os_string(b: Vec<u8>) -> OsString {
    #[cfg(unix)]
    let s = OsString::from_vec(b);
    // SAFETY: as in os_str; pieces joined with an ASCII `:` between them stay well-formed (no surrogates meet).
    #[cfg(windows)]
    let s = unsafe { OsString::from_encoded_bytes_unchecked(b) };
    s
}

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

/// Lists snap/snapcraft.yaml sets to the program's own default plus a `$SNAP` entry: once the `$SNAP` entry is gone,
/// what is left is that default, so the variable is removed as it was before `snap run`.
const SNAP_DEFAULTS: &[(&str, &str)] = &[
    // glvnd's compiled-in EGL vendor folders (the snap appends its own Mesa entry).
    (
        "__EGL_VENDOR_LIBRARY_DIRS",
        "/etc/glvnd/egl_vendor.d:/usr/share/glvnd/egl_vendor.d",
    ),
];

/// The changes that give a child the environment from before `snap run` (T-PUB-08c), for the environment `vars`:
/// (name, Some(value)) sets, (name, None) removes. Empty when `SNAP` is not an absolute path below a folder (snapd
/// sets `/snap/<snap>/<revision>`, `/var/lib/snapd/snap/…` on Fedora).
pub fn snap_changes(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
) -> Vec<(OsString, Option<OsString>)> {
    let vars: Vec<(OsString, OsString)> = vars.into_iter().collect();
    let get = |name: &str| vars.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    let Some(snap) = get("SNAP")
        .map(Path::new)
        .filter(|d| d.is_absolute() && d.parent().is_some_and(|p| p.parent().is_some()))
    else {
        return Vec::new();
    };
    let instance = get("SNAP_INSTANCE_NAME")
        .or_else(|| get("SNAP_NAME"))
        .map(|n| bytes(n).to_vec());
    let library_path: Vec<&[u8]> = get("SNAP_LIBRARY_PATH")
        .map(|v| {
            bytes(v)
                .split(|b| *b == b':')
                .filter(|e| !e.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let mut out = Vec::new();
    for (key, value) in &vars {
        let name = bytes(key);
        if name == b"SNAP" || name.starts_with(b"SNAP_") {
            out.push((key.clone(), None));
        } else if name == b"BAMF_DESKTOP_FILE_HINT" {
            let hint = instance
                .as_ref()
                .map(|i| [b"/var/lib/snapd/desktop/applications/".as_slice(), i, b"_"].concat());
            if hint.is_some_and(|h| bytes(value).starts_with(&h)) {
                out.push((key.clone(), None));
            }
        } else {
            let ld = name == b"LD_LIBRARY_PATH";
            let inside = |e: &[u8]| {
                let path = Path::new(os_str(e));
                (path.is_absolute() && path.starts_with(snap)) || (ld && library_path.contains(&e))
            };
            if let Some(change) = without_entries(value, inside) {
                let default = SNAP_DEFAULTS
                    .iter()
                    .any(|(k, d)| key == k && change.as_deref() == Some(OsStr::new(d)));
                out.push((key.clone(), if default { None } else { change }));
            }
        }
    }
    out
}

/// `value` without the entries `drop` picks: None when nothing changes, Some(None) when nothing is left.
fn without_entries(value: &OsStr, drop: impl Fn(&[u8]) -> bool) -> Option<Option<OsString>> {
    let entries: Vec<&[u8]> = bytes(value).split(|b| *b == b':').collect();
    let kept: Vec<&[u8]> = entries.iter().copied().filter(|e| !drop(e)).collect();
    if kept.len() == entries.len() {
        return None;
    }
    if kept.iter().all(|e| e.is_empty()) {
        return Some(None);
    }
    Some(Some(os_string(kept.join(&b':'))))
}

/// `value` without its entries inside `appdir` (and, for `XDG_DATA_DIRS`, the hook's `/usr/share` right after them):
/// None when nothing changes, Some(None) when nothing is left.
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
    // Only empty entries left (the chain's trailing ':' after an unset variable): it was not set.
    if kept.iter().all(|e| e.is_empty()) {
        return Some(None);
    }
    Some(Some(os_string(kept.join(&b':'))))
}

/// [`changes`] and [`snap_changes`] for this process's environment, and without `WEBKIT_FORCE_SANDBOX` (T-INV-29) or
/// `WEBKIT_DISABLE_DMABUF_RENDERER` (T-INV-72) when Kodare set them for its own web processes: a WebKit app started
/// from a Kodare terminal keeps its own choice. None from a Flatpak sandbox: the user's programs run on the host and
/// start from the host's environment, which has none of this (`platform::host`, T-PUB-07a).
pub fn current() -> Vec<(OsString, Option<OsString>)> {
    if crate::platform::host::sandboxed() {
        return Vec::new();
    }
    let mut out = changes(std::env::vars_os());
    out.extend(snap_changes(std::env::vars_os()));
    if crate::platform::web_sandbox::set_by_kodare() {
        out.push((crate::platform::web_sandbox::FORCE.into(), None));
    }
    if crate::platform::rendering::set_by_kodare() {
        out.push((crate::platform::rendering::DMABUF.into(), None));
    }
    out
}

/// The value of `name` a child gets (before its own additions): e.g. the `PATH` to look programs up in. From a Flatpak
/// sandbox, the host's (T-PUB-07a).
pub fn var_os(name: &str) -> Option<OsString> {
    if crate::platform::host::sandboxed() {
        return crate::platform::host::env_var(name);
    }
    match current().into_iter().find(|(k, _)| k == name) {
        Some((_, value)) => value,
        None => std::env::var_os(name),
    }
}
