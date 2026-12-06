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
//!
//! Windows (TASK-000132): the shell is PowerShell (DEC-000056), and its paths have backslashes. For `pwsh.exe` and
//! `powershell.exe` the typed line is `Set-Location -LiteralPath '<dir>'` + Enter, quoted PowerShell's way (`'` and
//! the typographic single quotes doubled: [`super::claude::ps_quote`]); before it Ctrl+End Ctrl+Home (PSReadLine's
//! Windows edit mode, the default there: delete to the end, then to the start) clear the command line. Other shells
//! on Windows (Git Bash, cmd) get the POSIX line, which refuses a path with a backslash, so in practice nothing is
//! typed and the user is told why.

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

/// Windows (TASK-000132): PowerShell, by the shell's file name without `.exe` (compared without case).
pub const POWERSHELLS: &[&str] = &["pwsh", "powershell"];

/// Windows: Ctrl+End then Ctrl+Home as the console's key sequences — PSReadLine's ForwardDeleteInput and
/// BackwardDeleteInput in its Windows edit mode: an empty command line.
pub const PS_CLEAR_LINE: &str = "\x1b[1;5F\x1b[1;5H";

/// The bytes typed for `dir` (absolute) into PowerShell: `Set-Location -LiteralPath '<dir>'` + CR (no wildcards, `'`
/// doubled). Refused like [`cd_command`]: not UTF-8, or a control character.
pub fn powershell_cd_command(dir: &Path) -> AppResult<String> {
    let text = typeable(dir)?;
    Ok(format!(
        "{PS_CLEAR_LINE}Set-Location -LiteralPath {}\r",
        super::claude::ps_quote(text)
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

/// The bytes typed for `dir` (absolute): `cd -- '<dir>'` + CR, with `'` written as `'\''`. Refused: not UTF-8, or any
/// C0 control, DEL or C1 control character.
pub fn cd_command(dir: &Path) -> AppResult<String> {
    let text = typeable(dir)?;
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
    // A path the POSIX line refuses is refused before the terminal is looked at (on Windows the shell decides).
    if !cfg!(windows) {
        cd_command(&dir)?;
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

/// The shell's name as [`SHELLS`] and [`POWERSHELLS`] list it: its file name, on Windows without `.exe` and in lower
/// case (`pwsh.exe`, `bash.exe`).
pub fn shell_name(program: &str) -> String {
    if cfg!(windows) {
        let lower = program.to_ascii_lowercase();
        lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
    } else {
        program.to_owned()
    }
}

/// The line typed into shell `program` (its file name) for `dir`: [`powershell_cd_command`] for PowerShell on
/// Windows, [`cd_command`] for the shells of [`SHELLS`]; None for any other shell. A path the command refuses is an
/// error.
pub fn command_for(program: &str, dir: &Path) -> AppResult<Option<String>> {
    let name = shell_name(program);
    if cfg!(windows) && POWERSHELLS.contains(&name.as_str()) {
        powershell_cd_command(dir).map(Some)
    } else if SHELLS.contains(&name.as_str()) {
        cd_command(dir).map(Some)
    } else {
        Ok(None)
    }
}

/// The shells [`command_for`] types into, for a message.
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
    manager: State<'_, PtyManager>,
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
    fn powershell_gets_a_literal_path_with_its_quotes_doubled() {
        assert_eq!(
            powershell_cd_command(Path::new(r"C:\Users\u\it's [x] $here")).unwrap(),
            "\x1b[1;5F\x1b[1;5HSet-Location -LiteralPath 'C:\\Users\\u\\it''s [x] $here'\r"
        );
        assert_eq!(
            powershell_cd_command(Path::new("C:\\a\u{2019}b")).unwrap(),
            "\x1b[1;5F\x1b[1;5HSet-Location -LiteralPath 'C:\\a\u{2019}\u{2019}b'\r"
        );
        for bad in ["C:\\a\rb", "C:\\a\x1bb", "C:\\a\u{9b}b"] {
            assert_eq!(
                powershell_cd_command(Path::new(bad)).unwrap_err().kind(),
                "Invalid",
                "{bad:?}"
            );
        }
    }

    #[test]
    fn the_shell_is_chosen_by_its_file_name() {
        let dir = Path::new("/home/u/p");
        assert_eq!(
            command_for("bash", dir).unwrap().as_deref(),
            Some("\x05\x15cd -- '/home/u/p'\r")
        );
        assert_eq!(command_for("tcsh", dir).unwrap(), None);
        if cfg!(windows) {
            assert_eq!(shell_name("PWSH.EXE"), "pwsh");
            assert!(command_for("powershell.exe", dir)
                .unwrap()
                .unwrap()
                .contains("Set-Location -LiteralPath '/home/u/p'"));
        } else {
            assert_eq!(shell_name("pwsh.exe"), "pwsh.exe");
            assert_eq!(command_for("pwsh", dir).unwrap(), None);
        }
    }
}
