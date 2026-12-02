//! A desktop notification for a new pending decision while no Kodare window has the focus (D-187 as approved, T-M7-07).
//!
//! The frontend decides *which* decisions are new (`state/decisionNotices.ts`: one per decision that becomes pending
//! after the project's baseline, none at start-up) and asks here; this module decides *whether* — only when neither the
//! main window nor the Decision Inbox window is focused — and sends it through the desktop's notification service
//! ([`crate::platform::notify`]: `org.freedesktop.Notifications`, no sound, the desktop's do-not-disturb applies).
//! Clicking it (the `default` action, where the service supports actions) brings the main window to the front and
//! opens the decision (`InboxMainEvent::OpenDecision` over the main window's channel).
//!
//! Decision text is untrusted: the summary carries only the ID, and the body is plain text with `&`, `<` and `>`
//! escaped (services may read a body as markup), control characters dropped and lengths capped.
//!
//! The same service tells that Claude Code asks or waits for the user (T-INV-19, DEC-000014 `claude_waiting`): opt-in
//! (`claude.notifyWaiting`, checked by the frontend, which also sends one per waiting episode at most), only while no
//! Kodare window has the focus, and at most one per project every [`CLAUDE_GAP`] here too. A click brings the main
//! window to the front with that project active (`InboxMainEvent::ShowProject`).
//!
//! Decision notifications are capped (T-INV-59, F-M7-08): at most [`DECISION_BURST`] within [`DECISION_WINDOW`]; the
//! next one within that minute becomes one summary notification ("Several decisions need your decision", a click
//! opens the Decision Inbox window), and later ones stay quiet until a whole window has passed since the summary. The
//! in-app notices are not capped here (the notice area bounds its own stack).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::error::{AppError, AppResult};
use crate::inbox::{is_decision_id, InboxHub, InboxMainEvent, INBOX_WINDOW};
use crate::platform::notify::Notifier;
use crate::window::MAIN_WINDOW;

/// What the frontend asks to be shown.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNote {
    pub project_id: String,
    pub decision_id: String,
    pub title: Option<String>,
    pub blocking: bool,
    /// The project's name when it is not the active one ("in <project>").
    pub project: Option<String>,
}

/// How many notifications are remembered for their click (older ones open nothing).
const REMEMBERED: usize = 100;

/// At most this many decision notifications within [`DECISION_WINDOW`] (T-INV-59); the next one is the summary.
pub const DECISION_BURST: usize = 3;
/// The window of [`DECISION_BURST`], and how long the summary holds back further decision notifications.
pub const DECISION_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

/// What a decision notification asked for at some moment becomes (T-INV-59).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecisionDue {
    /// Its own notification.
    One,
    /// The one summary notification of this burst.
    Summary,
    /// Nothing: folded into the summary already sent.
    Quiet,
}

/// The summary notification's fixed words.
pub const BURST_SUMMARY: &str = "Several decisions need your decision";

/// The summary notification's body: fixed words, no decision text.
pub fn burst_body() -> String {
    format!(
        "More than {DECISION_BURST} became pending within a minute. The Decision Inbox lists them all; no more \
         notifications for a minute."
    )
}

/// What the frontend asks to be shown when Claude Code starts asking or waiting for the user (T-INV-19).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeWaitingNote {
    pub project_id: String,
    /// The project's name.
    pub project: String,
    /// A question or permission dialog (true), or a finished turn (false).
    pub asking: bool,
}

/// The least time between two Claude notifications of one project.
pub const CLAUDE_GAP: std::time::Duration = std::time::Duration::from_secs(30);

/// "Claude Code is asking you" / "Claude Code is waiting for you": fixed words, the same as the project tab's marker.
pub fn claude_summary(note: &ClaudeWaitingNote) -> &'static str {
    if note.asking {
        "Claude Code is asking you"
    } else {
        "Claude Code is waiting for you"
    }
}

/// "in <project>" as plain text (control characters dropped, `&`, `<` and `>` escaped, capped), and what to do.
pub fn claude_body(note: &ClaudeWaitingNote) -> String {
    let name: String = note
        .project
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let name = name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let what = if note.asking {
        "It needs an answer in its terminal before it can go on."
    } else {
        "It finished and waits for your next prompt."
    };
    format!("in {name}\n{what}")
}

/// "DEC-000012 needs your decision" (blocking: "Blocking: …"). Only the checked ID goes into the summary.
pub fn summary(note: &DesktopNote) -> String {
    let base = format!("{} needs your decision", note.decision_id);
    if note.blocking {
        format!("Blocking: {base}")
    } else {
        base
    }
}

/// The title, then "in <project>" when named, as plain text: control characters dropped, `&`, `<` and `>` escaped
/// (a body may be read as markup), each part capped.
pub fn body(note: &DesktopNote) -> String {
    let clean = |s: &str, max: usize| -> String {
        let text: String = s.chars().filter(|c| !c.is_control()).take(max).collect();
        text.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let mut lines = Vec::new();
    if let Some(t) = note.title.as_deref().filter(|t| !t.trim().is_empty()) {
        lines.push(clean(t, 200));
    }
    if let Some(p) = note.project.as_deref().filter(|p| !p.trim().is_empty()) {
        lines.push(format!("in {}", clean(p, 80)));
    }
    if note.blocking {
        lines.push("Claude Code waits for it before it can go on.".into());
    }
    lines.join("\n")
}

/// The notifications sent and what a click on each opens; the connection to the desktop's notification service.
#[derive(Default)]
pub struct DesktopNotes {
    inner: Mutex<NotesInner>,
    notifier: Notifier,
}

#[derive(Default)]
struct NotesInner {
    sent: Arc<Mutex<Vec<(u32, String, String)>>>,
    /// Claude notifications (T-INV-19): the id and the project a click shows.
    projects: Vec<(u32, String)>,
    /// When each project's last Claude notification was sent.
    claude_last: HashMap<String, std::time::Instant>,
    /// When the decision notifications of the last [`DECISION_WINDOW`] were sent (T-INV-59).
    decision_sent: VecDeque<std::time::Instant>,
    /// When the summary of the current burst was sent.
    summary_at: Option<std::time::Instant>,
    /// Summary notifications: a click opens the Decision Inbox window.
    summaries: Vec<u32>,
}

impl DesktopNotes {
    /// What a click on notification `id` opens (project session id, decision ID), when it is one of Kodare's.
    pub fn target(&self, id: u32) -> Option<(String, String)> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let sent = inner.sent.lock().unwrap_or_else(|e| e.into_inner());
        sent.iter()
            .find(|(n, _, _)| *n == id)
            .map(|(_, p, d)| (p.clone(), d.clone()))
    }

    /// Remembers notification `id` for project `project_id`'s decision (at most [`REMEMBERED`]).
    pub fn remember(&self, id: u32, project_id: &str, decision_id: &str) {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut sent = inner.sent.lock().unwrap_or_else(|e| e.into_inner());
        sent.retain(|(n, _, _)| *n != id);
        sent.push((id, project_id.to_owned(), decision_id.to_owned()));
        let over = sent.len().saturating_sub(REMEMBERED);
        sent.drain(..over);
    }

    /// The project a click on Claude notification `id` shows (T-INV-19).
    pub fn project_target(&self, id: u32) -> Option<String> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner
            .projects
            .iter()
            .find(|(n, _)| *n == id)
            .map(|(_, p)| p.clone())
    }

    /// Remembers Claude notification `id` for project `project_id` (at most [`REMEMBERED`]).
    pub fn remember_project(&self, id: u32, project_id: &str) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.projects.retain(|(n, _)| *n != id);
        inner.projects.push((id, project_id.to_owned()));
        let over = inner.projects.len().saturating_sub(REMEMBERED);
        inner.projects.drain(..over);
    }

    /// Whether project `project_id` may get a Claude notification at `now` (none within [`CLAUDE_GAP`] before);
    /// true records it as sent.
    pub fn claude_due(&self, project_id: &str, now: std::time::Instant) -> bool {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner
            .claude_last
            .get(project_id)
            .is_some_and(|last| now.saturating_duration_since(*last) < CLAUDE_GAP)
        {
            return false;
        }
        inner.claude_last.insert(project_id.to_owned(), now);
        true
    }

    /// What a decision notification asked for at `now` becomes (T-INV-59): its own while fewer than
    /// [`DECISION_BURST`] were sent within [`DECISION_WINDOW`], else one summary, then nothing until a whole window
    /// has passed since the summary. Records what it allows as sent.
    pub fn decision_due(&self, now: std::time::Instant) -> DecisionDue {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let within = |t: &std::time::Instant| now.saturating_duration_since(*t) < DECISION_WINDOW;
        while inner.decision_sent.front().is_some_and(|t| !within(t)) {
            inner.decision_sent.pop_front();
        }
        if let Some(at) = inner.summary_at {
            if within(&at) {
                return DecisionDue::Quiet;
            }
            inner.summary_at = None;
        }
        if inner.decision_sent.len() < DECISION_BURST {
            inner.decision_sent.push_back(now);
            DecisionDue::One
        } else {
            inner.summary_at = Some(now);
            DecisionDue::Summary
        }
    }

    /// Whether a click on notification `id` opens the Decision Inbox window (a burst's summary).
    pub fn opens_inbox(&self, id: u32) -> bool {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.summaries.contains(&id)
    }

    /// Remembers summary notification `id` (at most [`REMEMBERED`]).
    pub fn remember_summary(&self, id: u32) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.summaries.retain(|n| *n != id);
        inner.summaries.push(id);
        let over = inner.summaries.len().saturating_sub(REMEMBERED);
        inner.summaries.drain(..over);
    }
}

/// Whether a Kodare window (the main window, the Inbox, Tasks or Documents window) has the focus.
fn kodare_focused<R: Runtime>(app: &AppHandle<R>) -> bool {
    [
        MAIN_WINDOW,
        INBOX_WINDOW,
        crate::tasks_window::TASKS_WINDOW,
        crate::documents_window::DOCUMENTS_WINDOW,
    ]
    .iter()
    .any(|label| {
        app.get_webview_window(label)
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    })
}

/// A click on notification `id`: what it opens, when it is one of Kodare's.
fn clicked<R: Runtime>(app: &AppHandle<R>, id: u32) {
    let notes = app.state::<DesktopNotes>();
    if let Some((project_id, decision_id)) = notes.target(id) {
        open_decision(app, project_id, decision_id);
    } else if let Some(project_id) = notes.project_target(id) {
        show_project(app, project_id);
    } else if notes.opens_inbox(id) {
        show_inbox(app);
    }
}

/// The main window to the front.
fn raise_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// A click on a Claude notification: the main window to the front, the project active there (T-INV-19).
fn show_project<R: Runtime>(app: &AppHandle<R>, project_id: String) {
    raise_main(app);
    app.state::<InboxHub>()
        .send_to_main(InboxMainEvent::ShowProject { project_id });
}

/// A click on a burst's summary: the Decision Inbox window (opened, or to the front) on the active project.
fn show_inbox<R: Runtime>(app: &AppHandle<R>) {
    app.state::<InboxHub>().request_decision(None, None, None);
    if let Err(e) = crate::inbox::open(app) {
        crate::diag_warn!(
            "notify",
            "kodare: could not open the Decision Inbox window: {e}"
        );
    }
}

/// A click: the main window to the front, the decision opened there.
fn open_decision<R: Runtime>(app: &AppHandle<R>, project_id: String, decision_id: String) {
    raise_main(app);
    app.state::<InboxHub>()
        .send_to_main(InboxMainEvent::OpenDecision {
            project_id,
            decision_id,
        });
}

/// Main window: a new pending decision (the in-app notice's rule decides which). Shown on the desktop only while no
/// Kodare window has the focus, and capped (T-INV-59): past [`DECISION_BURST`] within a minute, one summary instead;
/// true when a notification (its own or the summary) was sent.
#[tauri::command(async)]
pub fn decision_desktop_notify<R: Runtime>(
    app: AppHandle<R>,
    note: DesktopNote,
) -> AppResult<bool> {
    if !is_decision_id(&note.decision_id) {
        return Err(AppError::Invalid("not a decision ID".into()));
    }
    if kodare_focused(&app) {
        return Ok(false);
    }
    let notes = app.state::<DesktopNotes>();
    // No notification service (a minimal session) is an error; the in-app notice is still there.
    match notes.decision_due(std::time::Instant::now()) {
        DecisionDue::Quiet => Ok(false),
        DecisionDue::Summary => {
            let id = send(&app, BURST_SUMMARY, &burst_body())?;
            notes.remember_summary(id);
            Ok(true)
        }
        DecisionDue::One => {
            let id = send(&app, &summary(&note), &body(&note))?;
            notes.remember(id, &note.project_id, &note.decision_id);
            Ok(true)
        }
    }
}

/// Main window: Claude Code in project `note.project_id` started asking or waiting for the user (T-INV-19; the
/// frontend sends it only with `claude.notifyWaiting` on, once per waiting episode). Shown only while no Kodare window
/// has the focus, at most one per project every [`CLAUDE_GAP`]; true when it was sent.
#[tauri::command(async)]
pub fn claude_waiting_notify<R: Runtime>(
    app: AppHandle<R>,
    note: ClaudeWaitingNote,
) -> AppResult<bool> {
    if note.project_id.is_empty() || note.project_id.len() > 200 {
        return Err(AppError::Invalid("not a project id".into()));
    }
    if kodare_focused(&app) {
        return Ok(false);
    }
    if !app
        .state::<DesktopNotes>()
        .claude_due(&note.project_id, std::time::Instant::now())
    {
        return Ok(false);
    }
    let id = send(&app, claude_summary(&note), &claude_body(&note))?;
    app.state::<DesktopNotes>()
        .remember_project(id, &note.project_id);
    Ok(true)
}

/// Sends one notification; its id.
fn send<R: Runtime>(app: &AppHandle<R>, summary: &str, body: &str) -> AppResult<u32> {
    let handle = app.clone();
    let sent = app
        .state::<DesktopNotes>()
        .notifier
        .send(summary, body, move |id| clicked(&handle, id));
    sent.map_err(|e| {
        AppError::Unavailable(format!(
            "the desktop's notification service is not available: {e}"
        ))
    })
}
