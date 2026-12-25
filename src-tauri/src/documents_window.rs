//! The Documents window: the Documents panel's tabs, editor and views in a window of their own that
//! follows the main window's active project.
//! - It loads the same page (`index.html?mode=documents`) with a capability of its own
//!   (`capabilities/documents-window.json`): project files through the same guarded commands as the
//!   panel; no terminals, no file operations of the Explorer, no settings, decisions or tasks.
//! - A document is open in one place at a time: both sides tell each other their tab ids through
//!   this hub, which relays the pages' messages unread.
//! - Closing the window with unsaved documents moves them to the panel when drafts are kept, and
//!   asks first when they are not or the panel did not take them; closing a project or Kodare takes them
//!   back into the panel, whose close questions ask about them.

use kodare_core::sync::lock;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::fs::guard::RootKind;
use crate::inbox::OpenNow;
use crate::side_page::SideProject;
use crate::side_window::SideWindow;

/// Its capability is scoped to this label.
pub const DOCUMENTS_WINDOW: &str = "documents";
pub const DOCUMENTS_URL: &str = "index.html?mode=documents";
/// Logical pixels: a tab row and a few lines of text.
pub const DOCUMENTS_MIN: (f64, f64) = (360.0, 240.0);
/// Without a project.
pub const TITLE: &str = "Documents — Kodare";
/// For a page that does not listen yet; older ones go first.
pub const MAX_QUEUED: usize = 64;
/// Per project; more are ignored.
pub const MAX_TABS: usize = 500;
/// Projects whose panel tabs came before the project itself, as at start; more are ignored.
const MAX_UNKNOWN: usize = 64;
/// How long closing a project or Kodare waits for the window's unsaved documents.
pub const RETURN_WAIT: Duration = Duration::from_secs(5);
/// Documents handed back at once; more are ignored.
pub const MAX_RETURNED: usize = 500;

/// Relayed whole: the page that takes it checks it (`src/documentsWindow/messages.ts`). Only a
/// document on its way ([`moved_document`]) is looked for here, so that a close finds it.
pub type Message = serde_json::Value;

/// What the main window needs of a tab: to send an open request where the document is, to watch its
/// file, and to know whether closing the window loses work.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTab {
    pub id: String,
    /// A file tab's wire path; none for an untitled document or a view.
    pub path: Option<String>,
    #[serde(default)]
    pub root: RootKind,
    /// It holds unsaved changes.
    pub unsaved: bool,
    /// How it is shown, and whether it is the window's active tab: to open it again.
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub active: bool,
    /// The key its draft has while it is unsaved: [`crate::drafts::drafts_list`] leaves it out.
    #[serde(default)]
    pub draft: Option<String>,
}

/// The document of an `adopt` message.
fn moved_document(body: &Message) -> Option<&Message> {
    (body.get("kind")? == "adopt")
        .then(|| body.get("doc"))
        .flatten()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DocumentsWindowEvent {
    /// Whole, on every change.
    #[serde(rename_all = "camelCase")]
    State {
        /// In tab order.
        projects: Vec<SideProject>,
        /// The main window's.
        active: Option<String>,
        /// Per project.
        panel_tabs: BTreeMap<String, Vec<String>>,
        always_on_top: bool,
        /// Grows each time the user asks to close the window while it holds unsaved documents.
        close_asked: u64,
    },
    /// From the main window.
    #[serde(rename_all = "camelCase")]
    Message { project_id: String, body: Message },
    /// Hand these projects' unsaved documents back: `documents_window_returned` with `seq`.
    #[serde(rename_all = "camelCase")]
    Return { seq: u64, project_ids: Vec<String> },
    /// The user trusted a project or revoked it: a revoke also stops the pages that run there.
    #[serde(rename_all = "camelCase")]
    Trust { project_id: String, trusted: bool },
    /// A logout, shutdown or signal: the window flushes its drafts and reports what is lost.
    SessionEnd,
}

/// What the main window hears about the Documents window.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DocumentsMainEvent {
    #[serde(rename_all = "camelCase")]
    Tabs {
        project_id: String,
        tabs: Vec<WindowTab>,
    },
    /// Whether its page listens, and so can take documents.
    Open { open: bool },
    /// From the window.
    #[serde(rename_all = "camelCase")]
    Message { project_id: String, body: Message },
}

/// Shared state, without Tauri but for the channels, so it can be tested.
#[derive(Default)]
pub struct DocumentsWindowHub {
    inner: Mutex<HubInner>,
}

#[derive(Default)]
struct HubInner {
    projects: Vec<SideProject>,
    active: Option<String>,
    /// Also of projects not known yet: the panel's report may come first.
    panel_tabs: BTreeMap<String, Vec<String>>,
    window_tabs: BTreeMap<String, Vec<WindowTab>>,
    /// Projects with a document sent to the page that its tab lists do not have yet.
    arriving: BTreeSet<String>,
    always_on_top: bool,
    close_asked: u64,
    listener: Option<Channel<DocumentsWindowEvent>>,
    main: Option<Channel<DocumentsMainEvent>>,
    queued: Vec<(String, Message)>,
    returns: HashMap<u64, mpsc::Sender<Vec<Message>>>,
    return_seq: u64,
    started: bool,
    open_at_start: bool,
}

impl HubInner {
    fn is_open(&self, project_id: &str) -> bool {
        self.projects.iter().any(|p| p.id == project_id)
    }

    fn state(&self) -> DocumentsWindowEvent {
        let known = self.panel_tabs.iter().filter(|(id, _)| self.is_open(id));
        DocumentsWindowEvent::State {
            projects: self.projects.clone(),
            active: self.active.clone(),
            panel_tabs: known.map(|(id, tabs)| (id.clone(), tabs.clone())).collect(),
            always_on_top: self.always_on_top,
            close_asked: self.close_asked,
        }
    }

    /// False, and the channel dropped, when it does not listen.
    fn send(&mut self, event: DocumentsWindowEvent) -> bool {
        let sent = self
            .listener
            .as_ref()
            .is_some_and(|channel| channel.send(event).is_ok());
        if !sent {
            self.listener = None;
        }
        sent
    }

    fn send_state(&mut self) {
        let state = self.state();
        self.send(state);
    }

    fn send_main(&mut self, event: DocumentsMainEvent) -> bool {
        let sent = self
            .main
            .as_ref()
            .is_some_and(|channel| channel.send(event).is_ok());
        if !sent {
            self.main = None;
        }
        sent
    }

    /// In the form the page hands them back in.
    fn take_queued_documents(
        &mut self,
        project_ids: &[String],
    ) -> Option<mpsc::Receiver<Vec<Message>>> {
        let mut docs = Vec::new();
        self.queued.retain(|(project_id, body)| {
            let doc = moved_document(body).filter(|_| project_ids.contains(project_id));
            if let Some(doc) = doc {
                docs.push(serde_json::json!({ "projectId": project_id, "doc": doc }));
            }
            doc.is_none()
        });
        if docs.is_empty() {
            return None;
        }
        let (tx, rx) = mpsc::channel();
        tx.send(docs).ok()?;
        Some(rx)
    }

    /// Its page reloads or it closed: the main window is told, per project.
    fn drop_window_tabs(&mut self) {
        for project_id in std::mem::take(&mut self.window_tabs).into_keys() {
            self.send_main(DocumentsMainEvent::Tabs {
                project_id,
                tabs: Vec::new(),
            });
        }
    }
}

impl DocumentsWindowHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HubInner> {
        lock(&self.inner)
    }

    /// An active id that is not among `projects` counts as none. The tab lists of closed projects
    /// are dropped.
    pub fn sync(&self, projects: Vec<SideProject>, active: Option<String>) {
        let mut inner = self.lock();
        inner.active = active.filter(|a| projects.iter().any(|p| p.id == *a));
        inner
            .panel_tabs
            .retain(|id, _| projects.iter().any(|p| p.id == *id));
        inner
            .window_tabs
            .retain(|id, _| projects.iter().any(|p| p.id == *id));
        inner
            .arriving
            .retain(|id| projects.iter().any(|p| p.id == *id));
        inner.projects = projects;
        inner.send_state();
    }

    /// The active project's name, else [`TITLE`].
    pub fn title(&self) -> String {
        let inner = self.lock();
        let name = inner
            .active
            .as_ref()
            .and_then(|a| inner.projects.iter().find(|p| p.id == *a))
            .map(|p| crate::inbox::visible_text(&p.name, 80));
        match name {
            Some(name) if !name.is_empty() => format!("Documents — {name} — Kodare"),
            _ => TITLE.to_owned(),
        }
    }

    pub fn set_always_on_top(&self, always_on_top: bool) {
        let mut inner = self.lock();
        inner.always_on_top = always_on_top;
        inner.send_state();
    }

    /// Now, or once Kodare has started.
    pub fn request_open(&self) -> OpenNow {
        let mut inner = self.lock();
        if inner.started {
            OpenNow::Now
        } else {
            inner.open_at_start = true;
            OpenNow::AtStart
        }
    }

    /// From `setup`; true when a request arrived before.
    pub fn start(&self) -> bool {
        let mut inner = self.lock();
        inner.started = true;
        std::mem::take(&mut inner.open_at_start)
    }

    /// Gets the state at once, then the messages kept for it; replaces an earlier channel.
    pub fn listen(&self, channel: Channel<DocumentsWindowEvent>) {
        let mut inner = self.lock();
        inner.listener = Some(channel);
        inner.send_main(DocumentsMainEvent::Open { open: true });
        inner.send_state();
        for (project_id, body) in std::mem::take(&mut inner.queued) {
            if moved_document(&body).is_some() {
                inner.arriving.insert(project_id.clone());
            }
            inner.send(DocumentsWindowEvent::Message { project_id, body });
        }
    }

    /// The page is reloading or the window closed: its channel and tabs are gone, and a hand-back
    /// it was asked for ends with nothing. Each page counts the close questions from 0.
    pub fn page_loading(&self) {
        let mut inner = self.lock();
        inner.close_asked = 0;
        if inner.listener.take().is_some() {
            inner.send_main(DocumentsMainEvent::Open { open: false });
        }
        inner.drop_window_tabs();
        inner.arriving.clear();
        inner.returns.clear();
    }

    /// Sent now, or kept until the page listens. Refused for a project that is not open, and when [`MAX_QUEUED`]
    /// wait: one may hold a document's unsaved text, so none is dropped.
    pub fn send_to_window(&self, project_id: String, body: Message) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.is_open(&project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        let event = DocumentsWindowEvent::Message {
            project_id: project_id.clone(),
            body: body.clone(),
        };
        if !inner.send(event) {
            if inner.queued.len() >= MAX_QUEUED {
                return Err(AppError::Unavailable(
                    "the Documents window does not answer".into(),
                ));
            }
            inner.queued.push((project_id, body));
        } else if moved_document(&body).is_some() {
            inner.arriving.insert(project_id);
        }
        Ok(())
    }

    /// Only to a page that listens now: one that starts is told anew.
    fn tell_window(&self, project_id: String, body: Message) {
        let mut inner = self.lock();
        if inner.is_open(&project_id) {
            inner.send(DocumentsWindowEvent::Message { project_id, body });
        }
    }

    /// Whole, for the window. Kept for a project that is not known yet (at most [`MAX_UNKNOWN`]).
    pub fn set_panel_tabs(&self, project_id: String, mut ids: Vec<String>) {
        let mut inner = self.lock();
        let known = inner.is_open(&project_id);
        if !known && !inner.panel_tabs.contains_key(&project_id) {
            let unknown = inner.panel_tabs.keys().filter(|id| !inner.is_open(id));
            if unknown.count() >= MAX_UNKNOWN {
                return;
            }
        }
        ids.truncate(MAX_TABS);
        if inner.panel_tabs.get(&project_id) == Some(&ids) {
            return;
        }
        if ids.is_empty() {
            inner.panel_tabs.remove(&project_id);
        } else {
            inner.panel_tabs.insert(project_id, ids);
        }
        if known {
            inner.send_state();
        }
    }

    /// Whole, for the main window; only open projects.
    pub fn set_window_tabs(&self, project_id: String, mut tabs: Vec<WindowTab>) {
        let mut inner = self.lock();
        if !inner.is_open(&project_id) {
            return;
        }
        tabs.truncate(MAX_TABS);
        inner.arriving.remove(&project_id);
        if tabs.is_empty() {
            inner.window_tabs.remove(&project_id);
        } else {
            inner.window_tabs.insert(project_id.clone(), tabs.clone());
        }
        inner.send_main(DocumentsMainEvent::Tabs { project_id, tabs });
    }

    /// As last reported.
    fn window_tabs(&self, project_id: &str) -> Vec<WindowTab> {
        self.lock()
            .window_tabs
            .get(project_id)
            .cloned()
            .unwrap_or_default()
    }

    /// The drafts of the documents open in the window now.
    pub fn held_drafts(&self, project_id: &str) -> Vec<String> {
        self.window_tabs(project_id)
            .into_iter()
            .filter_map(|t| t.draft)
            .collect()
    }

    pub fn send_to_main(&self, project_id: String, body: Message) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.is_open(&project_id) {
            return Err(AppError::Invalid(
                "that project is not open in Kodare".into(),
            ));
        }
        if !inner.send_main(DocumentsMainEvent::Message { project_id, body }) {
            return Err(AppError::Unavailable(
                "Kodare's main window is not ready".into(),
            ));
        }
        Ok(())
    }

    /// Gets the tabs of every project at once; replaces an earlier channel.
    pub fn listen_main(&self, channel: Channel<DocumentsMainEvent>) {
        let mut inner = self.lock();
        inner.main = Some(channel);
        if inner.listener.is_some() {
            inner.send_main(DocumentsMainEvent::Open { open: true });
        }
        let tabs: Vec<_> = inner
            .window_tabs
            .iter()
            .map(|(id, tabs)| (id.clone(), tabs.clone()))
            .collect();
        for (project_id, tabs) in tabs {
            inner.send_main(DocumentsMainEvent::Tabs { project_id, tabs });
        }
    }

    /// The main page is reloading: its channel is gone, and with it the panel's tab lists.
    pub fn main_loading(&self) {
        let mut inner = self.lock();
        inner.main = None;
        inner.panel_tabs.clear();
        inner.send_state();
    }

    /// True when it may close now. False: it holds unsaved documents and its page was asked; it
    /// closes with `documents_window_close` once they are saved or discarded. A page that does not
    /// listen cannot ask: the window closes.
    pub fn close_requested(&self) -> bool {
        let mut inner = self.lock();
        let unsaved = inner.window_tabs.values().flatten().any(|t| t.unsaved);
        if !unsaved || inner.listener.is_none() {
            return true;
        }
        inner.close_asked += 1;
        inner.send_state();
        false
    }

    /// Nothing is kept for a page that does not listen: it reads the trust when it starts.
    pub fn trust_changed(&self, project_id: &str, trusted: bool) {
        self.lock().send(DocumentsWindowEvent::Trust {
            project_id: project_id.to_owned(),
            trusted,
        });
    }

    /// Tells the window to flush.
    pub fn session_end(&self) {
        self.lock().send(DocumentsWindowEvent::SessionEnd);
    }

    /// None when it holds none; else the receiver of what it hands back. A page that does not
    /// listen yet holds what is still queued for it, which is handed back at once.
    pub fn begin_return(&self, project_ids: &[String]) -> Option<mpsc::Receiver<Vec<Message>>> {
        let mut inner = self.lock();
        if inner.listener.is_none() {
            return inner.take_queued_documents(project_ids);
        }
        let holds = project_ids.iter().any(|id| {
            inner.arriving.contains(id)
                || inner
                    .window_tabs
                    .get(id)
                    .is_some_and(|tabs| tabs.iter().any(|t| t.unsaved))
        });
        if !holds {
            return None;
        }
        inner.return_seq += 1;
        let seq = inner.return_seq;
        let (tx, rx) = mpsc::channel();
        inner.returns.insert(seq, tx);
        let asked = DocumentsWindowEvent::Return {
            seq,
            project_ids: project_ids.to_vec(),
        };
        if !inner.send(asked) {
            inner.returns.remove(&seq);
            return None;
        }
        Some(rx)
    }

    /// At most [`MAX_RETURNED`] documents. False when nobody waits any more: the window then keeps
    /// them.
    pub fn finish_return(&self, seq: u64, mut docs: Vec<Message>) -> bool {
        docs.truncate(MAX_RETURNED);
        let tx = self.lock().returns.remove(&seq);
        tx.is_some_and(|tx| tx.send(docs).is_ok())
    }
}

/// `--documents` before a `--`.
pub fn wants_documents_window<S: AsRef<std::ffi::OsStr>>(args: &[S]) -> bool {
    kodare_core::cli::has_switch(args, "--documents")
}

pub static WINDOW: SideWindow = SideWindow {
    label: DOCUMENTS_WINDOW,
    url: DOCUMENTS_URL,
    min_size: DOCUMENTS_MIN,
    name: "the Documents window",
    log_source: "documents-window",
    part: |s| &mut s.documents_window,
    title: |app| app.state::<DocumentsWindowHub>().title(),
    start: |app| app.state::<DocumentsWindowHub>().start(),
    set_always_on_top: |app, on| app.state::<DocumentsWindowHub>().set_always_on_top(on),
    close_requested: |app| app.state::<DocumentsWindowHub>().close_requested(),
    page_gone,
};

fn page_gone(app: &AppHandle) {
    app.state::<DocumentsWindowHub>().page_loading();
    app.state::<crate::files::watch::Watches>().side_gone();
}

/// Call after each `projects_sync`.
pub fn follow_title(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(DOCUMENTS_WINDOW) {
        let title = app.state::<DocumentsWindowHub>().title();
        WINDOW.report("retitle", window.set_title(&title));
    }
}

#[tauri::command(async)]
pub fn documents_window_open(app: AppHandle) -> AppResult<()> {
    WINDOW.open(&app, true)
}

/// For the window's page; opens the window if it is closed, brings it to the front when `focus`. Without a `focus` the
/// window is left as it is, also closed or minimized ([`DocumentsWindowHub::tell_window`]).
#[tauri::command(async)]
pub fn documents_window_send(
    app: AppHandle,
    project_id: String,
    body: Message,
    focus: Option<bool>,
) -> AppResult<()> {
    let hub = app.state::<DocumentsWindowHub>();
    let Some(focus) = focus else {
        hub.tell_window(project_id, body);
        return Ok(());
    };
    hub.send_to_window(project_id, body)?;
    WINDOW.open(&app, focus)
}

/// The panel's tabs now, whole.
#[tauri::command]
pub fn documents_window_panel_tabs(
    hub: tauri::State<'_, DocumentsWindowHub>,
    project_id: String,
    ids: Vec<String>,
) {
    hub.set_panel_tabs(project_id, ids);
}

/// The window's tabs are sent at once.
#[tauri::command]
pub fn documents_window_main_listen(
    hub: tauri::State<'_, DocumentsWindowHub>,
    on_event: Channel<DocumentsMainEvent>,
) {
    hub.listen_main(on_event);
}

/// Before closing projects or Kodare: the window's unsaved documents, whose tabs it closes. An
/// error when it does not answer within [`RETURN_WAIT`].
#[tauri::command]
pub async fn documents_window_return(
    hub: tauri::State<'_, DocumentsWindowHub>,
    project_ids: Vec<String>,
) -> AppResult<Vec<Message>> {
    let Some(rx) = hub.begin_return(&project_ids) else {
        return Ok(Vec::new());
    };
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(RETURN_WAIT))
        .await
        .map_err(|e| AppError::Io(e.to_string()))?
        .map_err(|_| {
            AppError::Unavailable(
                "the Documents window did not hand back its unsaved documents".into(),
            )
        })
}

/// The state and any kept messages are sent at once.
#[tauri::command]
pub fn documents_window_listen(
    hub: tauri::State<'_, DocumentsWindowHub>,
    on_event: Channel<DocumentsWindowEvent>,
) {
    hub.listen(on_event);
}

/// The watcher's change batches; the main window's watch sets include this window's open files.
#[tauri::command]
pub fn documents_window_watch_listen(
    watches: tauri::State<'_, crate::files::watch::Watches>,
    on_change: Channel<crate::files::watch::WatchBatch>,
) {
    watches.listen_side(on_change);
}

/// The window's tabs now, whole.
#[tauri::command]
pub fn documents_window_tabs(
    hub: tauri::State<'_, DocumentsWindowHub>,
    project_id: String,
    tabs: Vec<WindowTab>,
) {
    hub.set_window_tabs(project_id, tabs);
}

/// From the window; brings the main window to the front when `focus`.
#[tauri::command]
pub fn documents_window_to_main(
    app: AppHandle,
    project_id: String,
    body: Message,
    focus: bool,
) -> AppResult<()> {
    app.state::<DocumentsWindowHub>()
        .send_to_main(project_id, body)?;
    if !focus {
        return Ok(());
    }
    crate::window::raise_main(&app);
    Ok(())
}

/// The answer to hand-back `seq`.
#[tauri::command]
pub fn documents_window_returned(
    hub: tauri::State<'_, DocumentsWindowHub>,
    seq: u64,
    docs: Vec<Message>,
) -> bool {
    hub.finish_return(seq, docs)
}

/// Applied and saved.
#[tauri::command(async)]
pub fn documents_window_options_set(app: AppHandle, always_on_top: bool) -> AppResult<()> {
    WINDOW.keep_on_top(&app, always_on_top)
}

/// With unsaved documents its page has asked first.
#[tauri::command(async)]
pub fn documents_window_close(app: AppHandle) {
    WINDOW.close(&app);
}
