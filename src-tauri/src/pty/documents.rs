//! The Documents window's terminal (TASK-000100, DEC-000049): one shell per project at the bottom of the Documents
//! window, following the folder of the open document.
//!
//! - **Its own session** ([`Slot::Documents`]): the same PTY machinery, settings, start-directory check and terminal
//!   gate as the main window's lower terminal (a plain shell, never Claude Code). The window's commands below reach
//!   only such sessions, so the main window's terminals stay out of its reach even with a session id (ADR-0001: its
//!   capability has no `pty_*` command).
//! - **Following the document** ([`documents_terminal_cd`], [`follow`]): `cd -- '<folder>'` is typed only while the
//!   shell is at its prompt — checked in the same call as the write — into a shell whose quoting [`command_for`]
//!   matches, for a folder the path guard resolved inside the project. A running command is never interrupted: the
//!   answer [`Follow::Busy`] lets the page offer the folder as a suggestion instead. The page holds back by itself
//!   while the user has typed something not yet sent (its unsent-input proxy), since the `cd` clears the line first.
//! - **Ending:** closing the window or reloading its page ends its shells ([`PtyManager::kill_documents`]); closing a
//!   project ends that project's, like its other terminals. A command running in one is asked about first
//!   (TASK-000117): the window's close is held while one runs ([`PtyManager::documents_busy`]) and its page asks as
//!   the main window does; the main window's close questions read these shells with [`pty_documents_status`].

use std::path::Path;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use super::cd::{command_for, supported};
use super::commands::{
    channel_sink, check_size, relative_to, session_spec, start_dir, statuses, SessionStatus,
    SpawnResult,
};
use super::manager::{Foreground, PtyManager, Role, Slot};
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_in_root, shown};
use crate::fs::relpath;
use crate::project::registry::Registry;
use kodare_core::platform::os::Canonical;

/// What following a document's folder did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Follow {
    /// The `cd` was typed at the idle prompt.
    Typed,
    /// The shell is in that folder already: nothing typed.
    Here,
    /// A command runs: nothing typed (the page offers the folder).
    Busy,
    /// The shell has exited: nothing typed.
    Ended,
}

/// `id` must be a terminal of the Documents window; any other session reads as unknown.
fn documents_session(manager: &PtyManager, id: &str) -> AppResult<()> {
    match manager.slot(id)? {
        Slot::Documents => Ok(()),
        Slot::Main(_) => Err(AppError::UnknownSession),
    }
}

/// Types the `cd` to folder `rel` of `root` into project `project`'s Documents-window terminal when its shell is idle
/// (see the module comment). Refused: a folder outside the root or not a directory, a path [`command_for`] refuses,
/// a shell whose quoting is not known, no such terminal.
pub fn follow(manager: &PtyManager, root: &Path, project: &str, rel: &Path) -> AppResult<Follow> {
    let dir = resolve_in_root(root, rel)?;
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(shown(rel)));
    }
    let session = manager
        .session_in(project, Slot::Documents)
        .ok_or_else(|| {
            AppError::Unavailable("the Documents window's terminal is not running".into())
        })?;
    let foreground = manager.foreground(&session)?;
    if foreground == Foreground::Exited {
        return Ok(Follow::Ended);
    }
    // Read now, not from the status cache: a `cd` the user typed a moment ago counts.
    if manager.cwd_now(&session)?.as_deref() == Some(dir.as_path()) {
        return Ok(Follow::Here);
    }
    if foreground != Foreground::Shell {
        return Ok(Follow::Busy);
    }
    // As before the shell is known, a path the POSIX line refuses is refused first (on Windows the shell decides).
    if !cfg!(windows) {
        super::cd::cd_command(&dir)?;
    }
    let shell = manager.program(&session)?;
    let command = command_for(&shell, &dir)?.ok_or_else(|| {
        AppError::Unavailable(format!(
            "the terminal follows the document in {}, not {shell}; nothing was typed",
            supported()
        ))
    })?;
    // Checked again right before the write: a command started since is never typed into.
    if manager.foreground(&session)? != Foreground::Shell {
        return Ok(Follow::Busy);
    }
    manager.write(&session, command.as_bytes())?;
    Ok(Follow::Typed)
}

/// Starts the Documents window's terminal of the open project `id` (replacing a running one) in `cwd` (relative to
/// the root; validated as for the main window's terminals: outside or missing → the root with a notice). Refused
/// behind the terminal gate (T-INV-11): the user answers it in the main window.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn documents_terminal_spawn(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    gate: State<'_, crate::terminal_gate::TerminalGate>,
    id: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<SpawnResult> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    let project_id = registry.project_id(&id)?;
    crate::terminal_gate::check(
        crate::paths::config_dir().as_deref(),
        &project_id,
        &root,
        &gate,
    )?;
    let (dir, dir_notice) = start_dir(&root, cwd.as_deref());
    // A plain shell, as the lower terminal's: no Claude Code, no hooks, no resume line.
    let (spec, settings_notice, _, _) = session_spec(
        Role::Personal,
        (&root, &project_id),
        dir.clone(),
        (cols, rows),
        "",
        false,
        None,
    );
    let notice = match (dir_notice, settings_notice) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (a, b) => a.or(b),
    };
    let session_id = manager.spawn_documents(&id, spec, channel_sink(on_output))?;
    // The project may have been closed while the shell started (F-T-M2-02-03).
    if registry.root(&id).is_err() {
        let _ = manager.kill(&session_id);
        return Err(AppError::UnknownProject);
    }
    Ok(SpawnResult {
        session_id,
        cwd: relative_to(&root, &dir).unwrap_or_else(|| ".".into()),
        notice,
        resume_withheld: None,
    })
}

// Write, binary write and resize are synchronous like `pty_write`: in order on the main thread.

/// The user's keystrokes into the Documents window's terminal.
#[tauri::command]
pub fn documents_terminal_write(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    check_size(data.len())?;
    documents_session(&manager, &session_id)?;
    manager.write(&session_id, data.as_bytes())
}

/// Input that is not valid UTF-8 (xterm's binary mouse reports).
#[tauri::command]
pub fn documents_terminal_write_binary(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: Vec<u8>,
) -> AppResult<()> {
    check_size(data.len())?;
    documents_session(&manager, &session_id)?;
    manager.write(&session_id, &data)
}

#[tauri::command]
pub fn documents_terminal_resize(
    manager: State<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    documents_session(&manager, &session_id)?;
    manager.resize(&session_id, cols, rows)
}

/// The page has written `bytes` more of the session's output (flow control, AC-M2-11).
#[tauri::command]
pub fn documents_terminal_ack(
    manager: State<'_, PtyManager>,
    session_id: String,
    bytes: u64,
) -> AppResult<()> {
    documents_session(&manager, &session_id)?;
    manager.ack(&session_id, bytes)
}

#[tauri::command(async)]
pub fn documents_terminal_kill(
    manager: State<'_, PtyManager>,
    session_id: String,
) -> AppResult<()> {
    documents_session(&manager, &session_id)?;
    manager.kill(&session_id)
}

/// Foreground program and directory of the Documents window's terminals (its status poller); other sessions are
/// left out like unknown ones.
#[tauri::command(async)]
pub fn documents_terminal_status(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    session_ids: Vec<String>,
) -> AppResult<Vec<SessionStatus>> {
    statuses(&registry, &manager, session_ids, Some(Slot::Documents))
}

/// One of the Documents window's terminals for the main window's close questions (TASK-000117): whose it is and what
/// runs in it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentsTerminalStatus {
    pub project_id: String,
    #[serde(flatten)]
    pub status: SessionStatus,
}

/// Main window: the status of the Documents window's terminals of the open projects `ids` (TASK-000117), so closing
/// a project or Kodare asks about a command running there as about one in its own terminals. Unknown projects and
/// ended sessions are left out.
#[tauri::command(async)]
pub fn pty_documents_status(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    ids: Vec<String>,
) -> AppResult<Vec<DocumentsTerminalStatus>> {
    documents_status(&registry, &manager, &ids)
}

/// [`pty_documents_status`]'s answer.
pub fn documents_status(
    registry: &Registry,
    manager: &PtyManager,
    ids: &[String],
) -> AppResult<Vec<DocumentsTerminalStatus>> {
    let sessions: Vec<(String, String)> = manager
        .documents_sessions()
        .into_iter()
        .filter(|(_, project)| ids.contains(project))
        .collect();
    let owners: std::collections::HashMap<String, String> = sessions.iter().cloned().collect();
    let list = statuses(
        registry,
        manager,
        sessions.into_iter().map(|(id, _)| id).collect(),
        Some(Slot::Documents),
    )?;
    Ok(list
        .into_iter()
        .filter_map(|status| {
            let project_id = owners.get(&status.session_id)?.clone();
            Some(DocumentsTerminalStatus { project_id, status })
        })
        .collect())
}

/// Follows a document: `cd` to folder `path` (relative, guarded) of project `id` in the Documents window's terminal,
/// only at an idle prompt ([`follow`]).
#[tauri::command(async)]
pub fn documents_terminal_cd(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    id: String,
    path: String,
) -> AppResult<Follow> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    follow(&manager, &root, &id, &relpath::decode(&path)?)
}
