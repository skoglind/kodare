//! `kodare [dir]`, `kodare --decisions [dir]` (the Decision Inbox window, T-M7-06) and the single-instance hand-over
//! (REQ-PRJ-09, AC-M1-21, AC-M1-22).
//!
//! The first instance opens the directories named on its own command line. A second instance started while Kodare
//! runs never reaches the UI: `tauri-plugin-single-instance` hands its arguments and working directory over D-Bus to
//! the first instance and exits. Both paths end in [`OpenRequests::push`], which delivers each directory to the
//! frontend over a [`Channel`] registered with `cli_listen`; directories arriving before the frontend listens are
//! queued. The frontend opens them like a directory chosen with `+` (an invalid path becomes the usual "Could not
//! open …" notice), so no path is trusted here — it is only made absolute.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};

use crate::window::MAIN_WINDOW;

/// D-Bus name used for the single-instance lock. Debug builds (`tauri dev`, E2E) use their own name, so a
/// development build never hands its arguments to an installed Kodare (or the other way round). Debug builds also
/// accept `KODARE_DBUS_ID` (letters, digits, `_` and `.` only), so an E2E run never hands over to an open
/// `tauri dev` (F-T-M1-08-05).
pub fn dbus_id() -> String {
    if !cfg!(debug_assertions) {
        return "se.kodare.app".into();
    }
    debug_dbus_id(std::env::var("KODARE_DBUS_ID").ok().as_deref())
}

/// The debug-build name for a `KODARE_DBUS_ID` value; invalid values fall back to the default.
pub fn debug_dbus_id(requested: Option<&str>) -> String {
    match requested {
        Some(id)
            if !id.is_empty()
                && id.len() <= 200
                && id.split('.').count() >= 2
                && id.split('.').all(|part| {
                    !part.is_empty()
                        && !part.starts_with(|c: char| c.is_ascii_digit())
                        && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                }) =>
        {
            id.into()
        }
        _ => "se.kodare.app.dev".into(),
    }
}

/// The directories to open from a command line (`args[0]` is the program). Relative paths are resolved against
/// `cwd`, the working directory of the invoking process. Options (arguments starting with `-`) are ignored; `--`
/// ends option parsing, so `kodare -- -dir` opens `-dir`. Empty arguments are ignored.
pub fn dirs_to_open<S: Into<OsString>>(
    args: impl IntoIterator<Item = S>,
    cwd: &Path,
) -> Vec<PathBuf> {
    let mut options_done = false;
    let mut dirs = Vec::new();
    for arg in args.into_iter().skip(1).map(Into::into) {
        if arg.is_empty() {
            continue;
        }
        if !options_done && arg == "--" {
            options_done = true;
            continue;
        }
        if !options_done && arg.as_encoded_bytes().starts_with(b"-") {
            continue;
        }
        // Folder names travel to the frontend as text; one that is not valid UTF-8 would arrive mangled and fail with
        // a confusing "not found" (F-M2-Q-11).
        if arg.to_str().is_none() {
            eprintln!(
                "kodare: {} is not a valid UTF-8 path; Kodare cannot open it",
                arg.to_string_lossy()
            );
            continue;
        }
        dirs.push(cwd.join(arg));
    }
    dirs
}

/// Directories waiting for the frontend, and the frontend's channel once it listens.
///
/// Order: the first start's own folders come first, then folders handed over by later invocations. A hand-over can
/// arrive before `setup` has recorded the first start's folders (the plugin's D-Bus server starts earlier), so such
/// early hand-overs wait in `early` until [`OpenRequests::start`] (F-T-M1-08-02).
#[derive(Default)]
pub struct OpenRequests {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    listener: Option<Channel<String>>,
    pending: Vec<String>,
    early: Vec<String>,
    started: bool,
}

impl Inner {
    fn deliver(&mut self, dir: String) {
        let sent = self
            .listener
            .as_ref()
            .is_some_and(|channel| channel.send(dir.clone()).is_ok());
        if !sent {
            self.listener = None;
            self.pending.push(dir);
        }
    }
}

impl OpenRequests {
    /// Records the first start's folders (called once from `setup`), followed by any hand-overs that arrived
    /// earlier. From now on hand-overs are delivered directly.
    pub fn start(&self, first: &[PathBuf]) {
        let mut inner = self.inner.lock().expect("open requests poisoned");
        let early = std::mem::take(&mut inner.early);
        for dir in first
            .iter()
            .map(|d| d.to_string_lossy().into_owned())
            .chain(early)
        {
            inner.deliver(dir);
        }
        inner.started = true;
    }

    /// Whether `setup` has run (the window has its saved geometry and may be shown).
    pub fn started(&self) -> bool {
        self.inner.lock().expect("open requests poisoned").started
    }

    /// A folder from a later `kodare` invocation: delivered to the frontend, or queued until it listens.
    pub fn push(&self, dir: &Path) {
        let dir = dir.to_string_lossy().into_owned();
        let mut inner = self.inner.lock().expect("open requests poisoned");
        if inner.started {
            inner.deliver(dir);
        } else {
            inner.early.push(dir);
        }
    }

    /// Registers the frontend's channel (replacing an earlier one) and delivers the queued directories in order.
    pub fn listen(&self, channel: Channel<String>) {
        let mut inner = self.inner.lock().expect("open requests poisoned");
        let pending = std::mem::take(&mut inner.pending);
        let mut queued = pending.into_iter();
        for dir in queued.by_ref() {
            if channel.send(dir.clone()).is_err() {
                // Keep this one and the rest for the next listener.
                inner.pending.push(dir);
                inner.pending.extend(queued);
                return;
            }
        }
        inner.listener = Some(channel);
    }

    /// The page is (re)loading: its channel is gone. A send to it would still report success (it is a script
    /// evaluated in the new page), so folders arriving now are queued until the new page listens (F-T-M1-08-01).
    pub fn page_loading(&self) {
        self.inner.lock().expect("open requests poisoned").listener = None;
    }
}

/// What `kodare --decisions [<project path>]` asks for (T-M7-06): None without `--decisions`; else the project folder
/// to show (the first folder named, made absolute against `cwd`), or None inside for the active project.
pub fn inbox_request(args: &[String], cwd: &Path) -> Option<Option<PathBuf>> {
    if !crate::inbox::wants_inbox(args) {
        return None;
    }
    Some(dirs_to_open(args.iter().cloned(), cwd).into_iter().next())
}

/// Hands a `--decisions` command line to the Inbox window: the request (with the folder's canonical root, so it
/// matches the project's), then the window — opened now, or by `setup` while Kodare is still starting. False when the
/// command line does not ask for it.
pub fn forward_inbox<R: Runtime>(app: &AppHandle<R>, argv: &[String], cwd: &Path) -> bool {
    let Some(dir) = inbox_request(argv, cwd) else {
        return false;
    };
    let root = dir.map(|d| {
        std::fs::canonicalize(&d)
            .unwrap_or(d)
            .to_string_lossy()
            .into_owned()
    });
    let hub = app.state::<crate::inbox::InboxHub>();
    if hub.request_open(None, root) == crate::inbox::OpenNow::Now {
        if let Err(e) = crate::inbox::open(app) {
            eprintln!("kodare: {e}");
        }
    }
    true
}

/// Single-instance callback: a second `kodare [dir]` was started. Opens its directories here and brings the window
/// to the front (also when no directory was given). `kodare --decisions [dir]` opens (or focuses) the Decision Inbox
/// window instead of raising the main window (T-M7-06); its folder still opens as a project.
pub fn on_second_instance<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    let requests = app.state::<OpenRequests>();
    for dir in dirs_to_open(argv.iter().cloned(), Path::new(&cwd)) {
        requests.push(&dir);
    }
    if forward_inbox(app, &argv, Path::new(&cwd)) {
        return;
    }
    if !requests.started() {
        // `setup` will show the window once its saved geometry is applied (F-M0-18, F-T-M1-08-02).
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let report = |what: &str, r: tauri::Result<()>| {
            if let Err(e) = r {
                eprintln!("kodare: could not {what} the window for a second instance: {e}");
            }
        };
        report("unminimize", window.unminimize());
        report("show", window.show());
        report("focus", window.set_focus());
    }
}

/// Registers the frontend's handler for directories to open; queued ones are delivered at once.
#[tauri::command]
pub fn cli_listen(requests: tauri::State<'_, OpenRequests>, on_open: Channel<String>) {
    requests.listen(on_open);
}
