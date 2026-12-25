//! `kodare [dir]` and its options, and the hand-over to a running Kodare: a second start gives its
//! arguments and folder to the first and exits. The folders of both go to the page through
//! [`OpenRequests`], queued until it listens; the page opens them like a folder chosen with `+`, so
//! no path is trusted here, only made absolute.

use kodare_core::sync::lock;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::inbox::OpenNow;
use crate::side_window::SideWindow;

pub use crate::pty::service::ServiceCommand;

/// The single-instance D-Bus name: the app id in a release build. A debug build has its own, so it
/// never hands over to an installed Kodare or the other way round, and accepts `KODARE_DBUS_ID`, so
/// an E2E run never hands over to an open `tauri dev`.
pub fn dbus_id() -> String {
    if !cfg!(debug_assertions) {
        return crate::identity::APP_ID.into();
    }
    debug_dbus_id(std::env::var("KODARE_DBUS_ID").ok().as_deref())
}

/// Without `KODARE_DBUS_ID`.
pub const DEBUG_DBUS_ID: &str = "app.kodare.Kodare.dev";

/// An invalid value (other than letters, digits, `_` and `.`) falls back to the default.
fn debug_dbus_id(requested: Option<&str>) -> String {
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

pub const HELP: &str = "\
usage: kodare [--decisions | --tasks | --documents | --screenshot] [--safe-rendering] [--] [<folder>...]
       kodare --service (status | stop)

Opens each folder as a project in Kodare (a running Kodare takes them over and comes to the front).

options:
  --decisions       open (or focus) the Decision Inbox window, on the first folder's project
  --tasks           open (or focus) the Tasks window, on the first folder's project
  --documents       open (or focus) the Documents window; it shows the active project's documents
  --screenshot      a running Kodare takes a picture of the whole screen, saves it in the active project's
                    .kodare/pictures/ and opens it (Linux)
  --safe-rendering  start without WebKit's GPU buffer sharing, for a blank or garbled window on some
                    graphics drivers (WEBKIT_DISABLE_DMABUF_RENDERER=1; only when Kodare is not running).
                    Settings › Global › Advanced › Rendering keeps it on for every start
  --service status  what runs in the terminals' service, when Settings has turned that on (Linux). Exit 1: there is none
  --service stop    end its terminals, with what runs in them, and the service. With no window open, the agents first
                    save the worklog, for at most two minutes; run it again to end it at once
  --                the arguments after it are folders, even when they start with -
  -V, --version     print Kodare's version and exit
  -h, --help        this text

The decision and task command-line tools are kodare-decision and kodare-task (each has --help).
";

const SERVICE: &str = "--service";
const SCREENSHOT: &str = "--screenshot";

pub fn service_command<S: AsRef<str>>(args: &[S]) -> Option<ServiceCommand> {
    let mut args = args.iter().skip(1).map(AsRef::as_ref);
    args.by_ref()
        .take_while(|a| *a != "--")
        .find(|a| *a == SERVICE)?;
    match args.next()? {
        "status" => Some(ServiceCommand::Status),
        "stop" => Some(ServiceCommand::Stop),
        _ => None,
    }
}

/// What is answered before any window: the version, the help, or a refusal of an unknown option
/// (exit 2). None: go on and start. Only arguments before `--` count; the first one decides.
pub fn early_answer<S: AsRef<str>>(args: &[S], version: &str) -> Option<(String, i32)> {
    for arg in args.iter().skip(1).map(AsRef::as_ref) {
        match arg {
            "--" => return None,
            "-V" | "--version" => return Some((format!("kodare {version}\n"), 0)),
            "-h" | "--help" => return Some((HELP.to_owned(), 0)),
            "--decisions"
            | "--tasks"
            | "--documents"
            | SCREENSHOT
            | crate::platform::rendering::SWITCH => {}
            SERVICE if service_command(args).is_some() => return None,
            SERVICE => {
                let why = "--service needs 'status' or 'stop'";
                return Some((format!("kodare: {why}\n\n{HELP}"), 2));
            }
            a if a.starts_with('-') && a.len() > 1 => {
                return Some((format!("kodare: unknown option '{a}'\n\n{HELP}"), 2));
            }
            _ => {}
        }
    }
    None
}

/// The folders of a command line (`args[0]` is the program), made absolute against `cwd`. Options
/// are ignored; after `--` everything is a folder.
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
        if !options_done && crate::os_bytes::bytes(&arg).starts_with(b"-") {
            continue;
        }
        // Folder names travel to the page as text: one that is not UTF-8 would arrive mangled and
        // fail with a confusing "not found".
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

/// The folders waiting for the page, and its channel once it listens. The first start's own come
/// first: a hand-over can arrive before `setup` has recorded them (the D-Bus server starts earlier)
/// and then waits in `early`.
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
    /// Once, from `setup`: the first start's folders, then the early hand-overs. Later ones are
    /// delivered directly.
    pub fn start(&self, first: &[PathBuf]) {
        let mut inner = lock(&self.inner);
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

    /// Whether `setup` has run: the window has its saved geometry and may be shown.
    pub fn started(&self) -> bool {
        lock(&self.inner).started
    }

    /// Delivered to the page, or queued until it listens.
    pub fn push(&self, dir: &Path) {
        let dir = dir.to_string_lossy().into_owned();
        let mut inner = lock(&self.inner);
        if inner.started {
            inner.deliver(dir);
        } else {
            inner.early.push(dir);
        }
    }

    /// Replaces an earlier channel and delivers the queue in order.
    pub fn listen(&self, channel: Channel<String>) {
        let mut inner = lock(&self.inner);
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

    /// The page is reloading. A send to its old channel would still report success, so folders are
    /// queued until the new page listens.
    pub fn page_loading(&self) {
        lock(&self.inner).listener = None;
    }
}

/// None without `--decisions`; else the first folder named, or None inside for the active project.
fn inbox_request(args: &[String], cwd: &Path) -> Option<Option<PathBuf>> {
    if !crate::inbox::wants_inbox(args) {
        return None;
    }
    Some(dirs_to_open(args.iter().cloned(), cwd).into_iter().next())
}

/// `request` says when `window` opens: now, or by `setup` while Kodare is still starting.
fn open_when(app: &AppHandle, request: OpenNow, window: &SideWindow) {
    if request == OpenNow::Now {
        if let Err(e) = window.open(app, true) {
            crate::diag_warn!("cli", "kodare: {e}");
        }
    }
}

/// Its canonical root, to match the project's.
fn root_of(dir: PathBuf) -> String {
    kodare_core::platform::os::canonicalize(&dir)
        .unwrap_or(dir)
        .to_string_lossy()
        .into_owned()
}

/// To the Decision Inbox window. False: not asked for.
pub fn forward_inbox(app: &AppHandle, argv: &[String], cwd: &Path) -> bool {
    let Some(dir) = inbox_request(argv, cwd) else {
        return false;
    };
    let hub = app.state::<crate::inbox::InboxHub>();
    let request = hub.request_open(None, dir.map(root_of));
    open_when(app, request, &crate::inbox::WINDOW);
    true
}

/// None without `--tasks`; else the first folder named, or None inside for the active project.
fn tasks_window_request(args: &[String], cwd: &Path) -> Option<Option<PathBuf>> {
    if !crate::tasks_window::wants_tasks_window(args) {
        return None;
    }
    Some(dirs_to_open(args.iter().cloned(), cwd).into_iter().next())
}

/// As [`forward_inbox`], for the Tasks window.
pub fn forward_tasks_window(app: &AppHandle, argv: &[String], cwd: &Path) -> bool {
    let Some(dir) = tasks_window_request(argv, cwd) else {
        return false;
    };
    let hub = app.state::<crate::tasks_window::TasksWindowHub>();
    let request = hub.request_open(None, dir.map(root_of));
    open_when(app, request, &crate::tasks_window::WINDOW);
    true
}

/// As [`forward_inbox`], for the Documents window; it follows the active project, so a folder named
/// opens as a project.
pub fn forward_documents_window(app: &AppHandle, argv: &[String]) -> bool {
    if !crate::documents_window::wants_documents_window(argv) {
        return false;
    }
    let hub = app.state::<crate::documents_window::DocumentsWindowHub>();
    open_when(app, hub.request_open(), &crate::documents_window::WINDOW);
    true
}

pub fn wants_screenshot(args: &[String]) -> bool {
    kodare_core::cli::has_switch(args, SCREENSHOT)
}

/// The single-instance callback: opens the folders and brings the main window to the front, or the
/// window an option names.
pub fn on_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    // Answered only once the main thread has run it: when that hangs, the second start waits and
    // asks the user (`handover`) instead of exiting with nothing shown. This is a thread of
    // the hand-over's own, never the main thread, so waiting cannot deadlock.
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

/// On the main thread. The second start's activation token goes to GTK first, so the window raised
/// below comes to the front.
fn handle_second_instance(app: &AppHandle, mut argv: Vec<String>, cwd: String) {
    let token = crate::platform::handover::take_token(&mut argv);
    if wants_screenshot(&argv) {
        // No window comes to the front before the picture is taken.
        app.state::<crate::screenshots::Screenshots>().ask(token);
        return;
    }
    if let Some(token) = token {
        crate::platform::activation::raise_with(&token);
    }
    let requests = app.state::<OpenRequests>();
    for dir in dirs_to_open(argv.iter().cloned(), Path::new(&cwd)) {
        requests.push(&dir);
    }
    let inbox = forward_inbox(app, &argv, Path::new(&cwd));
    let tasks = forward_tasks_window(app, &argv, Path::new(&cwd));
    let documents = forward_documents_window(app, &argv);
    if inbox || tasks || documents {
        return;
    }
    if !requests.started() {
        // `setup` shows the window once its saved geometry is applied.
        return;
    }
    crate::window::raise_main(app);
}

#[tauri::command]
pub fn cli_listen(requests: tauri::State<'_, OpenRequests>, on_open: Channel<String>) {
    requests.listen(on_open);
}
