//! The Claude Code CLI outside the terminal (REQ-AGT-01, -02, REQ-SET-03, ADR-0012 and its addendum, T-M10-01):
//! where `claude` is, its version, and a test that `claude agents --json` works.
//!
//! Discovery has one order, the launcher's (`pty/claude.rs`): the global `claude.path` (never a project's), else
//! `claude` on the login shell's `PATH` (its absolute entries only: a desktop session's `PATH` often lacks npm / nvm
//! / mise directories, and a relative entry could name a program in a project), else `~/.local/bin/claude` (the
//! official installer's target). A configured path that is not an executable file is "not found" with that path —
//! never a fallback (F-T-M2-09-04). The CLI runs through [`crate::proc`]: no shell, arguments as a vector, a timeout
//! and an output cap, off the async runtime.
//!
//! Windows (TASK-000132): `claude.exe`, else `claude.cmd` (npm's shim) in each `PATH` entry; the installer's target is
//! `~\.local\bin\claude.exe`; the `PATH` is this process's own (PowerShell's profile is not asked: a `PATH` that only
//! the profile extends is not seen here, though the terminals see it).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;

use crate::proc::{self, ProcError, Spec};

/// Timeout of a CLI call (ADR-0012).
pub const TIMEOUT: Duration = Duration::from_secs(10);
/// Output kept of a CLI call (ADR-0012).
pub const MAX_OUTPUT: usize = 2 * 1024 * 1024;

/// Where `claude` was found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Discovery {
    Found {
        path: String,
        source: Source,
    },
    /// Not found; with a configured path, that path.
    NotFound {
        configured: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Setting,
    Path,
    Installer,
}

/// Where `claude` runs: here, or on the host from the Flatpak (T-PUB-07a).
fn is_executable(p: &Path) -> bool {
    crate::platform::host::is_executable(p)
}

/// Finds `claude`: `configured` (global `claude.path`), else on `search_path`, else `installed`.
pub fn discover_in(
    configured: Option<&str>,
    search_path: &OsStr,
    installed: Option<&Path>,
) -> Discovery {
    if let Some(c) = configured.filter(|c| !c.is_empty()) {
        return if Path::new(c).is_absolute() && is_executable(Path::new(c)) {
            Discovery::Found {
                path: c.to_owned(),
                source: Source::Setting,
            }
        } else {
            Discovery::NotFound {
                configured: Some(c.to_owned()),
            }
        };
    }
    if let Some(p) = std::env::split_paths(search_path)
        .filter(|d| d.is_absolute())
        .flat_map(|d| CLAUDE_NAMES.iter().map(move |n| d.join(n)))
        .find(|p| is_executable(p))
    {
        return Discovery::Found {
            path: p.to_string_lossy().into_owned(),
            source: Source::Path,
        };
    }
    if let Some(p) = installed.filter(|p| is_executable(p)) {
        return Discovery::Found {
            path: p.to_string_lossy().into_owned(),
            source: Source::Installer,
        };
    }
    Discovery::NotFound { configured: None }
}

/// The file names `claude` is looked for by in each `PATH` entry.
#[cfg(unix)]
const CLAUDE_NAMES: &[&str] = &["claude"];
#[cfg(windows)]
const CLAUDE_NAMES: &[&str] = &["claude.exe", "claude.cmd"];

/// The login shell's `PATH`, asked once per run (the profile may extend it); the process's own `PATH` when the shell
/// does not answer. On macOS the shell is asked as an interactive login shell first (`-l -i`, TASK-000122): a `PATH`
/// set only in `~/.zshrc` (nvm, Homebrew set up there) is seen as the terminals see it; should that shell not answer
/// in time (an rc file that waits for input), the login shell's alone.
pub fn login_path() -> std::ffi::OsString {
    // Windows: this process's own (see the module's notes).
    #[cfg(windows)]
    {
        crate::child_env::var_os("PATH").unwrap_or_default()
    }
    #[cfg(unix)]
    {
        static CACHED: OnceLock<std::ffi::OsString> = OnceLock::new();
        CACHED
            .get_or_init(|| {
                let shell = crate::pty::session::passwd_shell();
                let home = crate::xdg::home();
                let cwd = home.as_deref().unwrap_or(Path::new("/"));
                let interactive = cfg!(target_os = "macos")
                    .then(|| shell_path(&shell, cwd, &["-l", "-i", "-c"], Duration::from_secs(3)))
                    .flatten();
                interactive
                    .or_else(|| shell_path(&shell, cwd, &["-l", "-c"], Duration::from_secs(5)))
                    .unwrap_or_else(|| crate::child_env::var_os("PATH").unwrap_or_default())
            })
            .clone()
    }
}

/// `$PATH` as `shell` started with `flags` (ending in `-c`) prints it; None when it does not answer in time.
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
    let out = proc::run(&Spec {
        program: shell.as_os_str(),
        args,
        cwd,
        env: vec![],
        env_remove: vec![],
        timeout,
        max_stdout: 64 * 1024,
    });
    // The profile may print things: the value is between the markers.
    out.ok()
        .and_then(|o| {
            let text = String::from_utf8_lossy(&o.stdout).into_owned();
            let start = text.find(marker)? + marker.len();
            let end = start + text[start..].find(marker)?;
            Some(std::ffi::OsString::from(&text[start..end]))
        })
        .filter(|p| !p.is_empty())
}

/// The official installer's target under the home folder.
#[cfg(unix)]
const INSTALLED: &str = ".local/bin/claude";
#[cfg(windows)]
const INSTALLED: &str = ".local\\bin\\claude.exe";

/// [`discover_in`] with the global settings, the login shell's `PATH` and `~/.local/bin/claude`.
pub fn discover(configured: Option<&str>) -> Discovery {
    let installed = crate::xdg::home().map(|h| h.join(INSTALLED));
    discover_in(configured, &login_path(), installed.as_deref())
}

/// Runs `claude` (absolute path) with `args`, in the home folder, off nothing (callers use `spawn_blocking`).
pub fn run(claude: &Path, args: &[&str]) -> Result<proc::Output, ProcError> {
    run_capped(claude, args, MAX_OUTPUT)
}

/// [`run`] with another output cap.
pub fn run_capped(claude: &Path, args: &[&str], cap: usize) -> Result<proc::Output, ProcError> {
    let home = crate::xdg::home();
    let cwd = home.as_deref().unwrap_or(Path::new("/"));
    let path = login_path();
    let path = path.to_string_lossy();
    proc::run(&Spec {
        program: claude.as_os_str(),
        args: args.iter().map(OsStr::new).collect(),
        cwd,
        // Node-based CLIs find `node` through PATH: the login shell's.
        env: vec![("PATH", &path), ("NO_COLOR", "1")],
        env_remove: vec![],
        timeout: TIMEOUT,
        max_stdout: cap,
    })
}

/// The first version number in `claude --version` output ("2.1.331 (Claude Code)" → "2.1.331").
pub fn parse_version(out: &str) -> Option<String> {
    out.split_whitespace()
        .map(|w| w.trim_start_matches('v'))
        .find(|w| {
            w.split('.').count() >= 2
                && w.split('.')
                    .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        })
        .map(str::to_owned)
}

/// What Settings shows about the CLI (AC-M10-01).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeInfo {
    pub discovery: Discovery,
    pub version: Option<String>,
    /// Why the version could not be read.
    pub problem: Option<String>,
}

pub fn info(configured: Option<&str>) -> ClaudeInfo {
    let discovery = discover(configured);
    let Discovery::Found { path, .. } = &discovery else {
        return ClaudeInfo {
            discovery,
            version: None,
            problem: None,
        };
    };
    let (version, problem) = version_at(Path::new(path));
    ClaudeInfo {
        discovery,
        version,
        problem,
    }
}

/// The version of the `claude` at `claude`, or why it could not be read.
pub fn version_at(claude: &Path) -> (Option<String>, Option<String>) {
    match run(claude, &["--version"]) {
        Ok(o) if o.success() => match parse_version(&String::from_utf8_lossy(&o.stdout)) {
            Some(v) => (Some(v), None),
            None => (None, Some("its version could not be read".to_owned())),
        },
        Ok(o) => (None, Some(failure(&o))),
        Err(e) => (None, Some(e.to_string())),
    }
}

fn failure(o: &proc::Output) -> String {
    let line = o.stderr_line();
    match o.code {
        Some(code) if line.is_empty() => format!("it exited with code {code}"),
        Some(code) => format!("it exited with code {code}: {line}"),
        None => "it was ended by a signal".to_owned(),
    }
}

/// The result of "Test" (AC-M10-01).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeTest {
    pub ok: bool,
    pub message: String,
}

/// Runs `claude agents --json` and says whether it answered with a list.
pub fn test(configured: Option<&str>) -> ClaudeTest {
    match discover(configured) {
        Discovery::Found { path, .. } => test_at(Path::new(&path)),
        Discovery::NotFound { .. } => ClaudeTest {
            ok: false,
            message: "Claude Code was not found.".into(),
        },
    }
}

/// "Test" with the `claude` at `claude`: understood the way the Agents widget reads it (`agents::parse`), else the
/// same "not understood" message with the CLI's version (M10-03).
pub fn test_at(claude: &Path) -> ClaudeTest {
    match run(claude, &["agents", "--json"]) {
        Ok(o) if o.success() => match crate::agents::parse(&o.stdout) {
            Ok(list) => ClaudeTest {
                ok: true,
                message: format!(
                    "claude agents --json answered: {} session{}.",
                    list.len(),
                    if list.len() == 1 { "" } else { "s" }
                ),
            },
            Err(why) => ClaudeTest {
                ok: false,
                message: crate::agents::not_understood(&crate::agents::named(claude), &why),
            },
        },
        Ok(o) => ClaudeTest {
            ok: false,
            message: format!("claude agents --json failed: {}.", failure(&o)),
        },
        Err(e) => ClaudeTest {
            ok: false,
            message: format!("claude agents --json failed: {e}."),
        },
    }
}

/// The global `claude.path` (never a project's).
pub fn configured_path() -> Option<String> {
    let dir = crate::paths::config_dir()?;
    let mut notices = Vec::new();
    crate::settings::load_global(&crate::settings::global_settings_path(&dir), &mut notices)
        .claude
        .path
}

#[tauri::command]
pub async fn claude_info() -> crate::error::AppResult<ClaudeInfo> {
    tauri::async_runtime::spawn_blocking(|| info(configured_path().as_deref()))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))
}

#[tauri::command]
pub async fn claude_test() -> crate::error::AppResult<ClaudeTest> {
    tauri::async_runtime::spawn_blocking(|| test(configured_path().as_deref()))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))
}

/// The upper terminal's AI tool (T-INV-11, DEC-000013 `claude_install`, D-023 amended): whether the pane starts a
/// terminal or shows the Kodare logo and "Choose AI tool". Asking never installs anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AiToolState {
    /// The tool is found (or `claude.path` names it): the upper terminal starts it.
    Ready,
    /// It is not found: the pane shows the logo and "Choose AI tool" instead of a terminal.
    Missing,
    /// The upper terminal is a plain shell (`claude.autoStart` off, a shell Kodare cannot start it in, an unusable
    /// `claude.path`: the spawn says why).
    Off,
}

/// One AI tool the upper pane offers (today Claude Code only; a later CLI tool is one more entry).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTool {
    pub id: String,
    pub name: String,
    pub installed: bool,
    /// Kodare may run the tool's official installer on the user's click (`claude.autoInstall`).
    pub can_install: bool,
    /// What the user can run to install it by hand.
    pub install_command: String,
}

/// What `ai_tool_status` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolStatus {
    pub state: AiToolState,
    pub tools: Vec<AiTool>,
}

/// The upper pane's state from the global settings, the shell and a discovery (injected for tests).
pub fn ai_tool_status_with(
    settings: &crate::settings::ClaudeSettings,
    shell: &Path,
    discover: impl FnOnce() -> Discovery,
) -> AiToolStatus {
    let state = match crate::pty::claude::launch(settings, shell) {
        crate::pty::claude::Launch::Command(_) => {
            let configured = settings.path.as_deref().is_some_and(|p| !p.is_empty());
            if configured || matches!(discover(), Discovery::Found { .. }) {
                AiToolState::Ready
            } else {
                AiToolState::Missing
            }
        }
        _ => AiToolState::Off,
    };
    AiToolStatus {
        state,
        tools: vec![AiTool {
            id: "claude".into(),
            name: "Claude Code".into(),
            installed: state == AiToolState::Ready,
            can_install: settings.auto_install,
            // Anthropic's installer for this platform: PowerShell's on Windows, as the launcher runs (TASK-000132).
            install_command: if cfg!(windows) {
                "irm https://claude.ai/install.ps1 | iex".to_owned()
            } else {
                format!("curl -fsSL {} | bash", crate::pty::claude::INSTALL_URL)
            },
        }],
    }
}

/// Whether the upper terminal can start Claude Code, or shows "Choose AI tool" (T-INV-11). Found the way the
/// launcher looks: `claude.path`, the login shell's `PATH`, `~/.local/bin/claude`.
#[tauri::command]
pub async fn ai_tool_status() -> crate::error::AppResult<AiToolStatus> {
    tauri::async_runtime::spawn_blocking(|| {
        let config = crate::paths::config_dir();
        let loaded = crate::settings::load(config.as_deref(), None);
        let shell = loaded
            .settings
            .terminal
            .shell
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(crate::pty::session::passwd_shell);
        ai_tool_status_with(&loaded.settings.claude, &shell, || discover(None))
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))
}
