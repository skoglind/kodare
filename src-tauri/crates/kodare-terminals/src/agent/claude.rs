//! Claude Code in the upper terminal: `<shell> -l -i -c "/bin/sh -c '<LAUNCHER>' …; exec <shell> -i"`. The login
//! shell gives the `PATH` of npm, nvm or mise, [`LAUNCHER`] starts or installs Claude Code, and `exec` keeps the pid,
//! so the folder and the kill still follow the shell.
//!
//! On Windows the shell is PowerShell with [`WINDOWS_LAUNCHER`] (`-EncodedCommand`, so nothing is quoted; `-NoExit`),
//! after the profile. The same guarantees by other means:
//! - `PATH` keeps only absolute entries, and `NoDefaultCurrentDirectoryInExePath` is set: no `claude.exe` or
//!   `git.exe` planted in the project folder runs;
//! - the installer runs from memory, as a saved `.ps1` would need an execution policy that allows scripts, under a
//!   named mutex, which a terminal closed in the middle abandons to the next. .NET refuses a redirect from HTTPS to
//!   HTTP.
//!
//! Another shell on Windows starts without Claude Code, with the notice to type `claude`.

pub mod gate;
pub mod hook_event;
pub mod hooks;
pub mod keep;
pub mod prompt;
pub mod room;
pub mod tell;
pub mod usage_rules;
pub mod words;

use std::path::Path;

use super::launch::Program;
use super::{GoOn, Hooks, Outdated};
use crate::pty::session::SpawnSpec;
#[cfg(windows)]
use crate::pty::shell::ps_quote;
#[cfg(unix)]
use crate::pty::shell::quote;
use crate::pty::shell::{
    absolute_path, refusal, windows_absolute_path, with_first_command, Launch, Start,
};
use kodare_core::settings::ClaudeSettings;

/// Its launchers here have more to do than `launch.rs`, and take from this only what they share with the search.
pub const PROGRAM: Program = Program {
    name: "Claude Code",
    command: "claude",
    option: None,
    prompt: Some("--"),
    untrusted: None,
    names: &["claude"],
    windows_script: Some("/claude-code/cli.js"),
    stand_ins: &[],
    installed: Some(if cfg!(windows) {
        ".local\\bin\\claude.exe"
    } else {
        ".local/bin/claude"
    }),
    // Anthropic's documented installer, per user: the one the launchers run.
    install: if cfg!(windows) {
        "irm https://claude.ai/install.ps1 | iex"
    } else {
        "curl -fsSL https://claude.ai/install.sh | bash"
    },
};

/// Run by `/bin/sh -c`. It keeps only absolute `PATH` entries first: the shell starts in the project directory, where
/// an empty or relative one would run a `claude`, `curl` or `bash` planted in an untrusted repository. Downloads are
/// HTTPS only, also after redirects. `$1` = `1` to install when missing, `$2` = the first prompt, `$3` = the settings
/// file with Kodare's hooks, `$4` = the session to go on in; empty: none. Contains neither `'` nor `\`, so every
/// supported shell can take it in single quotes.
///
/// The install lock is `flock(1)`, or where that is missing (macOS) a folder with the owner's pid, taken over once
/// the owner is gone. Two that find it dead at the same instant both install, which the installer survives.
pub const LAUNCHER: &str = concat!(
    absolute_path!(),
    r#"install=$1
prompt=$2
hooks=$3
resume=$4
installed="$HOME/.local/bin/claude"
c=$(command -v claude 2>/dev/null)
if [ -n "$c" ]; then exec "$c" ${hooks:+--settings "$hooks"} ${resume:+--resume "$resume"} ${prompt:+-- "$prompt"}; fi
if [ -x "$installed" ]; then exec "$installed" ${hooks:+--settings "$hooks"} ${resume:+--resume "$resume"} ${prompt:+-- "$prompt"}; fi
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
if [ -x "$installed" ]; then exec "$installed" ${hooks:+--settings "$hooks"} ${resume:+--resume "$resume"} ${prompt:+-- "$prompt"}; fi
echo "Claude Code was installed, but $installed was not found."
exit 1
"#
);

/// The steps of [`LAUNCHER`] in PowerShell (5.1 and 7), called with the install flag, the first prompt, the hooks'
/// settings file and the session to go on in ([`GoOn`]).
pub const WINDOWS_LAUNCHER: &str = concat!(
    r#"& {
  param([string]$install, [string]$prompt, [string]$hooks, [string]$resume, [string]$began, [string]$otherwise)
"#,
    windows_absolute_path!(),
    r#"  $a = @()
  if ($hooks) { $a += '--settings'; $a += $hooks }
  if ($resume) { $a += '--resume'; $a += $resume }
  if ($prompt) { $a += '--'; $a += $prompt }
  $installed = Join-Path $HOME '.local\bin\claude.exe'
  $c = $null
  $found = Get-Command claude -CommandType ExternalScript, Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $c = $found.Source }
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
  try {
    & $c @a
    if ($resume -and $LASTEXITCODE -and -not (Test-Path -LiteralPath $began)) {
      $a = @('--settings', $hooks)
      if ($otherwise) { $a += '--'; $a += $otherwise }
      & $c @a
    }
  } finally { Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue }
}"#
);

pub fn launch(settings: &ClaudeSettings, shell: &Path) -> Launch {
    launch_with_hooks(settings, shell, None, None, None)
}

/// [`launch`] with a first prompt, which Claude Code takes once it is ready, after any trust question: nothing is
/// typed into a dialog; and with the settings file of Kodare's hooks, not one with a backslash, which fish reads
/// specially.
pub fn launch_with_hooks(
    settings: &ClaudeSettings,
    shell: &Path,
    prompt: Option<&str>,
    hook_settings: Option<&Path>,
    resume: Option<GoOn<'_>>,
) -> Launch {
    #[cfg(windows)]
    return windows_launch(settings, shell, prompt, hook_settings, resume);
    #[cfg(unix)]
    unix_launch(settings, shell, prompt, hook_settings, resume)
}

#[cfg(unix)]
fn unix_launch(
    settings: &ClaudeSettings,
    shell: &Path,
    prompt: Option<&str>,
    hook_settings: Option<&Path>,
    resume: Option<GoOn<'_>>,
) -> Launch {
    if let Some(notice) = refusal(shell, "Claude Code", "claude") {
        return Launch::ShellWithNotice(notice);
    }
    let hooks = hook_settings
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|p| !p.contains('\\'))
        .unwrap_or_default();
    let launcher = |prompt: Option<&str>, resume: &str| {
        format!(
            "/bin/sh -c {} kodare-claude {} {} {} {}",
            quote(LAUNCHER),
            if settings.auto_install { "1" } else { "0" },
            quote(prompt.unwrap_or("")),
            quote(&hooks),
            quote(resume)
        )
    };
    Launch::Command(match resume {
        None => launcher(prompt, ""),
        // In the shell, not the launcher: there Claude Code would not be the terminal's foreground program.
        Some(r) => format!(
            "{} || test -e {} || {}",
            launcher(prompt, r.session),
            quote(&r.began.to_string_lossy()),
            launcher(r.otherwise, "")
        ),
    })
}

/// Backslashes are plain characters in PowerShell, so paths with them are passed.
#[cfg(windows)]
fn windows_launch(
    settings: &ClaudeSettings,
    shell: &Path,
    prompt: Option<&str>,
    hook_settings: Option<&Path>,
    resume: Option<GoOn<'_>>,
) -> Launch {
    if let Some(notice) = refusal(shell, "Claude Code", "claude") {
        return Launch::ShellWithNotice(notice);
    }
    Launch::Command(format!(
        "{WINDOWS_LAUNCHER} {} {} {} {} {} {}",
        ps_quote(if settings.auto_install { "1" } else { "0" }),
        ps_quote(prompt.unwrap_or("")),
        ps_quote(
            &hook_settings
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default()
        ),
        ps_quote(resume.map_or("", |r| r.session)),
        ps_quote(&resume.map_or(String::new(), |r| r.began.to_string_lossy().into_owned())),
        ps_quote(resume.and_then(|r| r.otherwise).unwrap_or("")),
    ))
}

/// Beside the ids of the agents that ran.
pub const AGENTS_GO_ON: &str =
    " Their transcripts are kept: SendMessage to an id goes on with that agent.";

/// The login shell with Claude Code first; a notice to show; and whether Claude Code is started
/// with Kodare's hooks, to which the environment names the terminal (`KODARE_PTY_ID`).
pub fn session_spec_with_hooks(
    settings: &ClaudeSettings,
    start: Start,
    prompt: Option<&str>,
    hooks: Option<Hooks<'_>>,
) -> (SpawnSpec, Option<String>, bool) {
    let Start {
        shell,
        dir,
        cols,
        rows,
    } = start;
    let mut spec = SpawnSpec::login_shell(shell.clone(), dir, cols, rows);
    // A backslash in the settings path cannot pass fish's single quotes (Unix); PowerShell takes it (Windows).
    let hooks = hooks.filter(|h| {
        (cfg!(windows) || !h.settings.to_string_lossy().contains('\\'))
            && crate::claude_hooks::valid_pty_id(h.pty_id)
    });
    match launch_with_hooks(
        settings,
        &shell,
        prompt,
        hooks.map(|h| h.settings),
        hooks.and_then(|h| h.resume),
    ) {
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

/// The first that knows every event of [`hook_event::EVENTS`]: with one it does not know in its settings,
/// Claude Code stops at each start to ask about them.
pub const OLDEST: &str = "2.1.335";

pub fn outdated(version: Option<String>) -> Option<Outdated> {
    Outdated::before(OLDEST, version)
}
