//! A desktop notification for a new pending decision while no Kodare window has the focus (D-187 as approved, T-M7-07).
//!
//! The frontend decides *which* decisions are new (`state/decisionNotices.ts`: one per decision that becomes pending
//! after the project's baseline, none at start-up) and asks here; this module decides *whether* — only when neither the
//! main window nor the Decision Inbox window is focused — and sends it through the freedesktop notification service
//! (`org.freedesktop.Notifications` on the session bus, with `zbus`, already a dependency: no plugin, no new crate).
//! The desktop's own do-not-disturb applies (the service decides what it shows); no sound is asked for
//! (`suppress-sound`). Clicking it (the `default` action, where the service supports actions) brings the main window to
//! the front and opens the decision (`InboxMainEvent::OpenDecision` over the main window's channel).
//!
//! Decision text is untrusted: the summary carries only the ID, and the body is plain text with `&`, `<` and `>`
//! escaped (services may read a body as markup), control characters dropped and lengths capped.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::error::{AppError, AppResult};
use crate::inbox::{is_decision_id, InboxHub, InboxMainEvent, INBOX_WINDOW};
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

type Hints<'a> = HashMap<&'a str, zbus::zvariant::Value<'a>>;

/// The arguments of `Notify(app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout)`.
pub fn notify_args<'a>(
    summary: &'a str,
    body: &'a str,
) -> (
    &'a str,
    u32,
    &'a str,
    &'a str,
    &'a str,
    Vec<&'a str>,
    Hints<'a>,
    i32,
) {
    let mut hints: Hints<'a> = HashMap::new();
    hints.insert("suppress-sound", true.into());
    hints.insert("desktop-entry", "kodare".into());
    hints.insert("category", "im.received".into());
    (
        "Kodare",
        0,
        "kodare",
        summary,
        body,
        vec!["default", "Open"],
        hints,
        -1,
    )
}

/// The notifications sent and what a click on each opens; one session-bus connection with its signal listener.
#[derive(Default)]
pub struct DesktopNotes {
    inner: Mutex<NotesInner>,
}

#[derive(Default)]
struct NotesInner {
    bus: Option<zbus::blocking::Connection>,
    sent: Arc<Mutex<Vec<(u32, String, String)>>>,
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
}

/// Whether a Kodare window (the main window or the Inbox window) has the focus.
fn kodare_focused<R: Runtime>(app: &AppHandle<R>) -> bool {
    [MAIN_WINDOW, INBOX_WINDOW].iter().any(|label| {
        app.get_webview_window(label)
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    })
}

/// The session bus, connected once; the listener for clicks starts with it.
fn bus<R: Runtime>(app: &AppHandle<R>) -> zbus::Result<zbus::blocking::Connection> {
    let notes = app.state::<DesktopNotes>();
    let mut inner = notes.inner.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(bus) = &inner.bus {
        return Ok(bus.clone());
    }
    let bus = zbus::blocking::Connection::session()?;
    let proxy = zbus::blocking::Proxy::new(
        &bus,
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
    )?;
    let clicks = proxy.receive_signal("ActionInvoked")?;
    let handle = app.clone();
    std::thread::Builder::new()
        .name("kodare-notify".into())
        .spawn(move || {
            for message in clicks {
                let Ok((id, action)) = message.body().deserialize::<(u32, String)>() else {
                    continue;
                };
                if action != "default" {
                    continue;
                }
                if let Some((project_id, decision_id)) = handle.state::<DesktopNotes>().target(id) {
                    open_decision(&handle, project_id, decision_id);
                }
            }
        })
        .map_err(|e| zbus::Error::Failure(e.to_string()))?;
    inner.bus = Some(bus.clone());
    Ok(bus)
}

/// A click: the main window to the front, the decision opened there.
fn open_decision<R: Runtime>(app: &AppHandle<R>, project_id: String, decision_id: String) {
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    app.state::<InboxHub>()
        .send_to_main(InboxMainEvent::OpenDecision {
            project_id,
            decision_id,
        });
}

/// Main window: a new pending decision (the in-app notice's rule decides which). Shown on the desktop only while no
/// Kodare window has the focus; true when it was sent.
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
    let (summary, body) = (summary(&note), body(&note));
    let sent = bus(&app).and_then(|bus| {
        bus.call_method(
            Some("org.freedesktop.Notifications"),
            "/org/freedesktop/Notifications",
            Some("org.freedesktop.Notifications"),
            "Notify",
            &notify_args(&summary, &body),
        )?
        .body()
        .deserialize::<u32>()
    });
    match sent {
        Ok(id) => {
            app.state::<DesktopNotes>()
                .remember(id, &note.project_id, &note.decision_id);
            Ok(true)
        }
        // No notification service (a minimal session): the in-app notice is still there.
        Err(e) => Err(AppError::Unavailable(format!(
            "the desktop's notification service is not available: {e}"
        ))),
    }
}
