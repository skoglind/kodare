//! Claude Code in the upper terminal (REQ-TERM-17, REQ-TERM-18; D-023, T-M2-09).
//!
//! The upper terminal starts the user's shell as `<shell> -l -i -c "/bin/sh -c '<LAUNCHER>' …; exec <shell> -i"`:
//! the login shell sources the profile once (so `PATH` from npm/nvm/mise setups is in effect), runs the fixed POSIX
//! [`LAUNCHER`] script, and then continues as a normal interactive shell in the same directory (`exec` keeps the pid,
//! so cwd tracking and kill semantics are unchanged). The launcher starts `claude` (`claude.path`, else `PATH`, else
//! `~/.local/bin/claude`), or — when it is missing, the user clicked "Choose AI tool" › Claude Code in the upper pane
//! and `claude.autoInstall` is on (T-INV-11, D-023 amended: never without that click; the caller turns
//! `auto_install` off otherwise) — runs Anthropic's official installer under a lock (one install even when many
//! projects start at once), downloaded completely to a temporary file first, and then starts it. Ctrl+C cancels the
//! installation and leaves the shell. Kodare only starts the CLI; there is no API integration (REQ-AGT-01).
//!
//! **Windows** (TASK-000132): the terminals' shell is PowerShell (`pwsh`, else Windows PowerShell; DEC-000056), and the
//! launcher is a PowerShell script of the same steps ([`WINDOWS_LAUNCHER`]), run by `-EncodedCommand` (no quoting of
//! the script through the command line) with `-NoExit`, after the profile, so the shell stays in the same folder when
//! Claude Code ends — the `exec <shell> -i` of Unix. The same guarantees, by other means:
//! - `PATH` keeps only absolute entries (`C:\…`, `\\server\…`) and Claude Code starts with
//!   `NoDefaultCurrentDirectoryInExePath` set, so neither PowerShell nor a program Claude Code starts runs a
//!   `claude.exe` (or `git.exe`) planted in the project folder;
//! - `claude.path`, else `claude` on `PATH` (an `.exe`, `.cmd` or npm's `.ps1`), else `~\.local\bin\claude.exe` (the
//!   native installer's place);
//! - the installer is Anthropic's `https://claude.ai/install.ps1`, downloaded completely before it runs (in memory:
//!   a saved `.ps1` would need an execution policy that allows scripts) under a named mutex
//!   (`Local\kodare-claude-install`) instead of `flock`; a terminal closed mid-install abandons the mutex, which the
//!   next one takes over (no stale lock). .NET refuses an HTTPS-to-HTTP redirect (pwsh 7.4+ by default, Windows
//!   PowerShell's HttpWebRequest always);
//! - Kodare's prompt hook ([`PROMPT_HOOK`]) runs in both terminals: it reports the working folder at each prompt
//!   (`OSC 9;9`), which Kodare reads instead of `/proc` (`session.rs`).
//!
//! Another shell on Windows (Git Bash, `cmd.exe`) starts without Claude Code, with the notice to type `claude`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::session::SpawnSpec;
use crate::settings::ClaudeSettings;

/// Anthropic's documented installer for Claude Code (per user, `~/.local/bin/claude`, no root).
pub const INSTALL_URL: &str = "https://claude.ai/install.sh";

/// The launcher run by `/bin/sh -c` in the upper terminal. It first keeps only absolute `PATH` entries: the shell
/// starts in the project directory, and an empty or relative entry (`PATH=/usr/bin:`, `node_modules/.bin`) would
/// otherwise run a `claude`, `curl` or `bash` planted in an untrusted repository without any keypress (F-M2-S-02,
/// REQ-SEC-04). Claude Code inherits that `PATH`. Downloads are HTTPS only, also after redirects (F-M2-S-03). Arguments: `$1` = `1` to install when missing, `$2` = the
/// configured `claude.path` (already checked to be executable) or empty, `$3` = the first prompt for Claude Code (the
/// worklog resume line, REQ-WLOG-03) or empty, `$4` = Kodare's runtime settings file with its hooks (`--settings`,
/// T-HOOK-02) or empty, and the rest = `claude.args` (TASK-000114), each given to Claude Code as one argument after
/// `--settings <file>` and before the prompt (`"$@"`: never split or expanded again). Contains neither `'` nor `\`, so
/// it can be single-quoted for every supported shell (fish treats `\` specially inside single quotes).
///
/// The install lock: `flock(1)` where it exists (util-linux; Linux), else a lock folder made with `mkdir` (atomic on
/// every POSIX system; macOS has no `flock(1)` by default, TASK-000023) holding the owner's pid, so a lock left by a
/// terminal that was closed mid-install is taken over once its owner is gone (best effort: two terminals that both
/// find the same dead owner at the same instant may both install, which the installer survives).
pub const LAUNCHER: &str = r#"install=$1
configured=$2
prompt=$3
hooks=$4
shift 4
set -f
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
installed="$HOME/.local/bin/claude"
if [ -n "$configured" ]; then exec "$configured" ${hooks:+--settings "$hooks"} "$@" ${prompt:+"$prompt"}; fi
c=$(command -v claude 2>/dev/null)
if [ -n "$c" ]; then exec "$c" ${hooks:+--settings "$hooks"} "$@" ${prompt:+"$prompt"}; fi
if [ -x "$installed" ]; then exec "$installed" ${hooks:+--settings "$hooks"} "$@" ${prompt:+"$prompt"}; fi
if [ "$install" != 1 ]; then
  echo "Claude Code is not installed. To install it, run: curl -fsSL https://claude.ai/install.sh | bash"
  exit 0
fi
f=
lock=
release() { if [ -n "$lock" ]; then rm -rf "$lock"; lock=; fi; }
cleanup() { if [ -n "$f" ]; then rm -f "$f"; fi; release; }
trap "cleanup; echo; echo Claude Code installation cancelled.; exit 130" INT
dir=${XDG_CACHE_HOME:-}
case "$dir" in
  /*) ;;
  *) dir="$HOME/.cache" ;;
esac
dir="$dir/kodare"
mkdir -p "$dir" || exit 1
if command -v flock >/dev/null 2>&1; then
  exec 9>>"$dir/claude-install.lock"
  if ! flock -n 9; then
    echo "Waiting for the Claude Code installation in another terminal..."
    flock 9
  fi
else
  l="$dir/claude-install.lock.d"
  waited=
  until mkdir "$l" 2>/dev/null; do
    owner=$(cat "$l/pid" 2>/dev/null)
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then rm -rf "$l"; continue; fi
    if [ -z "$waited" ]; then echo "Waiting for the Claude Code installation in another terminal..."; waited=1; fi
    sleep 1
  done
  lock=$l
  echo $$ >"$l/pid"
fi
if [ ! -x "$installed" ]; then
  echo "Claude Code is not installed; installing it with the official installer (https://claude.ai/install.sh)..."
  f=$(mktemp) || exit 1
  if curl --proto =https --proto-redir =https --tlsv1.2 -fsSL -o "$f" https://claude.ai/install.sh && bash "$f"; then ok=1; else ok=0; fi
  cleanup
  if [ "$ok" != 1 ]; then
    echo "The installation of Claude Code failed. To install it yourself, run: curl -fsSL https://claude.ai/install.sh | bash"
    exit 1
  fi
fi
exec 9>&-
release
if [ -x "$installed" ]; then exec "$installed" ${hooks:+--settings "$hooks"} "$@" ${prompt:+"$prompt"}; fi
echo "Claude Code was installed, but $installed was not found."
exit 1
"#;

/// Shells whose `-c` syntax accepts `<command>; exec <shell> -i` (POSIX shells, zsh, fish 3).
const KNOWN_SHELLS: &[&str] = &["bash", "zsh", "fish", "sh", "dash", "ksh", "mksh"];

/// Programs that run a `claude` script given as their first argument (`node …/claude`, a `#!/bin/sh` wrapper).
const INTERPRETERS: &[&str] = &["node", "bun", "deno", "sh", "bash", "dash"];

/// What the upper terminal starts with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Launch {
    /// A plain shell (auto-start off).
    Shell,
    /// A plain shell and a notice (unsupported shell, unusable `claude.path`).
    ShellWithNotice(String),
    /// The shell runs this command line first.
    Command(String),
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// Windows: a file (whether it runs is its extension's business, as for PowerShell's `&`).
#[cfg(windows)]
fn is_executable(p: &Path) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file())
}

/// What kind of shell a Windows terminal runs (by its file name).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsShell {
    /// `pwsh.exe`, `powershell.exe`: Kodare's prompt hook and the Claude launcher.
    PowerShell,
    /// Git Bash and other POSIX shells: a login shell (`-l`), no launcher.
    Posix,
    /// `cmd.exe` and anything else: started as it is.
    Other,
}

/// The kind of `shell` (its file name without `.exe`, case-insensitive).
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

/// Reports PowerShell's working folder at each prompt (`OSC 9;9;"<path>"`, for Kodare's terminal header), around the
/// prompt the profile set (it still draws the prompt). Run once per shell (TASK-000132).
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

/// PowerShell's arguments that run `script` after the profile and then stay interactive: `-NoLogo -NoExit
/// -EncodedCommand <UTF-16LE, base64>`.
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
fn base64(bytes: &[u8]) -> String {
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

/// A PowerShell single-quoted string of `s`: `'` doubled, and the typographic single quotes PowerShell also takes
/// for one (U+2018–U+201B) doubled too.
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

/// The launcher on Windows (TASK-000132): the steps of [`LAUNCHER`] in PowerShell (5.1 and 7), as a script block
/// called with the install flag, `claude.path`, the first prompt, the hooks' settings file and `claude.args`.
pub const WINDOWS_LAUNCHER: &str = r#"& {
  param([string]$install, [string]$configured, [string]$prompt, [string]$hooks, [string[]]$rest)
  $env:PATH = (($env:PATH -split ';') | Where-Object { $_ -match '^([A-Za-z]:\\|\\\\)' }) -join ';'
  $a = @()
  if ($hooks) { $a += '--settings'; $a += $hooks }
  if ($rest) { $a += $rest }
  if ($prompt) { $a += $prompt }
  $installed = Join-Path $HOME '.local\bin\claude.exe'
  $c = $null
  if ($configured) { $c = $configured }
  if (-not $c) {
    $found = Get-Command claude -CommandType ExternalScript, Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { $c = $found.Source }
  }
  if (-not $c -and (Test-Path -LiteralPath $installed -PathType Leaf)) { $c = $installed }
  if (-not $c) {
    if ($install -ne '1') {
      Write-Host 'Claude Code is not installed. To install it, run: irm https://claude.ai/install.ps1 | iex'
      return
    }
    $m = New-Object System.Threading.Mutex($false, 'Local\kodare-claude-install')
    $own = $false
    $ok = $false
    try {
      try { $own = $m.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $own = $true }
      if (-not $own) {
        Write-Host 'Waiting for the Claude Code installation in another terminal...'
        try { [void]$m.WaitOne() } catch [System.Threading.AbandonedMutexException] {}
        $own = $true
      }
      if (-not (Test-Path -LiteralPath $installed -PathType Leaf)) {
        Write-Host 'Claude Code is not installed; installing it with the official installer (https://claude.ai/install.ps1)...'
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        $code = Invoke-RestMethod -UseBasicParsing -Uri 'https://claude.ai/install.ps1' -ErrorAction Stop
        & ([scriptblock]::Create([string]$code))
      }
      $ok = $true
    } catch {
      Write-Host "The installation of Claude Code failed ($_). To install it yourself, run: irm https://claude.ai/install.ps1 | iex"
    } finally {
      if (-not $ok) { Write-Host 'Claude Code was not installed.' }
      if ($own) { $m.ReleaseMutex() }
      $m.Dispose()
    }
    if (-not $ok) { return }
    if (-not (Test-Path -LiteralPath $installed -PathType Leaf)) {
      Write-Host "Claude Code was installed, but $installed was not found."
      return
    }
    $c = $installed
  }
  $env:NoDefaultCurrentDirectoryInExePath = '1'
  try { & $c @a } finally { Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue }
}"#;

/// Single-quotes `s` for the shell (`'\''` for a quote works in POSIX shells, zsh and fish).
pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Decides how the upper terminal starts.
pub fn launch(settings: &ClaudeSettings, shell: &Path) -> Launch {
    launch_with_prompt(settings, shell, None)
}

/// [`launch`], with a first prompt Claude Code starts with (`claude "<prompt>"`, REQ-WLOG-03): Claude Code takes it
/// as the first message once it is ready, after any trust question, so nothing is typed into a dialog (F-T-M4-15-02).
pub fn launch_with_prompt(settings: &ClaudeSettings, shell: &Path, prompt: Option<&str>) -> Launch {
    launch_with_hooks(settings, shell, prompt, None)
}

/// [`launch_with_prompt`], with Kodare's runtime settings file for Claude Code's hooks (T-HOOK-02): Claude Code
/// starts with `--settings <file>`. A file path with a backslash is not passed (fish reads it specially). The
/// `claude.args` follow, each one argument (TASK-000114); the personal terminal never gets them (it starts no Claude Code).
pub fn launch_with_hooks(
    settings: &ClaudeSettings,
    shell: &Path,
    prompt: Option<&str>,
    hook_settings: Option<&Path>,
) -> Launch {
    if !settings.auto_start {
        return Launch::Shell;
    }
    #[cfg(windows)]
    return windows_launch(settings, shell, prompt, hook_settings);
    #[cfg(unix)]
    unix_launch(settings, shell, prompt, hook_settings)
}

/// [`launch_with_hooks`] on Unix: the POSIX [`LAUNCHER`] through `/bin/sh -c`.
#[cfg(unix)]
fn unix_launch(
    settings: &ClaudeSettings,
    shell: &Path,
    prompt: Option<&str>,
    hook_settings: Option<&Path>,
) -> Launch {
    let name = shell.file_name().and_then(OsStr::to_str).unwrap_or("");
    if !KNOWN_SHELLS.contains(&name) {
        return Launch::ShellWithNotice(format!(
            "Claude Code is not started automatically in {name}; type `claude` to start it."
        ));
    }
    let configured = settings.path.as_deref().unwrap_or("");
    if !configured.is_empty() && !is_executable(Path::new(configured)) {
        // The user chose this one: never fall back to a search or an installation (F-T-M2-09-04).
        return Launch::ShellWithNotice(format!(
            "claude.path {configured} is not an executable file; Claude Code was not started."
        ));
    }
    if configured.contains('\\') || shell.to_string_lossy().contains('\\') {
        return Launch::ShellWithNotice(
            "Claude Code is not started automatically: the shell or claude.path contains a backslash."
                .into(),
        );
    }
    // Checked when read; again here, as for the prompt (TASK-000114): what cannot be passed on unchanged is not passed.
    if let Some(problem) = crate::settings::claude_args_problem(&settings.args) {
        return Launch::ShellWithNotice(format!(
            "claude.args {problem}; Claude Code was not started."
        ));
    }
    let args: String = settings
        .args
        .iter()
        .map(|a| format!(" {}", quote(a)))
        .collect();
    Launch::Command(format!(
        "/bin/sh -c {} kodare-claude {} {} {} {}{args}",
        quote(LAUNCHER),
        if settings.auto_install { "1" } else { "0" },
        quote(configured),
        quote(prompt.unwrap_or("")),
        quote(
            &hook_settings
                .map(|p| p.to_string_lossy().into_owned())
                .filter(|p| !p.contains('\\'))
                .unwrap_or_default()
        )
    ))
}

/// [`launch_with_hooks`] on Windows (TASK-000132): PowerShell only; the [`WINDOWS_LAUNCHER`] with its arguments as
/// PowerShell string literals. Backslashes are plain characters there, so paths with them are passed.
#[cfg(windows)]
fn windows_launch(
    settings: &ClaudeSettings,
    shell: &Path,
    prompt: Option<&str>,
    hook_settings: Option<&Path>,
) -> Launch {
    let name = shell.file_name().and_then(OsStr::to_str).unwrap_or("");
    if windows_shell(shell) != WindowsShell::PowerShell {
        return Launch::ShellWithNotice(format!(
            "Claude Code is not started automatically in {name}; type `claude` to start it."
        ));
    }
    let configured = settings.path.as_deref().unwrap_or("");
    if !configured.is_empty() && !is_executable(Path::new(configured)) {
        // The user chose this one: never fall back to a search or an installation (F-T-M2-09-04).
        return Launch::ShellWithNotice(format!(
            "claude.path {configured} is not an executable file; Claude Code was not started."
        ));
    }
    if let Some(problem) = crate::settings::claude_args_problem(&settings.args) {
        return Launch::ShellWithNotice(format!(
            "claude.args {problem}; Claude Code was not started."
        ));
    }
    let args: Vec<String> = settings.args.iter().map(|a| ps_quote(a)).collect();
    Launch::Command(format!(
        "{WINDOWS_LAUNCHER} {} {} {} {} @({})",
        ps_quote(if settings.auto_install { "1" } else { "0" }),
        ps_quote(configured),
        ps_quote(prompt.unwrap_or("")),
        ps_quote(
            &hook_settings
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default()
        ),
        args.join(", ")
    ))
}

/// Makes a login-shell spec run `command` first and then continue as an interactive shell. The second shell is not a
/// login shell, so the profile runs once (F-T-M2-09-11). fish runs a `-c` command in its own process group, so the
/// terminal's foreground would stay the shell while Claude Code runs and Kodare would not see Claude Code there
/// (TASK-000066, found with fish 4.9 by tests/login_shells.rs): `status job-control full` first gives the command a
/// foreground process group of its own, as bash and zsh do with `-i`; the `exec`ed interactive fish starts with its
/// default again.
pub fn with_first_command(spec: SpawnSpec, command: &str) -> SpawnSpec {
    // Windows: PowerShell runs the prompt hook and the launcher, then stays (`-NoExit`).
    #[cfg(windows)]
    {
        let mut spec = spec;
        spec.args = powershell_args(&format!("{PROMPT_HOOK}{command}\n"));
        spec
    }
    #[cfg(unix)]
    unix_first_command(spec, command)
}

/// [`with_first_command`] on Unix.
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

/// The spec of a new session: the login shell, and for the upper terminal Claude Code first. Returns a notice to
/// show (if any).
pub fn session_spec(
    settings: &ClaudeSettings,
    upper: bool,
    shell: PathBuf,
    dir: PathBuf,
    cols: u16,
    rows: u16,
) -> (SpawnSpec, Option<String>) {
    session_spec_with_prompt(settings, upper, shell, dir, cols, rows, None)
}

/// [`session_spec`] with a first prompt for Claude Code (see [`launch_with_prompt`]).
pub fn session_spec_with_prompt(
    settings: &ClaudeSettings,
    upper: bool,
    shell: PathBuf,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
) -> (SpawnSpec, Option<String>) {
    let (spec, notice, _) =
        session_spec_with_hooks(settings, upper, shell, dir, cols, rows, prompt, None);
    (spec, notice)
}

/// Kodare's hooks for the Claude Code it starts (T-HOOK-02): the runtime settings file and the terminal's id.
#[derive(Debug, Clone, Copy)]
pub struct Hooks<'a> {
    pub settings: &'a Path,
    pub pty_id: &'a str,
}

/// [`session_spec_with_prompt`] with Kodare's hooks: Claude Code starts with `--settings <file>`, and the terminal's
/// environment names it (`KODARE_PTY_ID`, for the hook and the statusline). The flag says whether Claude Code is
/// started with them (false: a plain shell, the hooks are not used).
#[allow(clippy::too_many_arguments)]
pub fn session_spec_with_hooks(
    settings: &ClaudeSettings,
    upper: bool,
    shell: PathBuf,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
    hooks: Option<Hooks<'_>>,
) -> (SpawnSpec, Option<String>, bool) {
    let mut spec = SpawnSpec::login_shell(shell.clone(), dir, cols, rows);
    if !upper {
        return (spec, None, false);
    }
    // A backslash in the settings path cannot pass fish's single quotes (Unix); PowerShell takes it (Windows).
    let hooks = hooks.filter(|h| {
        (cfg!(windows) || !h.settings.to_string_lossy().contains('\\'))
            && crate::claude_hooks::valid_pty_id(h.pty_id)
    });
    match launch_with_hooks(settings, &shell, prompt, hooks.map(|h| h.settings)) {
        Launch::Shell => (spec, None, false),
        Launch::ShellWithNotice(notice) => (spec, Some(notice), false),
        Launch::Command(command) => {
            if let Some(h) = hooks {
                spec.env
                    .push((crate::claude_hooks::PTY_ID_ENV.into(), h.pty_id.into()));
            }
            (with_first_command(spec, &command), None, hooks.is_some())
        }
    }
}

/// Whether process `pid` is Claude Code: `argv[0]` is `claude` (the native binary, or node after it renamed itself),
/// or an interpreter runs a `claude` script (`node …/claude`). Read from `/proc/<pid>/cmdline`.
pub fn runs_claude(pid: i32) -> bool {
    let Some(cmdline) = crate::platform::process::cmdline(pid) else {
        return false;
    };
    runs_claude_in(&cmdline)
}

/// [`runs_claude`] for a NUL-separated command line. On Windows (TASK-000132) names compare without `.exe` / `.cmd`
/// and case-insensitively, and npm's Claude Code is `node …\@anthropic-ai\claude-code\cli.js` (Windows has no
/// renamed process title).
pub fn runs_claude_in(cmdline: &[u8]) -> bool {
    #[cfg(unix)]
    let base = |arg: &[u8]| -> Option<String> {
        crate::os_bytes::path(arg)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
    };
    #[cfg(windows)]
    let base =
        |arg: &[u8]| -> Option<String> { windows_program_name(&String::from_utf8_lossy(arg)) };
    let mut args = cmdline.split(|b| *b == 0);
    match args.next().and_then(base).as_deref() {
        Some("claude") => true,
        Some(p) if INTERPRETERS.contains(&p) => {
            args.next().and_then(base).as_deref() == Some("claude")
        }
        _ => false,
    }
}

/// The program name of one Windows command-line argument for [`runs_claude_in`]: the file name, lowercase, without an
/// `.exe`, `.cmd`, `.bat` or `.com` extension; npm's Claude Code script (`…\claude-code\cli.js`) is `claude`.
#[cfg_attr(unix, allow(dead_code))]
fn windows_program_name(arg: &str) -> Option<String> {
    let arg = arg
        .trim_matches('"')
        .replace('\\', "/")
        .to_ascii_lowercase();
    if arg.ends_with("/claude-code/cli.js") {
        return Some("claude".into());
    }
    let name = arg.rsplit('/').next().filter(|n| !n.is_empty())?;
    let stem = [".exe", ".cmd", ".bat", ".com"]
        .iter()
        .find_map(|ext| name.strip_suffix(ext))
        .unwrap_or(name);
    Some(stem.to_owned())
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

    #[test]
    fn windows_shells_and_programs_are_named_by_their_file_names() {
        assert_eq!(
            windows_shell(Path::new("pwsh.exe")),
            WindowsShell::PowerShell
        );
        assert_eq!(
            windows_shell(Path::new("PowerShell.EXE")),
            WindowsShell::PowerShell
        );
        assert_eq!(windows_shell(Path::new("bash.exe")), WindowsShell::Posix);
        assert_eq!(windows_shell(Path::new("cmd.exe")), WindowsShell::Other);
        assert_eq!(
            windows_program_name(r#""C:\Users\u\.local\bin\claude.exe""#).as_deref(),
            Some("claude")
        );
        assert_eq!(
            windows_program_name(r"C:\npm\node_modules\@anthropic-ai\claude-code\cli.js")
                .as_deref(),
            Some("claude")
        );
        assert_eq!(windows_program_name("NODE.EXE").as_deref(), Some("node"));
        assert_eq!(
            windows_program_name("claude.cmd").as_deref(),
            Some("claude")
        );
        assert_eq!(windows_program_name(r"C:\dir\"), None);
    }

    #[cfg(windows)]
    #[test]
    fn claude_code_is_recognised_on_windows() {
        assert!(runs_claude_in(
            b"C:\\Users\\u\\.local\\bin\\claude.exe\0--resume\0"
        ));
        assert!(runs_claude_in(
            b"C:\\Program Files\\nodejs\\node.exe\0C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js\0"
        ));
        assert!(!runs_claude_in(
            b"C:\\Program Files\\PowerShell\\7\\pwsh.exe\0"
        ));
    }
}
