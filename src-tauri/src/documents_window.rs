//! The Documents window (TASK-000090, DEC-000042): the Documents panel's own tabs, New file, editor and views in a
//! window of their own, built like the Tasks window ([`crate::tasks_window`]) and the Decision Inbox window
//! ([`crate::inbox`]).
//!
//! A webview window of the running Kodare, label [`DOCUMENTS_WINDOW`], never a second process: the same backend state,
//! path guard and write gate as the main window. It loads the same frontend in its `documents` mode
//! (`index.html?mode=documents`) and has its own capability (`capabilities/documents-window.json`): reading and saving
//! project files through the same guarded, project-scoped commands as the panel (the registry decides what a project
//! id reaches), the read-only Git views, drafts, the HTML view's page tokens and its own window commands here —
//! nothing of the terminals, the Explorer's file operations, settings writes, decisions or tasks.
//!
//! - **Which project:** one window that follows the main window's active project (DEC-000042 `scope`): the open
//!   projects and the active tab come with `inbox_sync` (one report for every secondary window); the title names the
//!   active project ("Documents — my-project — Kodare").
//! - **The window's own documents:** it runs a documents store per project in its own page (the panel's store and
//!   views). A document is open in one place at a time (DEC-000042 `tabs`): both sides tell each other their tab ids
//!   through this hub (the panel's ids in the window's [`DocumentsWindowEvent::State`], the window's tabs in the main
//!   window's [`DocumentsMainEvent::Tabs`]), so an open request goes where the document already is.
//! - **Messages** between the two pages are relayed whole and checked by the page that takes them ([`Message`]): an
//!   open request ("open this file / diff / history here"), a document handed over with its unsaved changes ("Move to
//!   window" / "Move to panel"), or "show this tab". Messages for the window are kept until its page listens.
//! - **Watching:** the main window keeps owning the watch sets: it adds the window's open files (from its tabs report)
//!   to each project's set; the change batches reach the window over the watcher's second channel
//!   ([`crate::fs::watch::Watches::listen_side`]).
//! - **Closing it** with unsaved documents or a command running in its terminal (TASK-000117) asks first: its page is told ([`DocumentsWindowEvent::State`]'s
//!   `closeAsked`) and closes it again once they are saved or discarded. Closing a project or Kodare first takes the
//!   window's unsaved documents of those projects back into the panel ([`documents_window_return`]), where the main
//!   window's close questions ask about them.
//! - **Opened** from the main window (the Documents panel's button, a shortcut), by `kodare --documents` (the
//!   single-instance hand-over forwards it, [`crate::cli`]), when a document is sent to it, and at start when it was
//!   open last time and its "Open at start" option is on. At most one: a second open focuses it.
//! - **Its terminal** (TASK-000100, DEC-000049): a bottom pane with a shell per project that follows the open
//!   document's folder ([`crate::pty::documents`], its own `documents_terminal_*` commands). Whether the pane shows
//!   and its height are kept in `app.json` (`documentsTerminal`) and come with [`DocumentsWindowEvent::State`];
//!   closing the window or reloading its page ends its shells.
//! - **Geometry** as the Inbox window's (D-164; [`crate::inbox::place_and_show`], [`crate::inbox::measure`]): saved in
//!   `app.json` (`documentsWindow`).

use std::collections::{BTreeMap, HashMap};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

use crate::app_state::{AppStateStore, DocumentsTerminal};
use crate::error::{AppError, AppResult};
use crate::fs::guard::RootKind;
use crate::inbox::{InboxProject, OpenNow};
use crate::window::MAIN_WINDOW;

/// The Documents window's label (its capability is scoped to it).
pub const DOCUMENTS_WINDOW: &str = "documents";
/// The page it loads: the app's own page in its documents mode.
pub const DOCUMENTS_URL: &str = "index.html?mode=documents";
/// Its smallest size (logical pixels): a tab row and a few lines of text.
pub const DOCUMENTS_MIN: (f64, f64) = (360.0, 240.0);
/// The title without a project.
pub const TITLE: &str = "Documents — Kodare";
/// Messages kept for a window whose page does not listen yet; older ones go first.
pub const MAX_QUEUED: usize = 64;
/// Tabs reported per project (more are ignored).
pub const MAX_TABS: usize = 500;
/// How long closing a project or Kodare waits for the window to hand its unsaved documents back.
pub const RETURN_WAIT: Duration = Duration::from_secs(5);
/// Documents handed back at once (more are ignored).
pub const MAX_RETURNED: usize = 500;

/// A message between the two pages, relayed whole: the page that takes it checks it (`src/documentsWindow/link.ts`).
pub type Message = serde_json::Value;

/// One tab of the window, as the main window needs it: to send an open request where the document is, to watch its
/// file, and to know whether closing the window loses work.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTab {
    pub id: String,
    /// A file tab's wire path (none for an untitled document or a view).
    pub path: Option<String>,
    #[serde(default)]
    pub root: RootKind,
    /// It holds unsaved changes.
    pub unsaved: bool,
}

/// What the Documents window's channel carries.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DocumentsWindowEvent {
    /// Everything about where it is, whole, on every change.
    #[serde(rename_all = "camelCase")]
    State {
        /// The main window's open projects in tab order.
        projects: Vec<InboxProject>,
        /// The main window's active project.
        active: Option<String>,
        /// The panel's tab ids per project.
        panel_tabs: BTreeMap<String, Vec<String>>,
        always_on_top: bool,
        reopen_at_start: bool,
        /// Grows each time the user asks to close the window while it holds unsaved documents.
        close_asked: u64,
        /// Its terminal pane, as last set (TASK-000100).
        terminal: DocumentsTerminal,
    },
    /// A message from the main window.
    #[serde(rename_all = "camelCase")]
    Message { project_id: String, body: Message },
    /// Hand the unsaved documents of these projects back (`documents_window_returned` with `seq`).
    #[serde(rename_all = "camelCase")]
    Return { seq: u64, project_ids: Vec<String> },
}

/// What the main window's Documents-window channel (`documents_window_main_listen`) carries.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DocumentsMainEvent {
    /// The window's tabs of a project now (whole; none: it holds none).
    #[serde(rename_all = "camelCase")]
    Tabs {
        project_id: String,
        tabs: Vec<WindowTab>,
    },
    /// A message from the window.
    #[serde(rename_all = "camelCase")]
    Message { project_id: String, body: Message },
}

/// The Documents window's shared state. Tauri-free apart from the channels, so it is unit-tested
/// (`tests/documents_window.rs`).
#[derive(Default)]
pub struct DocumentsWindowHub {
    inner: Mutex<HubInner>,
}

#[derive(Default)]
struct HubInner {
    projects: Vec<InboxProject>,
    active: Option<String>,
    panel_tabs: BTreeMap<String, Vec<String>>,
    window_tabs: BTreeMap<String, Vec<WindowTab>>,
    always_on_top: bool,
    reopen_at_start: bool,
    close_asked: u64,
    terminal: DocumentsTerminal,
    listener: Option<Channel<DocumentsWindowEvent>>,
    main: Option<Channel<DocumentsMainEvent>>,
    queued: Vec<(String, Message)>,
    returns: HashMap<u64, mpsc::Sender<Vec<Message>>>,
    return_seq: u64,
    started: bool,
    open_at_start: bool,
    /// The page's user confirmed ending the commands running in its terminals (TASK-000117): the next close request
    /// does not ask about them again (its shells end with the window).
    jobs_confirmed: bool,
}

impl HubInner {
    fn state(&self) -> DocumentsWindowEvent {
        DocumentsWindowEvent::State {
            projects: self.projects.clone(),
            active: self.active.clone(),
            panel_tabs: self.panel_tabs.clone(),
            always_on_top: self.always_on_top,
            reopen_at_start: self.reopen_at_start,
            close_asked: self.close_asked,
            terminal: self.terminal,
        }
    }

    /// Sends `event` to the window; false (and the channel dropped) when it does not listen.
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

    /// The window's tabs are gone (its page reloads or it closed): the main window is told, per project.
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
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The main window's open projects and its active one (an active id that is not among them counts as none). The
    /// tab lists of projects no longer open are dropped.
    pub fn sync(&self, projects: Vec<InboxProject>, active: Option<String>) {
        let mut inner = self.lock();
        inner.active = active.filter(|a| projects.iter().any(|p| p.id == *a));
        inner
            .panel_tabs
            .retain(|id, _| projects.iter().any(|p| p.id == *id));
        inner
            .window_tabs
            .retain(|id, _| projects.iter().any(|p| p.id == *id));
        inner.projects = projects;
        inner.send_state();
    }

    /// The window's title: the active project's name, else [`TITLE`].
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

    /// Its terminal pane as loaded (sent with the state) or as its page set it (TASK-000100).
    pub fn set_terminal(&self, terminal: DocumentsTerminal, send: bool) {
        let mut inner = self.lock();
        inner.terminal = terminal.normalized();
        if send {
            inner.send_state();
        }
    }

    /// The window's two options as loaded or set.
    pub fn set_options(&self, always_on_top: bool, reopen_at_start: bool) {
        let mut inner = self.lock();
        inner.always_on_top = always_on_top;
        inner.reopen_at_start = reopen_at_start;
        inner.send_state();
    }

    /// Asks for the window: open it now, or once Kodare has started.
    pub fn request_open(&self) -> OpenNow {
        let mut inner = self.lock();
        if inner.started {
            OpenNow::Now
        } else {
            inner.open_at_start = true;
            OpenNow::AtStart
        }
    }

    /// Kodare has started (`setup`); true when a request arrived before (the window is to open now).
    pub fn start(&self) -> bool {
        let mut inner = self.lock();
        inner.started = true;
        std::mem::take(&mut inner.open_at_start)
    }

    /// The window's page listens: it gets the state at once, then the messages kept for it (a later call replaces the
    /// channel).
    pub fn listen(&self, channel: Channel<DocumentsWindowEvent>) {
        let mut inner = self.lock();
        inner.listener = Some(channel);
        inner.send_state();
        for (project_id, body) in std::mem::take(&mut inner.queued) {
            inner.send(DocumentsWindowEvent::Message { project_id, body });
        }
    }

    /// The window's page is (re)loading or the window closed: its channel and its tabs are gone, and a hand-back it
    /// was asked for ends with nothing.
    pub fn page_loading(&self) {
        let mut inner = self.lock();
        inner.listener = None;
        inner.drop_window_tabs();
        inner.returns.clear();
        inner.jobs_confirmed = false;
    }

    /// A message from the main window for the window's page: sent now, or kept until it listens (at most
    /// [`MAX_QUEUED`], the oldest dropped). Refused for a project that is not open.
    pub fn send_to_window(&self, project_id: String, body: Message) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.projects.iter().any(|p| p.id == project_id) {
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
                inner.queued.remove(0);
            }
            inner.queued.push((project_id, body));
        }
        Ok(())
    }

    /// The panel's tab ids of a project now (whole), for the window.
    pub fn set_panel_tabs(&self, project_id: String, mut ids: Vec<String>) {
        let mut inner = self.lock();
        if !inner.projects.iter().any(|p| p.id == project_id) {
            return;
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
        inner.send_state();
    }

    /// The window's tabs of a project now (whole), for the main window. Only open projects.
    pub fn set_window_tabs(&self, project_id: String, mut tabs: Vec<WindowTab>) {
        let mut inner = self.lock();
        if !inner.projects.iter().any(|p| p.id == project_id) {
            return;
        }
        tabs.truncate(MAX_TABS);
        if tabs.is_empty() {
            inner.window_tabs.remove(&project_id);
        } else {
            inner.window_tabs.insert(project_id.clone(), tabs.clone());
        }
        inner.send_main(DocumentsMainEvent::Tabs { project_id, tabs });
    }

    /// The window's tabs of a project as last reported.
    pub fn window_tabs(&self, project_id: &str) -> Vec<WindowTab> {
        self.lock()
            .window_tabs
            .get(project_id)
            .cloned()
            .unwrap_or_default()
    }

    /// A message from the window for the main window; refused for a project that is not open, or when the main
    /// window does not listen.
    pub fn send_to_main(&self, project_id: String, body: Message) -> AppResult<()> {
        let mut inner = self.lock();
        if !inner.projects.iter().any(|p| p.id == project_id) {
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

    /// The main window listens; it gets the window's tabs of every project at once (a later call replaces the
    /// channel).
    pub fn listen_main(&self, channel: Channel<DocumentsMainEvent>) {
        let mut inner = self.lock();
        inner.main = Some(channel);
        let tabs: Vec<_> = inner
            .window_tabs
            .iter()
            .map(|(id, tabs)| (id.clone(), tabs.clone()))
            .collect();
        for (project_id, tabs) in tabs {
            inner.send_main(DocumentsMainEvent::Tabs { project_id, tabs });
        }
    }

    /// The main window's page is (re)loading: its channel is gone, and with it the panel's tab lists.
    pub fn main_loading(&self) {
        let mut inner = self.lock();
        inner.main = None;
        inner.panel_tabs.clear();
        inner.send_state();
    }

    /// The user asks to close the window: true when it may close now; false when it holds unsaved documents or a
    /// command runs in one of its terminals (`busy`, TASK-000117) and its page was asked to confirm (it closes again
    /// with `documents_window_close` once the documents are saved or discarded and the commands ended or their end
    /// confirmed). A page that does not listen cannot ask: the window closes.
    pub fn close_requested(&self, busy: bool) -> bool {
        let mut inner = self.lock();
        // Confirmed once, for this close only (taken also when nothing runs any more).
        let confirmed = std::mem::take(&mut inner.jobs_confirmed);
        let busy = busy && !confirmed;
        let unsaved = inner.window_tabs.values().flatten().any(|t| t.unsaved);
        if !(unsaved || busy) || inner.listener.is_none() {
            return true;
        }
        inner.close_asked += 1;
        inner.send_state();
        false
    }

    /// The page's user confirmed ending the commands running in the window's terminals (Close anyway, TASK-000117):
    /// the next close request closes without asking about them.
    pub fn confirm_jobs(&self) {
        self.lock().jobs_confirmed = true;
    }

    /// Asks the window to hand back its unsaved documents of `project_ids`: None when it holds none (or does not
    /// listen), else the receiver of what it hands back (`finish_return`).
    pub fn begin_return(&self, project_ids: &[String]) -> Option<mpsc::Receiver<Vec<Message>>> {
        let mut inner = self.lock();
        let holds = project_ids.iter().any(|id| {
            inner
                .window_tabs
                .get(id)
                .is_some_and(|tabs| tabs.iter().any(|t| t.unsaved))
        });
        if !holds || inner.listener.is_none() {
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

    /// The window's answer to hand-back `seq`: the documents it handed back (at most [`MAX_RETURNED`]).
    pub fn finish_return(&self, seq: u64, mut docs: Vec<Message>) {
        docs.truncate(MAX_RETURNED);
        if let Some(tx) = self.lock().returns.remove(&seq) {
            let _ = tx.send(docs);
        }
    }
}

/// Whether a command line asks for the Documents window (`--documents`, before a `--`).
pub fn wants_documents_window<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .take_while(|a| *a != "--")
        .any(|a| a == "--documents")
}

fn report(what: &str, r: tauri::Result<()>) {
    if let Err(e) = r {
        crate::diag_warn!(
            "documents-window",
            "kodare: could not {what} the Documents window: {e}"
        );
    }
}

fn save<R: Runtime>(app: &AppHandle<R>) {
    let saved =
        crate::paths::ensure_config_dir().and_then(|dir| app.state::<AppStateStore>().save(&dir));
    if let Err(e) = saved {
        crate::diag_warn!(
            "documents-window",
            "kodare: could not save the Documents window's state: {e}"
        );
    }
}

/// Opens the Documents window (or brings it to the front; `focus` false only shows it, so an Explorer click keeps the
/// keyboard in the Explorer). Created hidden, placed, then shown (F-M0-18).
pub fn open<R: Runtime>(app: &AppHandle<R>, focus: bool) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(DOCUMENTS_WINDOW) {
        if window.is_minimized().unwrap_or(false) {
            report("unminimize", window.unminimize());
        }
        report("show", window.show());
        if focus {
            report("focus", window.set_focus());
        }
        return Ok(());
    }
    let store = app.state::<AppStateStore>();
    let saved = store.documents_window().unwrap_or_default();
    // T-THEME-c: built in the effective theme (canvas, GTK theme, `<html data-theme>` before the page paints).
    let theme = crate::appearance::current(app);
    let title = app.state::<DocumentsWindowHub>().title();
    let window =
        WebviewWindowBuilder::new(app, DOCUMENTS_WINDOW, WebviewUrl::App(DOCUMENTS_URL.into()))
            .title(title)
            .inner_size(saved.width, saved.height)
            .min_inner_size(DOCUMENTS_MIN.0, DOCUMENTS_MIN.1)
            .resizable(true)
            .visible(false)
            .always_on_top(saved.always_on_top)
            .background_color(theme.canvas())
            .theme(Some(theme.native()))
            .initialization_script(theme.init_script())
            .build()
            .map_err(|e| AppError::Io(format!("could not open the Documents window: {e}")))?;
    crate::inbox::place_and_show(app, &window, &saved, &report);
    // A crash of its page's web process reloads it (T-INV-16).
    crate::crash::watch_page(&window);
    store.update_documents_window(|s| s.open = true);
    save(app);
    Ok(())
}

/// The window's title follows the active project (called after each `inbox_sync`).
pub fn follow_title<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(DOCUMENTS_WINDOW) {
        let title = app.state::<DocumentsWindowHub>().title();
        report("retitle", window.set_title(&title));
    }
}

/// Records the window's geometry.
fn track<R: Runtime>(window: &Window<R>) {
    let measured = crate::inbox::measure(window);
    window
        .state::<AppStateStore>()
        .update_documents_window(|s| measured.apply(s));
}

/// Window events of the Documents window (called from [`crate::window::on_window_event`]).
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. } => track(window),
        // The user closed it (Kodare's own exit destroys it without this event): not open at the next start.
        // Unsaved documents or a command running in its terminal (TASK-000117): its page asks first and closes it
        // again once they are saved or discarded and the commands ended or their end was confirmed.
        WindowEvent::CloseRequested { api, .. } => {
            let busy = window
                .state::<crate::pty::manager::PtyManager>()
                .documents_busy();
            if !window.state::<DocumentsWindowHub>().close_requested(busy) {
                api.prevent_close();
                report("focus", window.set_focus());
                return;
            }
            track(window);
            window
                .state::<AppStateStore>()
                .update_documents_window(|s| s.open = false);
            save(window.app_handle());
        }
        WindowEvent::Destroyed => {
            // Its terminals end with it (TASK-000100): nothing keeps running out of reach.
            window
                .state::<crate::pty::manager::PtyManager>()
                .kill_documents();
            window.state::<DocumentsWindowHub>().page_loading();
            window.state::<crate::fs::watch::Watches>().side_gone();
            window
                .state::<crate::appearance::Appearance>()
                .page_loading(DOCUMENTS_WINDOW);
        }
        _ => {}
    }
}

/// At Kodare's exit (after `app.json` was written): closes the Documents window, keeping its "open" state.
pub fn close_at_exit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(DOCUMENTS_WINDOW) {
        report("close", window.destroy());
    }
}

/// At start (`setup`, after the main window is shown): opens the window when `--documents` asked for it, or when it
/// was open last time and "Open at start" is on.
pub fn at_start<R: Runtime>(app: &AppHandle<R>) {
    let hub = app.state::<DocumentsWindowHub>();
    let saved = app
        .state::<AppStateStore>()
        .documents_window()
        .unwrap_or_default();
    hub.set_options(saved.always_on_top, saved.reopen);
    let terminal = app
        .state::<AppStateStore>()
        .documents_terminal()
        .unwrap_or_default();
    hub.set_terminal(terminal, true);
    let requested = hub.start();
    if requested || (saved.open && saved.reopen) {
        if let Err(e) = open(app, requested) {
            crate::diag_warn!("documents-window", "kodare: {e}");
        }
    } else if saved.open {
        // Not reopened: it is closed now.
        app.state::<AppStateStore>()
            .update_documents_window(|s| s.open = false);
    }
}

// ---- Commands -----------------------------------------------------------------------------------------------------

/// Main window: opens the Documents window (or brings it to the front).
#[tauri::command(async)]
pub fn documents_window_open<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    open(&app, true)
}

/// Main window: a message for the window's page (an open request, a document moved there); the window opens if it is
/// not open, and comes to the front when `focus`.
#[tauri::command(async)]
pub fn documents_window_send<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
    body: Message,
    focus: bool,
) -> AppResult<()> {
    app.state::<DocumentsWindowHub>()
        .send_to_window(project_id, body)?;
    open(&app, focus)
}

/// Main window: the panel's tab ids of a project now (whole).
#[tauri::command]
pub fn documents_window_panel_tabs(
    hub: tauri::State<'_, DocumentsWindowHub>,
    project_id: String,
    ids: Vec<String>,
) {
    hub.set_panel_tabs(project_id, ids);
}

/// Main window: its receiver for the window's tabs and messages (the tabs sent at once).
#[tauri::command]
pub fn documents_window_main_listen(
    hub: tauri::State<'_, DocumentsWindowHub>,
    on_event: Channel<DocumentsMainEvent>,
) {
    hub.listen_main(on_event);
}

/// Main window, before closing projects or Kodare: the window's unsaved documents of `project_ids`, handed back (the
/// window closes their tabs). Empty when it holds none, or does not answer within [`RETURN_WAIT`].
#[tauri::command]
pub async fn documents_window_return(
    hub: tauri::State<'_, DocumentsWindowHub>,
    project_ids: Vec<String>,
) -> AppResult<Vec<Message>> {
    let Some(rx) = hub.begin_return(&project_ids) else {
        return Ok(Vec::new());
    };
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(RETURN_WAIT).unwrap_or_default())
        .await
        .map_err(|e| AppError::Io(e.to_string()))
}

/// Documents window: its receiver for its state, the main window's messages and hand-back requests (the state and any
/// kept messages sent at once).
#[tauri::command]
pub fn documents_window_listen(
    hub: tauri::State<'_, DocumentsWindowHub>,
    on_event: Channel<DocumentsWindowEvent>,
) {
    hub.listen(on_event);
}

/// Documents window: the file-change batches of the watcher (the main window's watch sets include its open files).
#[tauri::command]
pub fn documents_window_watch_listen(
    watches: tauri::State<'_, crate::fs::watch::Watches>,
    on_change: Channel<crate::fs::watch::WatchBatch>,
) {
    watches.listen_side(on_change);
}

/// Documents window: its tabs of a project now (whole).
#[tauri::command]
pub fn documents_window_tabs(
    hub: tauri::State<'_, DocumentsWindowHub>,
    project_id: String,
    tabs: Vec<WindowTab>,
) {
    hub.set_window_tabs(project_id, tabs);
}

/// Documents window: a message for the main window (a document moved to the panel, "show this tab there"); the main
/// window comes to the front when `focus`.
#[tauri::command]
pub fn documents_window_to_main<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
    body: Message,
    focus: bool,
) -> AppResult<()> {
    app.state::<DocumentsWindowHub>()
        .send_to_main(project_id, body)?;
    if focus {
        if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
            report("focus the main window beside", main.set_focus());
        }
    }
    Ok(())
}

/// Documents window: its answer to hand-back `seq`.
#[tauri::command]
pub fn documents_window_returned(
    hub: tauri::State<'_, DocumentsWindowHub>,
    seq: u64,
    docs: Vec<Message>,
) {
    hub.finish_return(seq, docs);
}

/// Documents window: its options — keep it above other windows, open it at start when it was open — applied and
/// saved.
#[tauri::command(async)]
pub fn documents_window_options_set<R: Runtime>(
    app: AppHandle<R>,
    always_on_top: bool,
    reopen_at_start: bool,
) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(DOCUMENTS_WINDOW) {
        window
            .set_always_on_top(always_on_top)
            .map_err(|e| AppError::Io(format!("could not keep the window on top: {e}")))?;
    }
    app.state::<AppStateStore>().update_documents_window(|s| {
        s.always_on_top = always_on_top;
        s.reopen = reopen_at_start;
    });
    app.state::<DocumentsWindowHub>()
        .set_options(always_on_top, reopen_at_start);
    save(&app);
    Ok(())
}

/// Documents window: its terminal pane shown or not, and its share of the window's height (TASK-000100); kept in
/// `app.json`.
#[tauri::command(async)]
pub fn documents_window_terminal_set<R: Runtime>(
    app: AppHandle<R>,
    visible: bool,
    split: f64,
) -> AppResult<()> {
    let terminal = DocumentsTerminal { visible, split }.normalized();
    app.state::<DocumentsWindowHub>()
        .set_terminal(terminal, false);
    app.state::<AppStateStore>()
        .set_documents_terminal(terminal);
    save(&app);
    Ok(())
}

/// Documents window: closes it (Kodare goes on); with unsaved documents its page asked first. `jobs_confirmed`: the
/// user confirmed ending the commands running in its terminals (TASK-000117): its shells end with it.
#[tauri::command(async)]
pub fn documents_window_close<R: Runtime>(app: AppHandle<R>, jobs_confirmed: bool) {
    if jobs_confirmed {
        app.state::<DocumentsWindowHub>().confirm_jobs();
    }
    if let Some(window) = app.get_webview_window(DOCUMENTS_WINDOW) {
        report("close", window.close());
    }
}
