//! Tauri commands for terminals. Output and the exit travel over one [`Channel`] per session, so the exit cannot
//! overtake output: raw bytes, then a JSON `{ "exit": … }` message.

use std::path::PathBuf;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use super::claude_input::state::Typed;
use super::claude_input::typing::{Given, Kind};
use super::hooks::ClaudeStatus;
use super::interrupted::Choice;
use super::manager::{Foreground, MemoryKill, Role};
use super::session::{ExitInfo, SessionEvent};
pub use super::{manager::SpawnResult, relative_to, start::*};
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;
use crate::terminals::Terminals;
use kodare_core::platform::os::Canonical;
use kodare_core::{paths, settings};

/// The screen of a running terminal, for a page that did not see it: the next message, raw bytes, draws it in a terminal
/// of this size (0: as the page's is).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenMessage {
    pub screen: ScreenSize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenSize {
    pub cols: usize,
    pub rows: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ExitMessage {
    pub exit: ExitInfo,
}

/// [`start`]; in a folder Kodare does not know it is refused until the user answers in the pane. `install`: the user
/// chose Claude Code in "Choose AI tool".
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn pty_spawn(
    registry: State<'_, Registry>,
    manager: State<'_, Terminals>,
    gate: State<'_, crate::terminal_gate::TerminalGate>,
    id: String,
    role: Role,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    install: Option<bool>,
    prompt: Option<String>,
    choice: Option<Choice>,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<SpawnResult> {
    let root = registry.root(&id)?;
    let project = Project {
        id: &id,
        root: &root.canonical().map_err(|e| AppError::io_at(&root, e))?,
        uuid: &registry.project_id(&id)?,
    };
    let chosen = settings::agent_of(paths::config_dir().as_deref(), project.root);
    let sessions = super::interrupted::folder(crate::xdg::state_dir().as_deref());
    let offered_in = manager.agent_in(&id);
    let agent = agent_for(chosen, choice, offered_in, sessions.as_deref(), project);
    let ask = Ask {
        role,
        agent,
        cwd,
        size: (cols, rows),
        install: install == Some(true),
        prompt,
        choice,
    };
    let app = App {
        worklog: &|root, uuid, start| crate::worklog::resume_prompt(agent, root, uuid, start),
        environment: None,
        open: &|| registry.root(&id).is_ok(),
    };
    manager.start(&gate, project, ask, app, channel_sink(on_output))
}

/// Gives a page that was loaded again the terminal that runs already: its screen and what follows over `on_output`. None
/// when there is none. The answer is `pty_spawn`'s then, as far as it still holds.
#[tauri::command(async)]
pub fn pty_attach(
    manager: State<'_, Terminals>,
    id: String,
    role: Role,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<Option<SpawnResult>> {
    manager.attach(&id, role, channel_sink(on_output))
}

/// A session's events onto its page's channel: raw bytes for output, `{ screen }` before those of a screen, `{ exit }`
/// last.
pub(super) fn channel_sink(
    on_output: Channel<InvokeResponseBody>,
) -> impl Fn(SessionEvent) + Send + 'static {
    move |event: SessionEvent| {
        // A failed send means the page is gone; the terminal goes on without it.
        let raw = |bytes| drop(on_output.send(InvokeResponseBody::Raw(bytes)));
        let json = |message: serde_json::Result<String>| {
            if let Ok(text) = message {
                drop(on_output.send(InvokeResponseBody::Json(text)));
            }
        };
        match event {
            SessionEvent::Output(bytes) => raw(bytes),
            SessionEvent::Screen {
                columns: cols,
                rows,
                bytes,
            } => {
                json(serde_json::to_string(&ScreenMessage {
                    screen: ScreenSize { cols, rows },
                }));
                raw(bytes);
            }
            SessionEvent::Exit(exit) => json(serde_json::to_string(&ExitMessage { exit })),
        }
    }
}

// `pty_write`, `pty_write_binary` and `pty_resize` run on the main thread, in the order they arrive: keystrokes and a
// drag's last size are never reordered. They do not block: a bounded queue, and one ioctl.

/// The frontend sends larger pastes in pieces.
pub const MAX_WRITE_BYTES: usize = 1024 * 1024;

pub fn check_size(len: usize) -> AppResult<()> {
    if len > MAX_WRITE_BYTES {
        return Err(AppError::Invalid(format!(
            "terminal input of {len} bytes is larger than {MAX_WRITE_BYTES} bytes per write"
        )));
    }
    Ok(())
}

#[tauri::command]
pub fn pty_write(manager: State<'_, Terminals>, session_id: String, data: String) -> AppResult<()> {
    check_size(data.len())?;
    manager.write(&session_id, data.as_bytes())
}

/// Input that is not valid UTF-8 (xterm's binary mouse reports).
#[tauri::command]
pub fn pty_write_binary(
    manager: State<'_, Terminals>,
    session_id: String,
    data: Vec<u8>,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write(&session_id, &data)
}

/// Gives the Claude Code there one line of Kodare's, through its hooks or typed, and answers when it has it or why it
/// cannot. It can take as long as a turn, so it has a thread of its own. `name`: for [`pty_call_off`].
#[tauri::command]
pub async fn pty_give(
    app: tauri::AppHandle,
    session_id: String,
    name: String,
    line: String,
    kind: Kind,
) -> AppResult<Given> {
    crate::proc::blocking_result(move || {
        let terminals = tauri::Manager::state::<Terminals>(&app);
        terminals.give(&session_id, &name, &line, kind)
    })
    .await
}

/// The line is not wanted any more: asked again until [`pty_give`] has answered, which may be that Claude Code has it.
#[tauri::command(async)]
pub fn pty_call_off(manager: State<'_, Terminals>, name: String) -> AppResult<()> {
    manager.call_off(&name)
}

#[tauri::command]
pub fn pty_resize(
    manager: State<'_, Terminals>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    manager.resize(&session_id, cols, rows)
}

#[tauri::command(async)]
pub fn pty_kill(manager: State<'_, Terminals>, session_id: String) -> AppResult<()> {
    manager.kill(&session_id)
}

/// The frontend has written `bytes` more of a session's output.
#[tauri::command]
pub fn pty_ack(manager: State<'_, Terminals>, session_id: String, bytes: u64) -> AppResult<()> {
    manager.ack(&session_id, bytes)
}

/// The page has cleared the terminal.
#[tauri::command(async)]
pub fn pty_clear(manager: State<'_, Terminals>, session_id: String) -> AppResult<()> {
    manager.clear(&session_id)
}

/// The pages told when the kernel ends a program in a terminal for lack of memory.
pub type MemoryKills = std::sync::Arc<crate::listeners::Listeners<MemoryKill>>;

#[tauri::command]
pub fn terminal_memory_listen(
    webview: tauri::Webview,
    kills: State<'_, MemoryKills>,
    on_kill: Channel<MemoryKill>,
) {
    kills.listen(webview.label(), on_kill);
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatus {
    pub session_id: String,
    pub foreground: Foreground,
    /// Relative to the project root, to be recorded; `None` when unknown or outside it.
    pub cwd: Option<String>,
    /// Wherever it is (absolute), for the pane's header.
    pub dir: Option<String>,
    /// From its hooks, when Kodare started it with them.
    pub claude: Option<ClaudeStatus>,
    /// Of a terminal for Claude Code: what was typed there.
    pub typed: Option<Typed>,
}

pub const MAX_STATUS_SESSIONS: usize = 256;

/// Many terminals in one call. Unknown or ended sessions are left out.
#[tauri::command(async)]
pub fn pty_status(
    registry: State<'_, Registry>,
    manager: State<'_, Terminals>,
    session_ids: Vec<String>,
) -> AppResult<Vec<SessionStatus>> {
    statuses(&registry, &manager, session_ids)
}

fn statuses(
    registry: &Registry,
    manager: &Terminals,
    session_ids: Vec<String>,
) -> AppResult<Vec<SessionStatus>> {
    if session_ids.len() > MAX_STATUS_SESSIONS {
        return Err(AppError::Invalid(format!(
            "at most {MAX_STATUS_SESSIONS} terminals per status request"
        )));
    }
    let mut roots: std::collections::HashMap<String, Option<PathBuf>> = Default::default();
    let mut out = Vec::with_capacity(session_ids.len());
    for status in manager.statuses(&session_ids)? {
        let root = roots
            .entry(status.project.clone())
            .or_insert_with(|| {
                let root = registry.root(&status.project).ok();
                root.and_then(|r| r.canonical().ok())
            })
            .clone();
        let (cwd, dir) = status_dirs(root.as_deref(), status.dir);
        out.push(SessionStatus {
            session_id: status.session,
            foreground: status.foreground,
            cwd,
            dir,
            claude: status.claude,
            typed: status.typed,
        });
    }
    Ok(out)
}

/// Relative to the project root; `None` when unknown or outside it.
#[tauri::command(async)]
pub fn pty_cwd(
    registry: State<'_, Registry>,
    manager: State<'_, Terminals>,
    id: String,
    session_id: String,
) -> AppResult<Option<String>> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    // A deleted directory reads as "<path> (deleted)".
    Ok(manager
        .cwd(&session_id)?
        // On Windows any program's output can name it: one outside the project is not looked at.
        .and_then(|dir| relative_to(&root, &dir).filter(|_| dir.is_dir())))
}
