//! "Open in terminal" (AC-M3-37, REQ-EXP-17, D-039): types `cd -- '<absolute folder>'` + Enter into the project's
//! lower (Personal) terminal — only when its shell is idle, and never for a path the terminal would interpret before
//! the shell sees the quotes (control characters: a folder named `x\x03touch pwned\r` would otherwise run a command).
//! The upper terminal is never used: it normally runs Claude Code.
//!
//! Quoting is POSIX (`'…'`, `'` as `'\''`), which sh, bash, dash, ksh, mksh, zsh and fish all read the same way as
//! long as the path has no backslash (fish treats `\'` and `\\` inside single quotes as escapes): paths with a
//! backslash are refused, and other shells (tcsh, nushell, …) are not typed into at all (F-T-M3-06-01). Before the
//! command, Ctrl+E Ctrl+U clear whatever is on the command line (a half-typed command, a reverse search), so the `cd`
//! is never appended to it (F-T-M3-06-02); a line editor in vi command mode is a documented limitation (D-039).

use std::path::Path;

use tauri::State;

use super::manager::{Foreground, PtyManager, Role};
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_in_root, shown};
use crate::fs::relpath;
use crate::project::registry::Registry;

/// Ctrl+E (end of line) then Ctrl+U (kill to the start): an empty command line in emacs and vi-insert modes of bash,
/// zsh, ksh and fish.
pub const CLEAR_LINE: &str = "\x05\x15";

/// Shells whose quoting `cd_command` matches.
pub const SHELLS: &[&str] = &["sh", "bash", "dash", "ksh", "mksh", "zsh", "fish"];

/// The bytes typed for `dir` (absolute): `cd -- '<dir>'` + CR, with `'` written as `'\''`. Refused: not UTF-8, or any
/// C0 control, DEL or C1 control character.
pub fn cd_command(dir: &Path) -> AppResult<String> {
    let text = dir.to_str().ok_or_else(|| {
        AppError::Invalid(format!(
            "{} is not valid UTF-8; nothing was typed",
            dir.display()
        ))
    })?;
    if text.chars().any(|c| c.is_control()) {
        return Err(AppError::Invalid(
            "the folder's path contains a control character; nothing was typed".into(),
        ));
    }
    if text.contains('\\') {
        return Err(AppError::Invalid(
            "the folder's path contains a backslash, which shells quote differently; nothing was typed".into(),
        ));
    }
    Ok(format!(
        "{CLEAR_LINE}cd -- '{}'\r",
        text.replace('\'', "'\\''")
    ))
}

/// Types the `cd` for directory `rel` of `root` into project `project`'s lower terminal, if its shell is idle.
pub fn cd_in_terminal(
    manager: &PtyManager,
    root: &Path,
    project: &str,
    rel: &Path,
) -> AppResult<()> {
    let dir = resolve_in_root(root, rel)?;
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(shown(rel)));
    }
    let command = cd_command(&dir)?;
    let session = manager
        .session_of(project, Role::Personal)
        .ok_or_else(|| AppError::Unavailable("the Personal terminal is not running".into()))?;
    let shell = manager.program(&session)?;
    if !SHELLS.contains(&shell.as_str()) {
        return Err(AppError::Unavailable(format!(
            "Open in terminal supports sh, bash, ksh, zsh and fish, not {shell}; nothing was typed"
        )));
    }
    match manager.foreground(&session)? {
        Foreground::Shell => manager.write(&session, command.as_bytes()),
        Foreground::Exited => Err(AppError::Unavailable(
            "the Personal terminal has ended".into(),
        )),
        _ => Err(AppError::Unavailable(
            "the Personal terminal is busy with a command; nothing was typed".into(),
        )),
    }
}

/// Opens folder `path` (relative, guarded) in the project's lower terminal.
#[tauri::command(async)]
pub fn terminal_cd(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    id: String,
    path: String,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    cd_in_terminal(&manager, &root, &id, &relpath::decode(&path)?)
}
