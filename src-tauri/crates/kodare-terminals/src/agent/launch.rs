//! The start of an agent that Kodare only starts: found on the login shell's `PATH`, with its arguments. What Claude Code
//! needs beside that is in [`super::claude`].

use std::path::Path;

#[cfg(unix)]
use crate::pty::shell::absolute_path;
#[cfg(windows)]
pub(super) use crate::pty::shell::ps_quote as quote;
#[cfg(unix)]
pub(super) use crate::pty::shell::quote;
#[cfg(windows)]
use crate::pty::shell::windows_absolute_path;
use crate::pty::shell::{refusal, Launch};
use kodare_core::platform::os::Canonical;

/// What finds, starts and recognises an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Program {
    /// For the user.
    pub name: &'static str,
    /// The command.
    pub command: &'static str,
    /// Given only when the program's help names it, as an older one would end at it.
    pub option: Option<&'static str>,
    /// What stands before a first prompt. None: it is given none.
    pub prompt: Option<&'static str>,
    pub untrusted: Option<Untrusted>,
    /// The file names that its program or its script runs under.
    pub names: &'static [&'static str],
    /// How the path of its script ends on Windows, lowercase, when the file name alone says nothing.
    pub windows_script: Option<&'static str>,
    /// The folders, behind any links, of programs that have only its command's name. They are passed over.
    pub stand_ins: &'static [&'static str],
    /// Where its installer puts it in the home folder, when the launcher looks there too.
    pub installed: Option<&'static str>,
    /// An official command that installs it, for the user to run.
    pub install: &'static str,
}

impl Program {
    pub fn is_stand_in(&self, path: &Path) -> bool {
        if self.stand_ins.is_empty() {
            return false;
        }
        let real = path.canonical().unwrap_or_else(|_| path.to_owned());
        let folder = real.parent().and_then(Path::file_name);
        folder.is_some_and(|f| self.stand_ins.iter().any(|s| f.eq_ignore_ascii_case(s)))
    }
}

/// What keeps an agent that asks nothing itself from running a project's own programs, where the user does not trust it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Untrusted {
    /// In place of [`Program::option`]. One that does not know it is not started.
    pub option: &'static str,
    /// Set to 1.
    pub variable: &'static str,
}

/// Run by `/bin/sh -c` with the agent's name, its command, where its installer puts it, the option its help must name, the
/// folders of its stand-ins (`/a/b/`), how to install it, why it is not started without the option, and its arguments; empty:
/// none. Contains neither `'` nor `\`, as [`super::claude::LAUNCHER`].
#[cfg(unix)]
const LAUNCHER: &str = concat!(
    absolute_path!(),
    r#"name=$1
command=$2
installed=$3
option=$4
stand_ins=$5
install=$6
refused=$7
shift 7
is_its() {
  [ -f "$1" ] && [ -x "$1" ] || return 1
  [ -n "$stand_ins" ] || return 0
  real=$(readlink -f "$1" 2>/dev/null) || real=$1
  folder=${real%/*}
  case "$stand_ins" in
    *"/${folder##*/}/"*) return 1 ;;
  esac
}
c=$(command -v "$command" 2>/dev/null)
if [ -n "$c" ] && [ -n "$stand_ins" ]; then
  c=
  set -f
  IFS=:
  for p in $PATH; do
    if is_its "$p/$command"; then c="$p/$command"; break; fi
  done
  IFS=$oldifs
  set +f
fi
if [ -z "$c" ] && [ -n "$installed" ] && is_its "$HOME/$installed"; then c="$HOME/$installed"; fi
if [ -z "$c" ]; then
  echo "$name is not installed: the command $command was not found. To install it, run:"
  echo "$install"
  exit 0
fi
if [ -n "$option" ]; then
  case "$("$c" --help 2>&1 </dev/null)" in
    *"$option"*) set -- "$option" "$@" ;;
    *) if [ -n "$refused" ]; then echo "$refused"; exit 0; fi ;;
  esac
fi
exec "$c" "$@"
"#
);

#[cfg(windows)]
const LAUNCHER: &str = concat!(
    "& {\n  param([string]$name, [string]$command, [string]$installed, [string]$option, [string]$standIns, [string]$install, [string]$refused)\n",
    windows_absolute_path!(),
    r#"  $isIts = {
    param([string]$path)
    if (-not $standIns) { return $true }
    $folders = @($path) + @((Get-Item -LiteralPath $path -Force).Target) | Where-Object { $_ } | ForEach-Object { Split-Path -Leaf (Split-Path -Parent $_) }
    -not ($folders | Where-Object { ($standIns -split '/') -contains $_ })
  }
  $found = Get-Command $command -CommandType ExternalScript, Application -All:([bool]$standIns) -ErrorAction SilentlyContinue | Where-Object { & $isIts $_.Source } | Select-Object -First 1
  $c = $null
  if ($found) { $c = $found.Source }
  elseif ($installed -and (Test-Path -LiteralPath (Join-Path $HOME $installed) -PathType Leaf)) { $c = Join-Path $HOME $installed }
  if (-not $c) {
    Write-Host "$name is not installed: the command $command was not found. To install it, run:"
    Write-Host $install
    return
  }
  $env:NoDefaultCurrentDirectoryInExePath = '1'
  $ErrorActionPreference = 'Continue'
  $a = @()
  try {
    if ($option -and ($null | & $c --help 2>&1 | Out-String).Contains($option)) { $a += $option }
    elseif ($refused) { Write-Host $refused; return }
    $a += $args
    & $c @a
  } finally { Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue }
}"#
);

/// The agent in a shell Kodare can give a command: `line`, or a notice.
pub fn launch(program: &Program, shell: &Path, line: impl FnOnce() -> String) -> Launch {
    match refusal(shell, program.name, program.command) {
        Some(notice) => Launch::ShellWithNotice(notice),
        None => Launch::Command(line()),
    }
}

/// The shell's line that runs the agent with `args`, then a first prompt.
pub fn line(program: &Program, args: &[String], prompt: Option<&str>) -> String {
    let run = if cfg!(windows) {
        LAUNCHER.to_owned()
    } else {
        format!("/bin/sh -c {} kodare-agent", quote(LAUNCHER))
    };
    let stand_ins = match program.stand_ins {
        [] => String::new(),
        folders => format!("/{}/", folders.join("/")),
    };
    let held_back = program
        .untrusted
        .filter(|u| program.option == Some(u.option));
    let refused = held_back.map(|_| {
        format!(
            "{} is not started: you do not trust this project, and this version cannot be kept from running the project's own \
             programs. Update it, or trust the project.",
            program.name
        )
    });
    let words = [
        program.name,
        program.command,
        program.installed.unwrap_or_default(),
        program.option.unwrap_or_default(),
        &stand_ins,
        program.install,
        refused.as_deref().unwrap_or_default(),
    ];
    let first = program.prompt.zip(prompt).map(|(before, p)| [before, p]);
    let args = args.iter().map(String::as_str);
    let words = words.into_iter().chain(args);
    let words = words.chain(first.into_iter().flatten());
    words.fold(run, |line, word| format!("{line} {}", quote(word)))
}
