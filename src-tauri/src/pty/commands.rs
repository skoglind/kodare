//! Tauri commands for terminals (T-M2-03). Output and the exit travel over one [`Channel`] per session, so the exit
//! can never overtake output: raw bytes for output, a JSON `{ "exit": … }` message last. No event-listen permission
//! is needed.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use super::claude;
use super::hooks::{hook_command, ClaudeStatus, HookFiles};
use super::manager::{Foreground, PtyManager, Role};
use super::session::{passwd_shell, ExitInfo, SessionEvent, SpawnSpec};
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;

/// Result of `pty_spawn`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResult {
    pub session_id: String,
    /// The directory the shell started in, relative to the project root (`"."` for the root).
    pub cwd: String,
    /// Set when the requested directory could not be used and the root was used instead (AC-M2-25).
    pub notice: Option<String>,
}

/// The last message on a session's channel.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ExitMessage {
    pub exit: ExitInfo,
}

/// The directory a terminal starts in: `requested` (relative to `root`, from `project.json`, untrusted) when it is
/// an existing directory inside the root, else the root with a notice. `root` must be canonical.
pub fn start_dir(root: &Path, requested: Option<&str>) -> (PathBuf, Option<String>) {
    let Some(rel) = requested.filter(|r| !r.is_empty() && *r != ".") else {
        return (root.to_path_buf(), None);
    };
    let fallback = |why: &str| {
        (
            root.to_path_buf(),
            Some(format!(
                "The terminal's last directory {rel} {why}; it starts in the project root."
            )),
        )
    };
    let path = Path::new(rel);
    if rel.contains('\0')
        || path.is_absolute()
        || path.components().any(|c| c == Component::ParentDir)
    {
        return fallback("is not inside the project");
    }
    match root.join(path).canonicalize() {
        Ok(dir) if !dir.starts_with(root) => fallback("is not inside the project"),
        Ok(dir) if dir.is_dir() => (dir, None),
        Ok(_) => fallback("is not a directory"),
        Err(_) => fallback("no longer exists"),
    }
}

/// `dir` relative to `root` (`"."` for the root), or `None` when it is outside.
pub fn relative_to(root: &Path, dir: &Path) -> Option<String> {
    let rel = dir.strip_prefix(root).ok()?;
    Some(if rel.as_os_str().is_empty() {
        ".".into()
    } else {
        rel.to_string_lossy().into_owned()
    })
}

/// What a new session runs, from the global settings: the shell (`terminal.shell`, else the login shell — project
/// settings cannot set it) and, for the upper terminal only, Claude Code first (REQ-TERM-17/-18). Pure apart from the
/// passwd lookup, so the role wiring is unit-tested (F-M2-T-03).
pub fn spec_for(
    role: Role,
    settings: &crate::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
) -> (SpawnSpec, Option<String>) {
    spec_with_prompt(role, settings, dir, cols, rows, None)
}

/// [`spec_for`] with a first prompt for Claude Code (the worklog resume line, REQ-WLOG-03).
pub fn spec_with_prompt(
    role: Role,
    settings: &crate::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
) -> (SpawnSpec, Option<String>) {
    let (spec, notice, _) = spec_with_hooks(role, settings, dir, cols, rows, prompt, None);
    (spec, notice)
}

/// [`spec_with_prompt`] with Kodare's hooks for Claude Code (T-HOOK-02); the flag says whether Claude Code starts
/// with them.
pub fn spec_with_hooks(
    role: Role,
    settings: &crate::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
    hooks: Option<claude::Hooks<'_>>,
) -> (SpawnSpec, Option<String>, bool) {
    let shell = settings
        .terminal
        .shell
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(passwd_shell);
    let (mut spec, notice, hooked) = claude::session_spec_with_hooks(
        &settings.claude,
        role == Role::Claude,
        shell,
        dir,
        cols,
        rows,
        prompt,
        hooks,
    );
    // The prompt (F14-09, D-106): settings text without anything the shell expands (checked when read, and again
    // here); empty leaves the shell's own.
    let prompt = &settings.terminal.prompt;
    if !prompt.is_empty() && crate::settings::prompt_problem(prompt).is_none() {
        spec.env.push(("PS1".into(), prompt.into()));
    }
    (spec, notice, hooked)
}

/// The variable naming the project's AI workspace for `kodare-decision` (T-DEC-02, D-169).
pub const ENV_AIWS: &str = "KODARE_AIWS";

/// What a terminal gets for `kodare-decision` (T-DEC-02, D-169), on top of its other environment: `KODARE_AIWS=<the
/// AI workspace>` when it is usable (`aiws`: state `ok`; an inherited value is removed otherwise, so a Kodare started
/// from another Kodare's terminal never passes on the wrong folder), and the directory of Kodare's own executable
/// first on `PATH` (`exe_dir`, `path`: the inherited one), so the command resolves to the binary next to the running
/// Kodare — also inside an AppImage and from the local install. Returns (set, remove).
pub fn decision_env(
    aiws: Option<&Path>,
    exe_dir: Option<&Path>,
    path: Option<std::ffi::OsString>,
) -> (
    Vec<(std::ffi::OsString, std::ffi::OsString)>,
    Vec<std::ffi::OsString>,
) {
    let mut set = Vec::new();
    let mut remove = Vec::new();
    match aiws {
        Some(dir) => set.push((ENV_AIWS.into(), dir.as_os_str().to_owned())),
        None => remove.push(ENV_AIWS.into()),
    }
    let inherited: Vec<PathBuf> = path
        .as_deref()
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    if let Some(dir) = exe_dir.filter(|d| d.is_absolute()) {
        if inherited.first().map(PathBuf::as_path) != Some(dir) {
            let joined = std::iter::once(dir.to_path_buf())
                .chain(inherited.into_iter().filter(|p| p != dir))
                .collect::<Vec<_>>();
            // A directory with ':' in its name cannot be on PATH; the inherited PATH stays.
            if let Ok(value) = std::env::join_paths(joined) {
                set.push(("PATH".into(), value));
            }
        }
    }
    (set, remove)
}

/// [`decision_env`] for the project at `root` (canonical): its AI workspace as the resolver sees it now, and this
/// process's executable and `PATH`.
fn decision_env_for(
    root: &Path,
    project_id: &uuid::Uuid,
) -> (
    Vec<(std::ffi::OsString, std::ffi::OsString)>,
    Vec<std::ffi::OsString>,
) {
    let ctx = crate::aiws::context(root, project_id);
    let aiws = ctx
        .base
        .filter(|_| ctx.status.state == crate::aiws::resolve::State::Ok)
        .map(|b| b.root.join(b.rel));
    let exe = std::env::current_exe().ok();
    decision_env(
        aiws.as_deref(),
        exe.as_deref().and_then(Path::parent),
        std::env::var_os("PATH"),
    )
}

/// Settings are read for every new session; their notices are passed on (repeated per spawn, but the UI shows a
/// notice only once — F-M2-A-03). The Claude terminal gets Kodare's hooks (T-HOOK-02) when its runtime settings file
/// could be written; they are dropped (the file removed) when Claude Code is not started.
fn session_spec(
    role: Role,
    (root, project_id): (&Path, &uuid::Uuid),
    dir: PathBuf,
    cols: u16,
    rows: u16,
    session_id: &str,
) -> (SpawnSpec, Option<String>, Option<HookFiles>) {
    let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), None);
    // The worklog resume line (REQ-WLOG-03) through the AI workspace's resolver and write gate (T-M5-06, H9); why
    // there is none is said with the other notices.
    let resume = if role == Role::Claude {
        crate::worklog::resume_prompt(root, project_id)
    } else {
        crate::worklog::Resume::default()
    };
    let hooks = (role == Role::Claude)
        .then(|| {
            let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
            let exe = std::env::current_exe().ok()?;
            HookFiles::prepare(runtime.as_deref(), session_id, &hook_command(&exe))
        })
        .flatten();
    let (mut spec, notice, hooked) = spec_with_hooks(
        role,
        &loaded.settings,
        dir,
        cols,
        rows,
        resume.prompt.as_deref(),
        hooks.as_ref().map(|h| claude::Hooks {
            settings: h.settings_path(),
            pty_id: session_id,
        }),
    );
    let (set, remove) = decision_env_for(root, project_id);
    spec.env.extend(set);
    spec.env_remove.extend(remove);
    let notices: Vec<String> = loaded
        .notices
        .into_iter()
        .chain(resume.notice)
        .chain(notice)
        .collect();
    (
        spec,
        (!notices.is_empty()).then(|| notices.join(" ")),
        hooks.filter(|_| hooked),
    )
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn pty_spawn(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    id: String,
    role: Role,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<SpawnResult> {
    let root = registry.root(&id)?;
    let root = root.canonicalize().map_err(|e| AppError::io_at(&root, e))?;
    let project_id = registry.project_id(&id)?;
    let (dir, dir_notice) = start_dir(&root, cwd.as_deref());
    let session_id = uuid::Uuid::new_v4().to_string();
    let (spec, claude_notice, hooks) = session_spec(
        role,
        (&root, &project_id),
        dir.clone(),
        cols,
        rows,
        &session_id,
    );
    let notice = match (dir_notice, claude_notice) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (a, b) => a.or(b),
    };
    let sink = move |event: SessionEvent| {
        // A failed send means the page is gone; the session ends with the project or the next spawn.
        let _ = match event {
            SessionEvent::Output(bytes) => on_output.send(InvokeResponseBody::Raw(bytes)),
            SessionEvent::Exit(exit) => match serde_json::to_string(&ExitMessage { exit }) {
                Ok(json) => on_output.send(InvokeResponseBody::Json(json)),
                Err(_) => Ok(()),
            },
        };
    };
    let session_id = manager.spawn_with(session_id, &id, role, spec, sink, hooks)?;
    // The project may have been closed while the shell started (F-T-M2-02-03).
    if registry.root(&id).is_err() {
        let _ = manager.kill(&session_id);
        return Err(AppError::UnknownProject);
    }
    Ok(SpawnResult {
        session_id,
        cwd: relative_to(&root, &dir).unwrap_or_else(|| ".".into()),
        notice,
    })
}

// `pty_write`, `pty_write_binary` and `pty_resize` are synchronous commands: they run on the main thread in the order
// they arrive, so keystrokes and the last resize of a drag are never reordered (F-T-M2-03-01). They do not block:
// writes go to the session's bounded input queue, resizing is one ioctl.

/// Largest input accepted in one write; the frontend sends larger pastes in pieces (F-T-M2-08-06).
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
pub fn pty_write(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write(&session_id, data.as_bytes())
}

/// Input that is not valid UTF-8 (xterm's binary mouse reports).
#[tauri::command]
pub fn pty_write_binary(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: Vec<u8>,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write(&session_id, &data)
}

/// Kodare's own input into a Claude Code terminal (the save-status line, the Claude widget's slash commands, their
/// Enter): written only while Claude Code is the foreground program, checked atomically with the write (S-A2). The
/// user's own keystrokes use `pty_write`. Synchronous like `pty_write`, so it stays in order with the keystrokes.
#[tauri::command]
pub fn pty_write_claude(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write_if_claude(&session_id, data.as_bytes())
}

#[tauri::command]
pub fn pty_resize(
    manager: State<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    manager.resize(&session_id, cols, rows)
}

#[tauri::command(async)]
pub fn pty_kill(manager: State<'_, PtyManager>, session_id: String) -> AppResult<()> {
    manager.kill(&session_id)
}

#[tauri::command(async)]
pub fn pty_busy(manager: State<'_, PtyManager>, session_id: String) -> AppResult<bool> {
    manager.busy(&session_id)
}

/// The frontend has written `bytes` more of a session's output (flow control, AC-M2-11).
#[tauri::command]
pub fn pty_ack(manager: State<'_, PtyManager>, session_id: String, bytes: u64) -> AppResult<()> {
    manager.ack(&session_id, bytes)
}

/// Status of one terminal for the frontend's single poller (F-M2-A-02).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatus {
    pub session_id: String,
    pub foreground: Foreground,
    /// The shell's directory relative to the project root; `None` when unknown or outside the root.
    pub cwd: Option<String>,
    /// Claude Code's state from its hooks (T-HOOK-02), in a Claude terminal Kodare started it in with them; `None`
    /// otherwise (the frontend then keeps its rules without hooks).
    pub claude: Option<ClaudeStatus>,
}

/// Most sessions one `pty_status` call reports on.
pub const MAX_STATUS_SESSIONS: usize = 256;

/// Foreground program and directory of many terminals in one call (one IPC round trip per tick for all projects).
/// Unknown or ended sessions are left out.
#[tauri::command(async)]
pub fn pty_status(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    session_ids: Vec<String>,
) -> AppResult<Vec<SessionStatus>> {
    if session_ids.len() > MAX_STATUS_SESSIONS {
        return Err(AppError::Invalid(format!(
            "at most {MAX_STATUS_SESSIONS} terminals per status request"
        )));
    }
    let mut roots: std::collections::HashMap<String, Option<PathBuf>> = Default::default();
    let mut out = Vec::with_capacity(session_ids.len());
    for session_id in session_ids {
        let (Ok(foreground), Ok(project)) = (
            manager.foreground(&session_id),
            manager.project_of(&session_id),
        ) else {
            continue;
        };
        let root = roots
            .entry(project.clone())
            .or_insert_with(|| {
                registry
                    .root(&project)
                    .ok()
                    .and_then(|r| r.canonicalize().ok())
            })
            .clone();
        let cwd = match (&root, manager.cwd(&session_id)) {
            (Some(root), Ok(Some(dir))) if dir.is_dir() => relative_to(root, &dir),
            _ => None,
        };
        let claude = manager.claude_status(&session_id).ok().flatten();
        out.push(SessionStatus {
            session_id,
            foreground,
            cwd,
            claude,
        });
    }
    Ok(out)
}

/// The shell's current directory relative to the project root, or `None` when unknown or outside the root (only
/// directories inside the project are recorded in `project.json`).
#[tauri::command(async)]
pub fn pty_cwd(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    id: String,
    session_id: String,
) -> AppResult<Option<String>> {
    let root = registry.root(&id)?;
    let root = root.canonicalize().map_err(|e| AppError::io_at(&root, e))?;
    // A deleted directory reads as "<path> (deleted)"; record only directories that exist.
    Ok(manager
        .cwd(&session_id)?
        .filter(|dir| dir.is_dir())
        .and_then(|dir| relative_to(&root, &dir)))
}
