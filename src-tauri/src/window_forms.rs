//! What is half-written in the Decision Inbox and Tasks windows (answers, task changes, comments).
//! Their pages keep it as drafts ([`crate::drafts`]), each page under keys of its own, so that none
//! writes over or deletes another's.
//! - Only the main window takes such drafts over: when the page that wrote them ends, and at the
//!   next start. Until then [`crate::drafts::drafts_list`] leaves them out.
//! - Before Kodare or a project closes, the main window asks for them to be written
//!   ([`side_windows_keep`]). A page that does not answer in time has kept nothing: its text is asked
//!   about.

use std::collections::{BTreeMap, HashMap};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::sync::lock;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::inbox::{InboxHub, INBOX_WINDOW};
use crate::main_window::MainWindowEvent;
use crate::tasks_window::{TasksWindowHub, TASKS_WINDOW};

/// Per window; more are ignored.
pub const MAX_HELD: usize = 200;
/// Within [`crate::window::SESSION_END_DEADLINE`], so that a logout still counts what is lost.
const KEEP_WAIT: Duration = Duration::from_secs(2);

/// A project's half-written text in one page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormDraft {
    pub project_id: String,
    /// Of its draft, whether or not it is written yet.
    pub key: String,
    /// The page may go: it is written as it is now, or nothing that a close asks about.
    pub settled: bool,
}

/// "Write what you hold of this project", once per `seq`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepAsk {
    pub seq: u64,
    pub project_id: String,
    /// The user gave up what was asked about: only the rest is written.
    pub discard: bool,
}

/// By window label.
#[derive(Default)]
pub struct WindowForms {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    held: BTreeMap<String, Vec<FormDraft>>,
    seq: u64,
    asked: HashMap<u64, (String, mpsc::Sender<bool>)>,
}

impl WindowForms {
    /// Whole, on every change.
    pub fn report(&self, window: &str, mut drafts: Vec<FormDraft>) {
        drafts.truncate(MAX_HELD);
        lock(&self.inner).held.insert(window.to_owned(), drafts);
    }

    /// Whether closing it now could lose text.
    pub fn unsettled(&self, window: &str) -> bool {
        let inner = lock(&self.inner);
        let held = inner.held.get(window);
        held.is_some_and(|drafts| drafts.iter().any(|d| !d.settled))
    }

    /// The keys of the drafts of living pages.
    pub fn held(&self, project_id: &str) -> Vec<String> {
        lock(&self.inner)
            .held
            .values()
            .flatten()
            .filter(|d| d.project_id == project_id)
            .map(|d| d.key.clone())
            .collect()
    }

    /// What it leaves; nobody waits for its answers any more.
    pub fn page_gone(&self, window: &str) -> Vec<FormDraft> {
        let mut inner = lock(&self.inner);
        inner.asked.retain(|_, (label, _)| label != window);
        inner.held.remove(window).unwrap_or_default()
    }

    /// None when it holds nothing of the project.
    pub fn ask(
        &self,
        window: &str,
        project_id: &str,
        discard: bool,
    ) -> Option<(KeepAsk, mpsc::Receiver<bool>)> {
        let mut inner = lock(&self.inner);
        let held = inner.held.get(window)?;
        if !held.iter().any(|d| d.project_id == project_id) {
            return None;
        }
        inner.seq += 1;
        let seq = inner.seq;
        let (tx, rx) = mpsc::channel();
        inner.asked.insert(seq, (window.to_owned(), tx));
        let project_id = project_id.to_owned();
        Some((
            KeepAsk {
                seq,
                project_id,
                discard,
            },
            rx,
        ))
    }

    pub fn answer(&self, window: &str, seq: u64, kept: bool) {
        let mut inner = lock(&self.inner);
        if inner.asked.get(&seq).is_some_and(|(w, _)| w == window) {
            if let Some((_, tx)) = inner.asked.remove(&seq) {
                let _ = tx.send(kept);
            }
        }
    }

    fn give_up(&self, seq: u64) {
        lock(&self.inner).asked.remove(&seq);
    }
}

/// Its page ended, is loaded again or the window closed. Call before its hub forgets what the page
/// held: the main window names what is lost from that.
pub fn page_gone(app: &AppHandle, window: &str) {
    let drafts = app.state::<WindowForms>().page_gone(window);
    if !drafts.is_empty() {
        app.state::<InboxHub>()
            .send_to_main(MainWindowEvent::FormsLeft {
                window: window.to_owned(),
                drafts,
            });
    }
}

/// The calling window's, whole, on every change.
#[tauri::command]
pub fn side_window_forms(
    webview: tauri::Webview,
    forms: tauri::State<'_, WindowForms>,
    drafts: Vec<FormDraft>,
) {
    forms.report(webview.label(), drafts);
}

/// The answer to [`KeepAsk`] `seq`.
#[tauri::command]
pub fn side_window_kept(
    webview: tauri::Webview,
    forms: tauri::State<'_, WindowForms>,
    seq: u64,
    kept: bool,
) {
    forms.answer(webview.label(), seq, kept);
}

/// The windows that have written what they hold of the project, or only what a close does not ask
/// about when `discard`.
#[tauri::command]
pub async fn side_windows_keep(
    app: AppHandle,
    project_id: String,
    discard: bool,
) -> AppResult<Vec<String>> {
    let forms = app.state::<WindowForms>();
    let mut waiting = Vec::new();
    for window in [INBOX_WINDOW, TASKS_WINDOW] {
        let Some((ask, kept)) = forms.ask(window, &project_id, discard) else {
            continue;
        };
        let seq = ask.seq;
        let sent = if window == INBOX_WINDOW {
            app.state::<InboxHub>().ask_keep(ask)
        } else {
            app.state::<TasksWindowHub>().ask_keep(ask)
        };
        if sent {
            waiting.push((window, seq, kept));
        } else {
            forms.give_up(seq);
        }
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let forms = handle.state::<WindowForms>();
        let until = Instant::now() + KEEP_WAIT;
        waiting
            .into_iter()
            .filter_map(|(window, seq, kept)| {
                let left = until.saturating_duration_since(Instant::now());
                let kept = kept.recv_timeout(left).unwrap_or(false);
                forms.give_up(seq);
                kept.then(|| window.to_owned())
            })
            .collect()
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))
}

/// `documents.keepDrafts` as the main window has it: these windows read no settings.
#[tauri::command]
pub fn side_windows_keep_drafts(
    inbox: tauri::State<'_, InboxHub>,
    tasks: tauri::State<'_, TasksWindowHub>,
    on: bool,
) {
    inbox.set_keep_drafts(on);
    tasks.set_keep_drafts(on);
}
