//! Desktop notifications while the user is not at Kodare. The frontend decides what is new, this module whether and when
//! it is shown, and caps the number. A click opens what the notification is about.
//!
//! Decision text is untrusted: the summary carries only the ID, and the body is plain text, escaped (services may
//! read a body as markup) and capped.

use kodare_core::sync::lock;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use kodare_core::decisions::model::is_decision_id;
use kodare_core::decisions::status::Status;
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use crate::agent::AgentId;
use crate::error::{AppError, AppResult};
use crate::inbox::InboxHub;
use crate::main_window::MainWindowEvent;
use crate::platform::notify::Notifier;
use crate::pty::followers::waits::{self, Waiting};
use crate::terminals::Terminals;
use crate::window::{raise_main, MAIN_WINDOW};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNote {
    pub project_id: String,
    pub decision_id: String,
    pub title: Option<String>,
    pub blocking: bool,
    /// When it is not the active one.
    pub project: Option<String>,
}

/// With no key or click in any of Kodare's windows for this long, nobody is there, whatever has the focus.
const AWAY_MS: i64 = 2 * 60_000;

/// What has just begun is told at once when no window has the focus. What began before the user's eyes is told when they have
/// been gone for a while: not for a look at another window.
fn is_due(news: bool, focused: bool, quiet_ms: i64) -> bool {
    (news && !focused) || quiet_ms >= AWAY_MS
}

/// Notifications remembered for their click; older ones open nothing.
const REMEMBERED: usize = 100;

/// At most this many decision notifications within [`DECISION_WINDOW`]; the next one is the summary.
pub const DECISION_BURST: usize = 3;
/// Also how long the summary holds back further decision notifications.
pub const DECISION_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecisionDue {
    One,
    Summary,
    /// Folded into the summary already sent.
    Quiet,
}

pub const BURST_SUMMARY: &str = "Several decisions wait for you";

/// Fixed words, no decision text.
pub const BURST_BODY: &str = "The Decision Inbox lists them all.";

/// Between two Claude notifications of one project.
const CLAUDE_GAP: std::time::Duration = waits::GAP;

/// Only the checked ID goes into the summary.
pub fn summary(note: &DesktopNote) -> String {
    let base = format!("{} is open", note.decision_id);
    if note.blocking {
        format!("Blocking: {base}")
    } else {
        base
    }
}

/// Plain text, each part capped. `agent`: the one that works in the project.
pub fn body(note: &DesktopNote, agent: AgentId) -> String {
    let mut lines = Vec::new();
    if let Some(t) = note.title.as_deref().filter(|t| !t.trim().is_empty()) {
        lines.push(waits::plain(t, 200));
    }
    if let Some(p) = note.project.as_deref().filter(|p| !p.trim().is_empty()) {
        lines.push(format!("in {}", waits::plain(p, 80)));
    }
    if note.blocking {
        let agent = agent.name();
        lines.push(format!("{agent} waits for it before it can go on."));
    }
    lines.join("\n")
}

/// What a click on a notification opens. `project_id`: the session's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Opens {
    Decision {
        project_id: String,
        decision_id: String,
    },
    Project(String),
    /// The Decision Inbox window.
    Inbox,
    /// Kodare comes to the front, where the page tells the rest.
    Memory,
}

/// The notifications sent, and what a click on each opens.
#[derive(Default)]
pub struct DesktopNotes {
    inner: Mutex<NotesInner>,
    notifier: Notifier,
}

#[derive(Default)]
struct NotesInner {
    /// By the desktop's number for it.
    sent: Vec<(u32, Opens)>,
    claude_last: HashMap<String, std::time::Instant>,
    decision_sent: VecDeque<std::time::Instant>,
    summary_at: Option<std::time::Instant>,
    /// They came before the user's eyes.
    kept: Vec<DesktopNote>,
}

impl DesktopNotes {
    /// For [`Self::take_kept`].
    pub fn keep(&self, note: DesktopNote) {
        let kept = &mut lock(&self.inner).kept;
        kept.retain(|n| (&n.project_id, &n.decision_id) != (&note.project_id, &note.decision_id));
        kept.push(note);
    }

    fn has_kept(&self, project_id: &str) -> bool {
        let kept = &lock(&self.inner).kept;
        kept.iter().any(|n| n.project_id == project_id)
    }

    /// The project's, each once: those that `is_open`.
    fn take_kept(&self, project_id: &str, is_open: impl Fn(&str) -> bool) -> Vec<DesktopNote> {
        let kept = &mut lock(&self.inner).kept;
        let (of, others) = std::mem::take(kept)
            .into_iter()
            .partition(|n| n.project_id == project_id);
        *kept = others;
        let mut of: Vec<_> = of;
        of.retain(|n| is_open(&n.decision_id));
        of
    }

    /// None: not one of Kodare's.
    pub fn opens(&self, id: u32) -> Option<Opens> {
        let inner = lock(&self.inner);
        let sent = inner.sent.iter().find(|(n, _)| *n == id);
        sent.map(|(_, opens)| opens.clone())
    }

    /// The desktop may use a number again.
    pub fn remember(&self, id: u32, opens: Opens) {
        let sent = &mut lock(&self.inner).sent;
        sent.retain(|(n, _)| *n != id);
        sent.push((id, opens));
        let over = sent.len().saturating_sub(REMEMBERED);
        sent.drain(..over);
    }

    /// None within [`CLAUDE_GAP`]; true records it as sent.
    fn claude_due(&self, project_id: &str, now: std::time::Instant) -> bool {
        let mut inner = lock(&self.inner);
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

    /// One of its own up to [`DECISION_BURST`], then one summary, then nothing until a whole window has passed since
    /// the summary. Records what it allows as sent.
    pub fn decision_due(&self, now: std::time::Instant) -> DecisionDue {
        let mut inner = lock(&self.inner);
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
}

/// The main window, or the Inbox, Tasks or Documents window.
pub(crate) fn kodare_focused(app: &AppHandle) -> bool {
    let beside = crate::side_window::ALL.iter().map(|w| w.label);
    beside.chain([MAIN_WINDOW]).any(|label| {
        app.get_webview_window(label)
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    })
}

fn clicked(app: &AppHandle, id: u32) {
    match app.state::<DesktopNotes>().opens(id) {
        Some(Opens::Decision {
            project_id,
            decision_id,
        }) => open_decision(app, project_id, decision_id),
        Some(Opens::Project(project_id)) => show_project(app, project_id),
        Some(Opens::Inbox) => show_inbox(app),
        Some(Opens::Memory) => raise_main(app),
        None => {}
    }
}

fn show_project(app: &AppHandle, project_id: String) {
    raise_main(app);
    app.state::<InboxHub>()
        .send_to_main(MainWindowEvent::ShowProject { project_id });
}

fn show_inbox(app: &AppHandle) {
    app.state::<InboxHub>().request_decision(None, None, None);
    if let Err(e) = crate::inbox::WINDOW.open(app, true) {
        crate::diag_warn!(
            "notify",
            "kodare: could not open the Decision Inbox window: {e}"
        );
    }
}

fn open_decision(app: &AppHandle, project_id: String, decision_id: String) {
    raise_main(app);
    app.state::<InboxHub>()
        .send_to_main(MainWindowEvent::OpenDecision {
            project_id,
            decision_id,
        });
}

pub(crate) fn is_away(app: &AppHandle, news: bool) -> bool {
    let quiet = app.state::<crate::keep_going::UserAt>().quiet_ms();
    // Asks the window's thread, so only when it decides.
    is_due(news, news && kodare_focused(app), quiet)
}

/// The decisions that came before the user's eyes, once they have been gone for a while.
pub(crate) fn tell_kept(app: &AppHandle, project_id: &str) {
    let notes = app.state::<DesktopNotes>();
    if !notes.has_kept(project_id) || !is_away(app, false) {
        return;
    }
    let decisions = app.state::<crate::decisions::Decisions>();
    let Ok(summary) = decisions.core().summary(project_id) else {
        return;
    };
    let is_open = |id: &str| {
        let mut entries = summary.entries.iter();
        entries.any(|e| e.id == id && e.status == Status::Pending)
    };
    for note in notes.take_kept(project_id, is_open) {
        if let Err(e) = send_decision(app, note) {
            crate::diag_warn!("notify", "kodare: {e}");
        }
    }
}

pub(crate) fn forget_kept(app: &AppHandle, project_id: &str) {
    app.state::<DesktopNotes>().take_kept(project_id, |_| false);
}

/// True when a notification (its own or the summary) was sent. Not now: kept for [`tell_kept`].
#[tauri::command(async)]
pub fn decision_desktop_notify(app: AppHandle, note: DesktopNote) -> AppResult<bool> {
    if !is_decision_id(&note.decision_id) {
        return Err(AppError::Invalid("not a decision ID".into()));
    }
    if !is_away(&app, true) {
        app.state::<DesktopNotes>().keep(note);
        return Ok(false);
    }
    send_decision(&app, note)
}

fn send_decision(app: &AppHandle, note: DesktopNote) -> AppResult<bool> {
    let notes = app.state::<DesktopNotes>();
    // No notification service (a minimal session) is an error; the in-app notice is still there.
    match notes.decision_due(std::time::Instant::now()) {
        DecisionDue::Quiet => Ok(false),
        DecisionDue::Summary => {
            let id = send(app, BURST_SUMMARY, BURST_BODY)?;
            notes.remember(id, Opens::Inbox);
            Ok(true)
        }
        DecisionDue::One => {
            let agent = app.state::<Terminals>().agent_in(&note.project_id);
            let text = body(&note, agent.unwrap_or_default());
            let id = send(app, &summary(&note), &text)?;
            let opens = Opens::Decision {
                project_id: note.project_id,
                decision_id: note.decision_id,
            };
            notes.remember(id, opens);
            Ok(true)
        }
    }
}

/// The caller asks [`is_away`]. False: too soon after the project's last.
pub(crate) fn claude_waits(app: &AppHandle, id: &str, name: &str, what: Waiting) -> bool {
    let notes = app.state::<DesktopNotes>();
    if !notes.claude_due(id, std::time::Instant::now()) {
        return false;
    }
    let agent = app.state::<Terminals>().agent_in(id).unwrap_or_default();
    let (summary, body) = waits::notice(what, agent, name);
    match send(app, &summary, &body) {
        Ok(sent) => notes.remember(sent, Opens::Project(id.to_owned())),
        Err(e) => crate::diag_warn!("notify", "kodare: {e}"),
    }
    true
}

/// The caller sees to it that no Kodare window has the focus, and says it once.
pub(crate) fn memory_notify(app: &AppHandle, body: &str) -> AppResult<()> {
    let id = send(app, "The memory is almost full", body)?;
    app.state::<DesktopNotes>().remember(id, Opens::Memory);
    Ok(())
}

/// Returns its id.
fn send(app: &AppHandle, summary: &str, body: &str) -> AppResult<u32> {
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
