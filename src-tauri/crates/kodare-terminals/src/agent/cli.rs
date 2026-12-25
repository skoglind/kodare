//! An agent's program outside the terminal: where it is, and its version. The order is the launchers'
//! (`claude.rs`, `launch.rs`): the login shell's `PATH`, as a desktop session's often lacks the
//! npm, nvm and mise folders, and only its absolute entries, as a relative one could name a program
//! in a project; then the official installer's target. On Windows the `PATH` is this process's own:
//! one that only the PowerShell profile extends is not seen here.

#[cfg(unix)]
use kodare_core::sync::lock;
use std::ffi::OsStr;
use std::path::Path;
#[cfg(unix)]
use std::sync::Mutex;
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

use serde::Serialize;

use super::{program, AgentId};
use crate::pty::shell::refusal;
use kodare_core::process::{self, ProcError, Spec};

pub const TIMEOUT: Duration = Duration::from_secs(10);
pub const MAX_OUTPUT: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Discovery {
    Found { path: String, source: Source },
    NotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Path,
    Installer,
}

/// `command` on `search_path`, else `installed`, passing over each that `is_other`.
fn discover_but(
    is_other: impl Fn(&Path) -> bool,
    command: &str,
    search_path: &OsStr,
    installed: Option<&Path>,
) -> Discovery {
    #[cfg(windows)]
    let names = [&*format!("{command}.exe"), &*format!("{command}.cmd")];
    #[cfg(unix)]
    let names = [command];
    if let Some(p) = process::find_files_in(search_path, &names).find(|p| !is_other(p)) {
        return Discovery::Found {
            path: p.to_string_lossy().into_owned(),
            source: Source::Path,
        };
    }
    if let Some(p) = installed.filter(|p| process::is_executable(p) && !is_other(p)) {
        return Discovery::Found {
            path: p.to_string_lossy().into_owned(),
            source: Source::Installer,
        };
    }
    Discovery::NotFound
}

/// Asked once per run; the process's own `PATH` when the shell does not answer. On macOS an
/// interactive login shell first, as nvm and Homebrew are often set up in `~/.zshrc` only; should
/// it not answer in time, the login shell alone.
pub fn login_path() -> std::ffi::OsString {
    // The profile is not asked.
    #[cfg(windows)]
    {
        crate::child_env::var_os("PATH").unwrap_or_default()
    }
    #[cfg(unix)]
    {
        static CACHED: Mutex<Option<Cached>> = Mutex::new(None);
        cached_path(&CACHED, Instant::now(), || {
            let shell = crate::pty::session::passwd_shell();
            let home = crate::xdg::home();
            let cwd = home.as_deref().unwrap_or(Path::new("/"));
            shells_path(&shell, cwd)
        })
    }
}

#[cfg(unix)]
fn shells_path(shell: &Path, cwd: &Path) -> Option<std::ffi::OsString> {
    let ask = |flags: &[&str], within| shell_path(shell, cwd, flags, within);
    ask(&["-l", "-i", "-c"], INTERACTIVE_SHELL_WITHIN)
        .or_else(|| ask(&["-l", "-c"], LOGIN_SHELL_WITHIN))
}

/// What it reads then may wait for input.
#[cfg(unix)]
const INTERACTIVE_SHELL_WITHIN: Duration = Duration::from_secs(3);
#[cfg(unix)]
const LOGIN_SHELL_WITHIN: Duration = Duration::from_secs(5);

/// How long the fallback stands: a slow start does not decide the whole run, and a broken profile
/// is not asked at every call.
#[cfg(unix)]
const FAILURE_TTL: Duration = Duration::from_secs(60);

#[cfg(unix)]
struct Cached {
    path: std::ffi::OsString,
    /// None: the shell's answer, kept for the run.
    until: Option<Instant>,
}

/// The shell's answer is kept for the run, the process's own `PATH` for [`FAILURE_TTL`].
#[cfg(unix)]
fn cached_path(
    cache: &Mutex<Option<Cached>>,
    now: Instant,
    lookup: impl FnOnce() -> Option<std::ffi::OsString>,
) -> std::ffi::OsString {
    let mut cache = lock(cache);
    if let Some(c) = cache.as_ref().filter(|c| c.until.is_none_or(|u| now < u)) {
        return c.path.clone();
    }
    let found = lookup();
    let entry = match found {
        Some(path) => Cached { path, until: None },
        None => Cached {
            path: crate::child_env::var_os("PATH").unwrap_or_default(),
            until: Some(now + FAILURE_TTL),
        },
    };
    let path = entry.path.clone();
    *cache = Some(entry);
    path
}

/// `$PATH` as `shell` prints it; `flags` end in `-c`. None: no answer in time.
#[cfg(unix)]
fn shell_path(
    shell: &Path,
    cwd: &Path,
    flags: &[&str],
    timeout: Duration,
) -> Option<std::ffi::OsString> {
    let marker = "__KODARE_PATH__";
    let script = format!("printf '{marker}%s{marker}' \"$PATH\"");
    let mut args: Vec<&OsStr> = flags.iter().map(OsStr::new).collect();
    args.push(OsStr::new(&script));
    let out = process::run(&Spec::new(shell, args, cwd, timeout, 64 * 1024));
    // The profile may print things: the value is between the markers.
    let text = out.ok()?.stdout;
    let find = |from: usize| {
        let mut at = text[from..].windows(marker.len());
        at.position(|w| w == marker.as_bytes()).map(|i| from + i)
    };
    let start = find(0)? + marker.len();
    let value = &text[start..find(start)?];
    (!value.is_empty()).then(|| kodare_core::platform::os::bytes::os_string(value.to_vec()))
}

pub fn discover(agent: AgentId) -> Discovery {
    look(agent, &login_path(), crate::xdg::home().as_deref())
}

fn look(agent: AgentId, search_path: &OsStr, home: Option<&Path>) -> Discovery {
    let Some(program) = program(agent) else {
        return Discovery::NotFound;
    };
    let installed = home.zip(program.installed).map(|(h, rest)| h.join(rest));
    discover_but(
        |path| program.is_stand_in(path),
        program.command,
        search_path,
        installed.as_deref(),
    )
}

/// The agents on this computer, of those that can be chosen.
pub fn installed() -> Vec<AgentId> {
    installed_in(&login_path(), crate::xdg::home().as_deref())
}

pub fn installed_in(search_path: &OsStr, home: Option<&Path>) -> Vec<AgentId> {
    let all = AgentId::ALL.iter().copied();
    all.filter(|agent| look(*agent, search_path, home) != Discovery::NotFound)
        .collect()
}

/// In the home folder. Blocking: use `spawn_blocking`.
pub fn run(program: &Path, args: &[&str]) -> Result<process::Output, ProcError> {
    run_capped(program, args, MAX_OUTPUT)
}

/// With another output cap.
pub fn run_capped(program: &Path, args: &[&str], cap: usize) -> Result<process::Output, ProcError> {
    let home = crate::xdg::home();
    let cwd = home.as_deref().unwrap_or(Path::new("/"));
    let path = login_path();
    let args = args.iter().map(OsStr::new).collect();
    process::run(&Spec {
        // A Node-based CLI finds `node` through PATH: the login shell's.
        env: vec![("PATH", &path), ("NO_COLOR", "1".as_ref())],
        ..Spec::new(program, args, cwd, TIMEOUT, cap)
    })
}

/// "2.1.331 (Claude Code)" gives "2.1.331", and one that ends a sentence is found too.
fn parse_version(out: &str) -> Option<String> {
    out.split_whitespace()
        .map(|w| w.trim_start_matches('v').trim_end_matches('.'))
        .find(|w| {
            w.split('.').count() >= 2
                && w.split('.')
                    .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        })
        .map(str::to_owned)
}

/// None: not found, or it did not say.
pub fn version(agent: AgentId) -> Option<String> {
    match discover(agent) {
        Discovery::Found { path, .. } => version_at(Path::new(&path)),
        Discovery::NotFound => None,
    }
}

fn version_at(program: &Path) -> Option<String> {
    let out = run(program, &["--version"]).ok().filter(|o| o.success())?;
    parse_version(&String::from_utf8_lossy(&out.stdout))
}

/// What the upper terminal's pane does. Asking never installs anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AiToolState {
    Ready,
    /// The pane shows the logo and "Choose AI tool" instead of a terminal.
    Missing,
    Off,
}

/// The agent of the terminal that is asked about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTool {
    pub id: AgentId,
    pub name: String,
    pub installed: bool,
    /// Kodare may run its official installer on the user's click (`claude.autoInstall`).
    pub can_install: bool,
    /// For installing it by hand.
    pub install_command: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolStatus {
    pub state: AiToolState,
    pub tools: Vec<AiTool>,
}

/// With the discovery given, for the tests.
pub fn ai_tool_status_with(
    agent: AgentId,
    auto_install: bool,
    shell: &Path,
    discover: impl FnOnce() -> Discovery,
) -> AiToolStatus {
    let started = program(agent).filter(|p| refusal(shell, p.name, p.command).is_none());
    let Some(program) = started else {
        return AiToolStatus {
            state: AiToolState::Off,
            tools: Vec::new(),
        };
    };
    let installed = discover() != Discovery::NotFound;
    AiToolStatus {
        state: if installed {
            AiToolState::Ready
        } else {
            AiToolState::Missing
        },
        tools: vec![AiTool {
            id: agent,
            name: program.name.into(),
            installed,
            can_install: agent.abilities().installs && auto_install,
            install_command: program.install.into(),
        }],
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// As Ubuntu's `.bashrc`, which stops where nobody types, before what nvm put at its end; and a shell that will not be
    /// interactive.
    #[test]
    fn what_only_an_interactive_shell_adds_is_on_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str, body: &str| {
            let shell = dir.path().join(name);
            std::fs::write(&shell, format!("#!/bin/sh\n{body}\n")).unwrap();
            kodare_core::platform::os::set_mode(&shell, 0o700).unwrap();
            shells_path(&shell, dir.path())
        };
        let run = "for last; do :; done; eval \"$last\"";
        let nvm = format!("PATH=/usr/bin; case \"$*\" in *' -i '*) PATH=/nvm:$PATH ;; esac; {run}");
        assert_eq!(path("bash", &nvm), Some("/nvm:/usr/bin".into()));
        let never = format!("case \"$*\" in *' -i '*) exit 1 ;; esac; PATH=/usr/bin; {run}");
        assert_eq!(path("other", &never), Some("/usr/bin".into()));
    }
}
