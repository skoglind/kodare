//! Types `cd -- '<absolute folder>'` and Enter into the project's lower terminal ("Open in terminal"), only when its
//! shell is idle. The upper one normally runs Claude Code.
//!
//! A path the terminal would interpret before the shell sees the quotes is refused: a folder named `x\x03touch
//! pwned\r` would run a command. POSIX shells, zsh and fish read the quotes the same way unless the path has a
//! backslash, which fish takes for an escape: refused too. Other shells are not typed into. What is on the command
//! line is cleared first, so `cd` is never appended to it; a line editor in vi command mode is a known limit.
//!
//! PowerShell on Windows gets `Set-Location -LiteralPath '<dir>'` instead, whose quotes take backslashes.

use std::path::Path;

use tauri::State;

use super::manager::{Foreground, Role};
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_in_root, shown};
use crate::fs::relpath;
use crate::project::registry::Registry;
use crate::terminals::Terminals;

/// Ctrl+E, Ctrl+U: an empty command line in emacs and vi-insert modes of bash, zsh, ksh and fish.
pub const CLEAR_LINE: &str = "\x05\x15";

pub const SHELLS: &[&str] = &["sh", "bash", "dash", "ksh", "mksh", "zsh", "fish"];

/// By the file name without `.exe`, compared without case.
pub const POWERSHELLS: &[&str] = &["pwsh", "powershell"];

/// Ctrl+End, Ctrl+Home: the same in PSReadLine's Windows edit mode.
pub const PS_CLEAR_LINE: &str = "\x1b[1;5F\x1b[1;5H";

/// What is typed for `dir` (absolute) into PowerShell; refused as in [`cd_command`].
pub fn powershell_cd_command(dir: &Path) -> AppResult<String> {
    let text = typeable(dir)?;
    Ok(format!(
        "{PS_CLEAR_LINE}Set-Location -LiteralPath {}\r",
        super::shell::ps_quote(text)
    ))
}

/// `dir` as text that may be typed: UTF-8 with no C0, DEL or C1 control character.
fn typeable(dir: &Path) -> AppResult<&str> {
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
    Ok(text)
}

/// What is typed for `dir` (absolute). Refused: not UTF-8, or any C0 control, DEL or C1 control character.
pub fn cd_command(dir: &Path) -> AppResult<String> {
    let text = typeable(dir)?;
    if text.contains('\\') {
        return Err(AppError::Invalid(
            "the folder's path contains a backslash, which shells quote differently; nothing was typed".into(),
        ));
    }
    Ok(format!(
        "{CLEAR_LINE}cd -- {}\r",
        kodare_core::shell::quote(text)
    ))
}

/// Types the `cd` for directory `rel` of `root` into project `project`'s lower terminal, if its shell is idle.
pub fn cd_in_terminal(
    manager: &Terminals,
    root: &Path,
    project: &str,
    rel: &Path,
) -> AppResult<()> {
    let dir = resolve_in_root(root, rel)?;
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(shown(rel)));
    }
    let session = manager
        .session_of(project, Role::Personal)
        .ok_or_else(|| AppError::Unavailable("the Personal terminal is not running".into()))?;
    let shell = manager.program(&session)?;
    let command = command_for(&shell, &dir)?.ok_or_else(|| {
        AppError::Unavailable(format!(
            "Open in terminal supports {}, not {shell}; nothing was typed",
            supported()
        ))
    })?;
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Posix,
    PowerShell,
}

/// By its file name, whatever the operating system; None for a shell whose quoting is not known.
pub fn dialect_of(program: &str) -> Option<Dialect> {
    let lower = program.to_ascii_lowercase();
    let name = lower.strip_suffix(".exe").unwrap_or(&lower);
    if POWERSHELLS.contains(&name) {
        Some(Dialect::PowerShell)
    } else if SHELLS.contains(&name) {
        Some(Dialect::Posix)
    } else {
        None
    }
}

pub fn line_for(dialect: Dialect, dir: &Path) -> AppResult<String> {
    match dialect {
        Dialect::Posix => cd_command(dir),
        Dialect::PowerShell => powershell_cd_command(dir),
    }
}

/// The line typed into shell `program` for `dir`; None for a shell that is not typed into. PowerShell's clear-line keys
/// are PSReadLine's Windows edit mode, which is only its default on Windows: elsewhere PowerShell is not typed into.
pub fn command_for(program: &str, dir: &Path) -> AppResult<Option<String>> {
    match dialect_of(program) {
        Some(Dialect::PowerShell) if !cfg!(windows) => Ok(None),
        Some(d) => line_for(d, dir).map(Some),
        None => Ok(None),
    }
}

/// For a message.
pub fn supported() -> &'static str {
    if cfg!(windows) {
        "PowerShell, sh, bash, ksh, zsh and fish"
    } else {
        "sh, bash, ksh, zsh and fish"
    }
}

/// Opens folder `path` (relative, guarded) in the project's lower terminal.
#[tauri::command(async)]
pub fn terminal_cd(
    registry: State<'_, Registry>,
    manager: State<'_, Terminals>,
    id: String,
    path: String,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    cd_in_terminal(&manager, &root, &id, &relpath::decode(&path)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_dialect_quotes_and_refuses_its_own_way() {
        let ps = "\x1b[1;5F\x1b[1;5HSet-Location -LiteralPath";
        let posix = "\x05\x15cd --";
        for (dialect, dir, want) in [
            (Dialect::Posix, "/a b", Some(format!("{posix} '/a b'\r"))),
            (
                Dialect::Posix,
                "/it's",
                Some(format!("{posix} '/it'\\''s'\r")),
            ),
            (Dialect::Posix, "/a\\b", None),
            (Dialect::Posix, "/a\u{3}b", None),
            (Dialect::Posix, "/a\u{9b}b", None),
            (
                Dialect::PowerShell,
                "C:\\a b",
                Some(format!("{ps} 'C:\\a b'\r")),
            ),
            (
                Dialect::PowerShell,
                "C:\\it's",
                Some(format!("{ps} 'C:\\it''s'\r")),
            ),
            (
                Dialect::PowerShell,
                "C:\\a\u{2019}b",
                Some(format!("{ps} 'C:\\a\u{2019}\u{2019}b'\r")),
            ),
            (Dialect::PowerShell, "C:\\a\rb", None),
            (Dialect::PowerShell, "C:\\a\x1bb", None),
        ] {
            match (line_for(dialect, Path::new(dir)), want) {
                (Ok(line), Some(w)) => assert_eq!(line, w, "{dialect:?} {dir:?}"),
                (Err(e), None) => assert_eq!(e.kind(), "Invalid", "{dialect:?} {dir:?}"),
                (got, want) => panic!("{dialect:?} {dir:?}: {got:?} vs {want:?}"),
            }
        }
    }
}
