//! The user's shell as Kodare starts it: a login shell that may run one command first ([`with_first_command`]), and what
//! PowerShell needs instead of that.

pub use kodare_core::shell::quote;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::session::SpawnSpec;

/// Shells whose `-c` syntax accepts `<command>; exec <shell> -i` (POSIX shells, zsh, fish 3).
const KNOWN_SHELLS: &[&str] = &["bash", "zsh", "fish", "sh", "dash", "ksh", "mksh"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Launch {
    /// A plain shell and a notice (unsupported shell).
    ShellWithNotice(String),
    /// The shell runs this command line first.
    Command(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsShell {
    /// With Kodare's prompt hook and the launcher.
    PowerShell,
    /// Git Bash and others: a login shell, no launcher.
    Posix,
    /// `cmd.exe` and the rest: started as it is.
    Other,
}

/// By its file name.
pub fn windows_shell(shell: &Path) -> WindowsShell {
    let stem = shell
        .file_stem()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match stem.as_str() {
        "pwsh" | "powershell" => WindowsShell::PowerShell,
        s if KNOWN_SHELLS.contains(&s) => WindowsShell::Posix,
        _ => WindowsShell::Other,
    }
}

/// Why Kodare starts nothing in `shell` by itself, for the user: `name` is what would be started, with `command`.
pub fn refusal(shell: &Path, name: &str, command: &str) -> Option<String> {
    let file = shell.file_name().and_then(OsStr::to_str).unwrap_or("");
    let known = if cfg!(windows) {
        windows_shell(shell) == WindowsShell::PowerShell
    } else {
        KNOWN_SHELLS.contains(&file)
    };
    if !known {
        return Some(format!(
            "{name} is not started automatically in {file}; type `{command}` to start it."
        ));
    }
    (cfg!(unix) && shell.to_string_lossy().contains('\\')).then(|| {
        format!("{name} is not started automatically: the shell's path contains a backslash.")
    })
}

/// The first lines of a launcher for `/bin/sh`: only absolute entries stay in `PATH`. The shell starts in the project
/// folder, where an empty or relative one would run a program planted in an untrusted repository.
macro_rules! absolute_path {
    () => {
        r#"set -f
newpath=
oldifs=$IFS
IFS=:
for p in $PATH; do
  case "$p" in
    /*) newpath="${newpath:+$newpath:}$p" ;;
  esac
done
IFS=$oldifs
PATH=$newpath
export PATH
set +f
"#
    };
}
pub(crate) use absolute_path;

/// As [`absolute_path`], for PowerShell.
macro_rules! windows_absolute_path {
    () => {
        r#"  $env:PATH = (($env:PATH -split ';') | Where-Object { $_ -match '^([A-Za-z]:\\|\\\\)' }) -join ';'
"#
    };
}
pub(crate) use windows_absolute_path;

/// Reports PowerShell's working folder at each prompt (`OSC 9;9;"<path>"`), around the prompt the profile set.
pub const PROMPT_HOOK: &str = r#"if (-not (Test-Path variable:global:__kodare_prompt)) {
  $global:__kodare_prompt = $function:prompt
  function global:prompt {
    $l = $executionContext.SessionState.Path.CurrentLocation
    if ($l.Provider.Name -eq 'FileSystem') {
      [Console]::Write([string][char]27 + ']9;9;"' + $l.ProviderPath + '"' + [string][char]7)
    }
    & $global:__kodare_prompt
  }
}
"#;

/// Runs `script` after the profile and stays interactive.
pub fn powershell_args(script: &str) -> Vec<std::ffi::OsString> {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    vec![
        "-NoLogo".into(),
        "-NoExit".into(),
        "-EncodedCommand".into(),
        base64(&utf16).into(),
    ]
}

/// Standard base64 with padding.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(char::from(ABC[(n >> (18 - 6 * i) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// `'` is doubled, and so are the typographic quotes PowerShell takes for one (U+2018–U+201B).
pub fn ps_quote(s: &str) -> String {
    let mut out = String::from("'");
    for c in s.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}

/// Makes a login-shell spec run `command` first and then go on as an interactive shell, not a login shell, so the
/// profile runs once. fish runs a `-c` command in its own process group, so Kodare would not see Claude Code in the
/// foreground: `status job-control full` gives it one, as bash and zsh do with `-i`.
pub fn with_first_command(spec: SpawnSpec, command: &str) -> SpawnSpec {
    #[cfg(windows)]
    {
        let mut spec = spec;
        spec.args = powershell_args(&format!("{PROMPT_HOOK}{command}\n"));
        spec
    }
    #[cfg(unix)]
    unix_first_command(spec, command)
}

#[cfg(unix)]
fn unix_first_command(mut spec: SpawnSpec, command: &str) -> SpawnSpec {
    let shell = quote(&spec.program.to_string_lossy());
    let fish = spec.program.file_name().and_then(OsStr::to_str) == Some("fish");
    let jobs = if fish {
        "status job-control full; "
    } else {
        ""
    };
    spec.args = vec![
        "-l".into(),
        "-i".into(),
        "-c".into(),
        format!("{jobs}{command}; exec {shell} -i").into(),
    ];
    spec
}

/// The arguments of a login shell that becomes `command` once its profile has run.
pub fn only_command(command: &str) -> Vec<std::ffi::OsString> {
    vec![
        "-l".into(),
        "-i".into(),
        "-c".into(),
        format!("exec {command}").into(),
    ]
}

/// What makes `shell` forget the variable `name`.
pub fn forget(shell: &Path, name: &str) -> String {
    let fish = shell.file_name().and_then(OsStr::to_str) == Some("fish");
    let unset = if fish { "set -e" } else { "unset" };
    format!("{unset} {name}")
}

#[derive(Debug, Clone)]
pub struct Start {
    pub shell: PathBuf,
    pub dir: PathBuf,
    pub cols: u16,
    pub rows: u16,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn powershell_gets_its_script_encoded_and_its_strings_quoted() {
        for (plain, encoded) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foobar", "Zm9vYmFy"),
        ] {
            assert_eq!(base64(plain.as_bytes()), encoded, "{plain:?}");
        }
        // UTF-16LE of "ls": 6c 00 73 00.
        assert_eq!(
            powershell_args("ls"),
            ["-NoLogo", "-NoExit", "-EncodedCommand", "bABzAA=="]
        );
        assert_eq!(
            ps_quote("it's \u{2018}x\u{2019} $y"),
            "'it''s \u{2018}\u{2018}x\u{2019}\u{2019} $y'"
        );
    }
}
