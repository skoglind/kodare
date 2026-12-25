//! The Decision Inbox as a window of the running Kodare, with a minimal capability: decisions and
//! its own window, no files, terminals or settings.
//! - The main window reports its projects; this one follows the active project unless the user
//!   pinned one.
//! - The page reports the unsent answers it holds, and keeps them as drafts ([`crate::window_forms`]).
//!   Closing the window, a project or Kodare asks about those it could not keep.
//! - A file link is opened by the main window, through its path guard.

use kodare_core::decisions::model::is_decision_id;
use kodare_core::sync::lock;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::main_window::MainWindowEvent;
use crate::side_page::{Side, SideProject, SideSnapshot};
use crate::side_window::SideWindow;
use crate::window_forms::{KeepAsk, WindowForms};

/// Its capability is scoped to this label.
pub const INBOX_WINDOW: &str = "decisions";
/// The app's own page in its inbox mode.
pub const INBOX_URL: &str = "index.html?mode=inbox";
/// Logical pixels: the list alone, or one decision, still fits.
pub const INBOX_MIN: (f64, f64) = (360.0, 320.0);
/// Without a project.
pub const TITLE: &str = "Decision Inbox — Kodare";

/// The window switches once per request (`seq` grows).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxRequest {
    pub seq: u64,
    pub project_id: Option<String>,
    /// Canonical, from the command line; matched once that project is open.
    pub root: Option<String>,
    /// The decision to select.
    pub decision_id: Option<String>,
}

/// A decision the window holds an unsent answer for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxDraft {
    pub project_id: String,
    pub decision_id: String,
    /// For the close question: shortened, control characters dropped.
    pub title: String,
}

/// The rest is ignored.
const MAX_DRAFTS: usize = 200;
/// In bytes.
const MAX_PATH: usize = 4096;

pub type InboxSnapshot = SideSnapshot<InboxRequest>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenNow {
    Now,
    /// Kodare is still starting: `setup` opens the window ([`InboxHub::start`]).
    AtStart,
}

/// The window's shared state. Free of Tauri apart from the channel, so it is unit-tested.
#[derive(Default)]
pub struct InboxHub {
    inner: Mutex<HubInner>,
}

#[derive(Default)]
struct HubInner {
    side: Side<InboxRequest>,
    drafts: Vec<InboxDraft>,
    main: Option<Channel<MainWindowEvent>>,
}

impl HubInner {
    /// False, and the channel dropped, when the main window is not listening.
    fn send_main(&mut self, event: MainWindowEvent) -> bool {
        let sent = self
            .main
            .as_ref()
            .is_some_and(|channel| channel.send(event).is_ok());
        if !sent {
            self.main = None;
        }
        sent
    }

    /// Only those of open projects; tells the main window when that changed.
    fn put_drafts(&mut self, drafts: Vec<InboxDraft>) {
        let drafts: Vec<InboxDraft> = drafts
            .into_iter()
            .filter(|d| self.side.has_project(&d.project_id))
            .collect();
        if drafts == self.drafts {
            return;
        }
        self.drafts = drafts.clone();
        self.send_main(MainWindowEvent::Drafts { drafts });
    }
}

impl InboxHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HubInner> {
        lock(&self.inner)
    }

    pub fn sync(&self, projects: Vec<SideProject>, active: Option<String>) {
        let mut inner = self.lock();
        inner.side.sync(projects, active);
        // A closed project's unsent answers are gone with it.
        let drafts = inner.drafts.clone();
        inner.put_drafts(drafts);
    }

    pub fn set_always_on_top(&self, always_on_top: bool) {
        self.lock().side.set_always_on_top(always_on_top);
    }

    pub fn set_keep_drafts(&self, on: bool) {
        self.lock().side.set_keep_drafts(on);
    }

    /// False when no page listens.
    pub fn ask_keep(&self, ask: KeepAsk) -> bool {
        self.lock().side.ask_keep(ask)
    }

    /// By session id or root; neither: the active project.
    pub fn request_open(&self, project_id: Option<String>, root: Option<String>) -> OpenNow {
        self.request_decision(project_id, root, None)
    }

    /// Also selects `decision_id`, when it is well formed.
    pub fn request_decision(
        &self,
        project_id: Option<String>,
        root: Option<String>,
        decision_id: Option<String>,
    ) -> OpenNow {
        self.lock().side.request(|seq| InboxRequest {
            seq,
            project_id,
            root,
            decision_id: decision_id.filter(|id| is_decision_id(id)),
        })
    }

    /// True when a request arrived before: the window is to open now.
    pub fn start(&self) -> bool {
        self.lock().side.start()
    }

    pub fn listen(&self, channel: Channel<InboxSnapshot>) {
        self.lock().side.listen(channel);
    }

    /// The channel is gone, and with it the unsent answers.
    pub fn page_loading(&self) {
        let mut inner = self.lock();
        inner.side.page_loading();
        inner.put_drafts(Vec::new());
    }

    /// At most [`MAX_DRAFTS`], only of open projects and with a well-formed ID.
    pub fn set_drafts(&self, drafts: Vec<InboxDraft>) {
        let drafts = drafts
            .into_iter()
            .filter(|d| is_decision_id(&d.decision_id))
            .take(MAX_DRAFTS)
            .map(|d| InboxDraft {
                title: visible_text(&d.title, 200),
                ..d
            })
            .collect();
        self.lock().put_drafts(drafts);
    }

    pub fn drafts(&self) -> Vec<InboxDraft> {
        self.lock().drafts.clone()
    }

    /// The unsent answers are sent at once; a later call replaces the channel.
    pub fn listen_main(&self, channel: Channel<MainWindowEvent>) {
        let mut inner = self.lock();
        inner.main = Some(channel);
        let drafts = inner.drafts.clone();
        inner.send_main(MainWindowEvent::Drafts { drafts });
    }

    pub fn send_to_main(&self, event: MainWindowEvent) -> bool {
        self.lock().send_main(event)
    }

    pub fn main_loading(&self) {
        self.lock().main = None;
    }

    /// True when the window may close now; false when its page was asked to keep what it holds, or the user.
    pub fn close_requested(&self, unsettled: bool) -> bool {
        self.lock().side.close_requested(unsettled)
    }

    /// Refused unless the project is open and [`is_project_path`] holds; the main window then reads
    /// the file through its path guard.
    pub fn open_file(&self, project_id: &str, path: &str, line: Option<u32>) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.side.has_project(project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        if !is_project_path(path) {
            return Err(AppError::Invalid(
                "not a file path inside the project".into(),
            ));
        }
        let sent = inner.send_main(MainWindowEvent::OpenFile {
            project_id: project_id.to_owned(),
            path: path.to_owned(),
            line: line.filter(|l| *l > 0),
        });
        if sent {
            Ok(())
        } else {
            Err(AppError::Unavailable(
                "Kodare's main window is not ready".into(),
            ))
        }
    }

    pub fn snapshot(&self) -> InboxSnapshot {
        self.lock().side.snapshot()
    }
}

/// For the title bar: one line without hidden characters, at most 80 characters.
pub(crate) fn visible_name(name: &str) -> String {
    let clean = visible_text(name, 80);
    if clean.is_empty() {
        "Kodare".into()
    } else {
        clean
    }
}

/// One line without hidden characters, of at most `max`.
pub(crate) fn visible_text(text: &str, max: usize) -> String {
    let shown = kodare_core::text::without_hidden(text);
    shown
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

/// Relative, without `.`, `..`, empty components, backslashes or control characters, at most
/// [`MAX_PATH`] bytes.
pub fn is_project_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_PATH
        && !path.chars().any(|c| c.is_control() || c == '\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// `--decisions`, before a `--`.
pub fn wants_inbox<S: AsRef<std::ffi::OsStr>>(args: &[S]) -> bool {
    kodare_core::cli::has_switch(args, "--decisions")
}

pub static WINDOW: SideWindow = SideWindow {
    label: INBOX_WINDOW,
    url: INBOX_URL,
    min_size: INBOX_MIN,
    name: "the Decision Inbox window",
    log_source: "inbox",
    part: |s| &mut s.inbox,
    title: |_| TITLE.to_owned(),
    start: |app| app.state::<InboxHub>().start(),
    set_always_on_top: |app, on| app.state::<InboxHub>().set_always_on_top(on),
    close_requested: |app| {
        let unsettled = app.state::<WindowForms>().unsettled(INBOX_WINDOW);
        app.state::<InboxHub>().close_requested(unsettled)
    },
    page_gone: |app| app.state::<InboxHub>().page_loading(),
};

/// On project `project_id`, else the active one; with `decision_id`, that decision selected.
#[tauri::command(async)]
pub fn inbox_open(
    app: AppHandle,
    project_id: Option<String>,
    decision_id: Option<String>,
) -> AppResult<()> {
    app.state::<InboxHub>()
        .request_decision(project_id, None, decision_id);
    WINDOW.open(&app, true)
}

/// The whole list, on every change.
#[tauri::command]
pub fn inbox_drafts(hub: tauri::State<'_, InboxHub>, drafts: Vec<InboxDraft>) {
    hub.set_drafts(drafts);
}

/// The main window comes to the front.
#[tauri::command]
pub fn inbox_open_file(
    app: AppHandle,
    project_id: String,
    path: String,
    line: Option<u32>,
) -> AppResult<()> {
    app.state::<InboxHub>()
        .open_file(&project_id, &path, line)?;
    crate::window::raise_main(&app);
    Ok(())
}

#[tauri::command]
pub fn inbox_listen(hub: tauri::State<'_, InboxHub>, on_change: Channel<InboxSnapshot>) {
    hub.listen(on_change);
}

/// Applied and saved.
#[tauri::command(async)]
pub fn inbox_options_set(app: AppHandle, always_on_top: bool) -> AppResult<()> {
    WINDOW.keep_on_top(&app, always_on_top)
}

/// Ctrl+W: Kodare goes on.
#[tauri::command(async)]
pub fn inbox_close(app: AppHandle) {
    WINDOW.close(&app);
}
