//! `kodare [dir]`, `kodare --decisions [dir]` (the Decision Inbox window, T-M7-06), `kodare --tasks [dir]` (the Tasks
//! window, T-TASK-e), `kodare --documents [dir]` (the Documents window, TASK-000090) and the single-instance hand-over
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

/// D-Bus name used for the single-instance lock: the app id ([`crate::identity::APP_ID`]) in a release build. Debug
/// builds (`tauri dev`, E2E) use their own name, so a development build never hands its arguments to an installed
/// Kodare (or the other way round). Debug builds also accept `KODARE_DBUS_ID` (letters, digits, `_` and `.` only), so
/// an E2E run never hands over to an open `tauri dev` (F-T-M1-08-05).
pub fn dbus_id() -> String {
    if !cfg!(debug_assertions) {
        return crate::identity::APP_ID.into();
    }
    debug_dbus_id(std::env::var("KODARE_DBUS_ID").ok().as_deref())
}

/// The name a release Kodare of the old identity owns (TASK-000043): a release build hands a second start over to
/// it as well, and does not start beside it, so an upgrade installed while the old Kodare runs never runs two Kodare
/// processes on the same state files. None in a debug build (it never handed over to an installed Kodare).
pub fn legacy_dbus_id() -> Option<&'static str> {
    (!cfg!(debug_assertions)).then_some(crate::identity::LEGACY_APP_ID)
}

/// A debug build's single-instance name without `KODARE_DBUS_ID`.
pub const DEBUG_DBUS_ID: &str = "app.kodare.Kodare.dev";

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
        _ => DEBUG_DBUS_ID.into(),
    }
}

/// `kodare --help`: what the command line takes (STAB-09).
pub const HELP: &str = "\
usage: kodare [--decisions | --tasks | --documents] [--safe-rendering] [--] [<folder>...]

Opens each folder as a project in Kodare (a running Kodare takes them over and comes to the front).

options:
  --decisions       open (or focus) the Decision Inbox window, on the first folder's project
  --tasks           open (or focus) the Tasks window, on the first folder's project
  --documents       open (or focus) the Documents window; it shows the active project's documents
  --safe-rendering  start without WebKit's GPU buffer sharing, for a blank or garbled window on some
                    graphics drivers (WEBKIT_DISABLE_DMABUF_RENDERER=1; only when Kodare is not running).
                    Settings > General > System keeps it on for every start
  --                the arguments after it are folders, even when they start with -
  -V, --version     print Kodare's version and exit
  -h, --help        this text

The decision and task command-line tools are kodare-decision and kodare-task (each has --help).
";

/// What a command line asks before any window (STAB-09): `--version` / `-V` and `--help` / `-h` are answered and the
/// process ends; an option Kodare does not know is refused with the help (exit 2) instead of being ignored. None: go
/// on and start. Only arguments before `--` count; the first answer-or-refusal wins.
pub fn early_answer<S: AsRef<str>>(args: &[S], version: &str) -> Option<(String, i32)> {
    for arg in args.iter().skip(1).map(AsRef::as_ref) {
        match arg {
            "--" => return None,
            "-V" | "--version" => return Some((format!("kodare {version}\n"), 0)),
            "-h" | "--help" => return Some((HELP.to_owned(), 0)),
            "--decisions" | "--tasks" | "--documents" | crate::platform::rendering::SWITCH => {}
            a if a.starts_with('-') && a.len() > 1 => {
                return Some((format!("kodare: unknown option '{a}'\n\n{HELP}"), 2));
            }
            _ => {}
        }
    }
    None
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
            crate::diag_warn!(
                "cli",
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
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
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
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .started
    }

    /// A folder from a later `kodare` invocation: delivered to the frontend, or queued until it listens.
    pub fn push(&self, dir: &Path) {
        let dir = dir.to_string_lossy().into_owned();
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if inner.started {
            inner.deliver(dir);
        } else {
            inner.early.push(dir);
        }
    }

    /// Registers the frontend's channel (replacing an earlier one) and delivers the queued directories in order.
    pub fn listen(&self, channel: Channel<String>) {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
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
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .listener = None;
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
        kodare_core::platform::os::canonicalize(&d)
            .unwrap_or(d)
            .to_string_lossy()
            .into_owned()
    });
    let hub = app.state::<crate::inbox::InboxHub>();
    if hub.request_open(None, root) == crate::inbox::OpenNow::Now {
        if let Err(e) = crate::inbox::open(app) {
            crate::diag_warn!("cli", "kodare: {e}");
        }
    }
    true
}

/// What `kodare --tasks [<project path>]` asks for (T-TASK-e): None without `--tasks`; else the project folder to show
/// (the first folder named, made absolute against `cwd`), or None inside for the active project.
pub fn tasks_window_request(args: &[String], cwd: &Path) -> Option<Option<PathBuf>> {
    if !crate::tasks_window::wants_tasks_window(args) {
        return None;
    }
    Some(dirs_to_open(args.iter().cloned(), cwd).into_iter().next())
}

/// Hands a `--tasks` command line to the Tasks window, as [`forward_inbox`] does for `--decisions`. False when the
/// command line does not ask for it.
pub fn forward_tasks_window<R: Runtime>(app: &AppHandle<R>, argv: &[String], cwd: &Path) -> bool {
    let Some(dir) = tasks_window_request(argv, cwd) else {
        return false;
    };
    let root = dir.map(|d| {
        kodare_core::platform::os::canonicalize(&d)
            .unwrap_or(d)
            .to_string_lossy()
            .into_owned()
    });
    let hub = app.state::<crate::tasks_window::TasksWindowHub>();
    if hub.request_open(None, root) == crate::inbox::OpenNow::Now {
        if let Err(e) = crate::tasks_window::open(app) {
            crate::diag_warn!("cli", "kodare: {e}");
        }
    }
    true
}

/// Hands a `--documents` command line to the Documents window (TASK-000090): opened now, or by `setup` while Kodare is
/// still starting; a folder named opens as a project (the window follows the active one). False when the command line
/// does not ask for it.
pub fn forward_documents_window<R: Runtime>(app: &AppHandle<R>, argv: &[String]) -> bool {
    if !crate::documents_window::wants_documents_window(argv) {
        return false;
    }
    let hub = app.state::<crate::documents_window::DocumentsWindowHub>();
    if hub.request_open() == crate::inbox::OpenNow::Now {
        if let Err(e) = crate::documents_window::open(app, true) {
            crate::diag_warn!("cli", "kodare: {e}");
        }
    }
    true
}

/// Single-instance callback: a second `kodare [dir]` was started. Opens its directories here and brings the window
/// to the front (also when no directory was given). `kodare --decisions [dir]` opens (or focuses) the Decision Inbox
/// window instead of raising the main window (T-M7-06), `kodare --tasks [dir]` the Tasks window (T-TASK-e); its folder
/// still opens as a project.
pub fn on_second_instance<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    // Answered (the D-Bus reply sent) only once the main thread has run it (STAB-22): a hung main thread leaves the
    // second start waiting, which then asks the user (`handover`) instead of exiting with nothing shown. This runs on
    // the plugin's D-Bus thread, never on the main thread, so waiting here cannot deadlock it.
    let (done, wait) = std::sync::mpsc::channel();
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        handle_second_instance(&handle, argv, cwd);
        let _ = done.send(());
    });
    if queued.is_ok() {
        let _ = wait.recv();
    }
}

/// [`on_second_instance`]'s work, on the main thread. The second start's activation token (TASK-000056) is given to
/// GTK first, so the window raised below (the main window, the Inbox or the Tasks window) comes to the front where the
/// desktop asks for one.
fn handle_second_instance<R: Runtime>(app: &AppHandle<R>, mut argv: Vec<String>, cwd: String) {
    if let Some(token) = crate::handover::take_token(&mut argv) {
        crate::platform::activation::raise_with(&token, None);
    }
    let requests = app.state::<OpenRequests>();
    for dir in dirs_to_open(argv.iter().cloned(), Path::new(&cwd)) {
        requests.push(&dir);
    }
    // Either secondary window (or both) instead of raising the main window.
    let inbox = forward_inbox(app, &argv, Path::new(&cwd));
    let tasks = forward_tasks_window(app, &argv, Path::new(&cwd));
    let documents = forward_documents_window(app, &argv);
    if inbox || tasks || documents {
        return;
    }
    if !requests.started() {
        // `setup` will show the window once its saved geometry is applied (F-M0-18, F-T-M1-08-02).
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let report = |what: &str, r: tauri::Result<()>| {
            if let Err(e) = r {
                crate::diag_warn!(
                    "cli",
                    "kodare: could not {what} the window for a second instance: {e}"
                );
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
