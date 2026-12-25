//! `kodare statusline`: the command Claude Code runs as its statusline once the user has installed
//! it.
//! - It writes the usage limits of the JSON on stdin to
//!   `$XDG_RUNTIME_DIR/kodare/claude-usage.json`, then runs the user's previous statusline command
//!   with the same input, passing on its output and exit code.
//! - It never fails the statusline: a snapshot that cannot be written is skipped silently, as
//!   stderr would reach Claude Code's screen.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use kodare_core::files;
use kodare_core::process::{self, Spec};
use serde_json::{Map, Value};

use crate::private_file::{read_private, write_json};

/// In bytes; more is not parsed.
pub const MAX_INPUT: usize = 1024 * 1024;
pub const SNAPSHOT_DIR: &str = "kodare";
pub const SNAPSHOT_FILE: &str = "claude-usage.json";
/// The user's previous statusline, as the install recorded it.
pub const PREVIOUS_FILE: &str = "statusline.json";
pub const SNAPSHOT_VERSION: u32 = 1;
/// Then the previous command's process group is killed.
pub const CHAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
/// Set for the previous command, so a chain that leads back here stops.
const DEPTH_ENV: &str = "KODARE_STATUSLINE";

#[derive(Debug, Clone, PartialEq)]
pub enum Parsed {
    /// Not JSON, or too large: nothing is written.
    Invalid,
    /// No subscription limits, or no response yet: the previous snapshot stays.
    NoLimits,
    Snapshot(Value),
}

/// A number, or a string of at most 100 characters.
fn plain(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Number(n)) => Value::Number(n.clone()),
        Some(Value::String(s)) if s.len() <= 100 => Value::String(s.clone()),
        _ => Value::Null,
    }
}

/// As [`plain`]; what is no number is unknown.
fn figure(v: Option<&Value>) -> Value {
    number(v).map_or(Value::Null, |_| plain(v))
}

/// Everything but the limits.
fn session_part(root: &Map<String, Value>, now_ms: i64) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("version".into(), SNAPSHOT_VERSION.into());
    m.insert("capturedAt".into(), now_ms.into());
    m.insert("sessionId".into(), plain(root.get("session_id")));
    m.insert(
        "model".into(),
        plain(root.get("model").and_then(|v| v.get("display_name"))),
    );
    m.insert(
        "effort".into(),
        plain(root.get("effort").and_then(|v| v.get("level"))),
    );
    m.insert(
        "contextUsed".into(),
        figure(
            root.get("context_window")
                .and_then(|v| v.get("used_percentage")),
        ),
    );
    m
}

fn window(v: Option<&Value>) -> Value {
    let Some(Value::Object(o)) = v else {
        return Value::Null;
    };
    let mut m = Map::new();
    m.insert("usedPercentage".into(), figure(o.get("used_percentage")));
    m.insert("resetsAt".into(), figure(o.get("resets_at")));
    m.into()
}

/// Captured at `now_ms`.
pub fn parse(input: &[u8], now_ms: i64) -> Parsed {
    if input.len() > MAX_INPUT {
        return Parsed::Invalid;
    }
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(input) else {
        return Parsed::Invalid;
    };
    let Some(Value::Object(limits)) = root.get("rate_limits") else {
        return Parsed::NoLimits;
    };
    let (five, seven) = (
        window(limits.get("five_hour")),
        window(limits.get("seven_day")),
    );
    if five.is_null() && seven.is_null() {
        return Parsed::NoLimits;
    }
    let mut m = session_part(&root, now_ms);
    m.insert("fiveHour".into(), five);
    m.insert("sevenDay".into(), seven);
    Parsed::Snapshot(m.into())
}

/// None without an absolute runtime folder.
pub fn snapshot_path(runtime_dir: Option<&Path>) -> Option<PathBuf> {
    runtime_dir
        .filter(|d| d.is_absolute())
        .map(|d| d.join(SNAPSHOT_DIR).join(SNAPSHOT_FILE))
}

pub fn write_snapshot(path: &Path, snapshot: &Value) -> std::io::Result<()> {
    write_json(path, snapshot)
}

/// Kodare's install record `<config>/statusline.json`: only when the folder and the file are the
/// user's own, writable by nobody else, and it is a regular file of at most 64 KiB, not through a
/// link.
pub fn read_record(dir: &Path) -> Option<Value> {
    const WRITABLE: u32 = 0o022;
    if !files::is_own(&fs::symlink_metadata(dir).ok()?, WRITABLE) {
        return None;
    }
    let record = files::read_own(&dir.join(PREVIOUS_FILE), WRITABLE, 64 * 1024);
    serde_json::from_slice(&record.ok()?).ok()
}

/// From [`read_record`], whose checks matter: the command runs through a shell in every Claude Code
/// session.
pub fn previous_command(config_dir: Option<&Path>) -> Option<String> {
    let v = read_record(config_dir?)?;
    let prev = v.get("previous")?;
    if prev.get("type").and_then(Value::as_str) != Some("command") {
        return None;
    }
    prev.get("command")
        .and_then(Value::as_str)
        .filter(|c| !c.trim().is_empty())
        .map(str::to_owned)
}

/// Runs `command` through `sh -c`, with `input` and then the rest of `stdin` on its stdin and its
/// stdout to `out`. Returns its exit code; 1 when it could not run or was killed by a signal.
pub fn chain(
    command: &str,
    input: &[u8],
    rest: impl Read + Send + 'static,
    out: &mut impl Write,
) -> i32 {
    chain_within(command, input, rest, out, CHAIN_TIMEOUT)
}

/// With its time limit, for the tests.
pub fn chain_within(
    command: &str,
    input: &[u8],
    rest: impl Read + Send + 'static,
    out: &mut impl Write,
    timeout: std::time::Duration,
) -> i32 {
    // The shell Claude Code runs commands with: `sh` here, Git Bash on Windows.
    #[cfg(unix)]
    let shell = std::path::PathBuf::from("/bin/sh");
    #[cfg(windows)]
    let Some(shell) = git_bash() else {
        return 1;
    };
    let args = vec!["-c".as_ref(), command.as_ref()];
    // In the folder Claude Code runs us in; after the timeout the whole group is ended.
    let spec = Spec {
        env: vec![(DEPTH_ENV, "1".as_ref())],
        ..Spec::new(&shell, args, Path::new(""), timeout, usize::MAX)
    };
    let code = process::pipe_through(&spec, input, rest, out);
    code.ok().flatten().unwrap_or(1)
}

/// The shell Claude Code runs commands with on Windows: `CLAUDE_CODE_GIT_BASH_PATH` when it names a
/// file, else the `bash.exe` of the Git on `PATH`, else `%ProgramFiles%\Git\bin\bash.exe`.
#[cfg(windows)]
pub fn git_bash() -> Option<PathBuf> {
    git_bash_from(
        std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH"),
        std::env::var_os("PATH"),
        std::env::var_os("ProgramFiles"),
        |p| p.is_file(),
    )
}

/// Over the given variables and file test, for the tests.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn git_bash_from(
    claude_bash: Option<std::ffi::OsString>,
    path: Option<std::ffi::OsString>,
    program_files: Option<std::ffi::OsString>,
    is_file: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if let Some(bash) = crate::xdg::absolute(claude_bash).filter(|b| is_file(b)) {
        return Some(bash);
    }
    for dir in process::windows_path_dirs(path) {
        if !is_file(&dir.join("git.exe")) {
            continue;
        }
        let up = |n: usize| {
            dir.ancestors()
                .nth(n)
                .map(|d| d.join("bin").join("bash.exe"))
        };
        let found = [Some(dir.join("bash.exe")), up(1), up(2)]
            .into_iter()
            .flatten()
            .find(|b| is_file(b));
        if found.is_some() {
            return found;
        }
    }
    program_files
        .map(|p| PathBuf::from(p).join("Git").join("bin").join("bash.exe"))
        .filter(|b| is_file(b))
}

/// Over explicit inputs, for the tests; returns the exit code.
pub fn run(
    stdin: impl Read + Send + 'static,
    runtime_dir: Option<&Path>,
    config_dir: Option<&Path>,
    now_ms: i64,
    out: &mut impl Write,
) -> i32 {
    run_in_pty(stdin, runtime_dir, config_dir, None, now_ms, out)
}

/// The session's own part: id, model, effort and context used, never the account-wide limits. None
/// without a session id.
pub fn session_snapshot(input: &[u8], now_ms: i64) -> Option<Value> {
    if input.len() > MAX_INPUT {
        return None;
    }
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(input) else {
        return None;
    };
    let m = session_part(&root, now_ms);
    m["sessionId"].is_string().then(|| m.into())
}

/// In the terminal `pty_id` of a running Kodare the session's own snapshot also goes to that
/// terminal's usage file, so each project shows its own session's.
pub fn run_in_pty(
    mut stdin: impl Read + Send + 'static,
    runtime_dir: Option<&Path>,
    config_dir: Option<&Path>,
    pty_id: Option<&str>,
    now_ms: i64,
    out: &mut impl Write,
) -> i32 {
    let mut input = Vec::new();
    let _ = (&mut stdin)
        .take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut input);
    if let (Parsed::Snapshot(s), Some(path)) = (parse(&input, now_ms), snapshot_path(runtime_dir)) {
        let _ = write_snapshot(&path, &s);
    }
    if let Some(path) = pty_id
        .and_then(|id| crate::claude_hooks::live_file(runtime_dir, id, crate::claude_hooks::USAGE))
    {
        if let Some(s) = session_snapshot(&input, now_ms) {
            let _ = write_snapshot(&path, &s);
        }
    }
    // A chain back into `kodare statusline` stops here.
    if std::env::var_os(DEPTH_ENV).is_some() {
        return 0;
    }
    match previous_command(config_dir) {
        Some(command) => chain(&command, &input, stdin, out),
        None => 0,
    }
}

pub fn main() -> i32 {
    let runtime = crate::platform::runtime_dir();
    let config = crate::xdg::config_dir();
    let mut out = std::io::stdout().lock();
    let pty = std::env::var(crate::claude_hooks::PTY_ID_ENV).ok();
    let code = run_in_pty(
        std::io::stdin(),
        runtime.as_deref(),
        config.as_deref(),
        pty.as_deref(),
        kodare_core::time::now_ms(),
        &mut out,
    );
    let _ = out.flush();
    code
}

/// As the statusbar reads it, with Claude Code's own values.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub captured_at: i64,
    pub session_id: Option<String>,
    pub five_hour: Option<UsageWindow>,
    pub seven_day: Option<UsageWindow>,
    /// As Claude Code gave it.
    pub model: Option<String>,
    pub effort: Option<String>,
    pub context_used: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub used_percentage: Option<f64>,
    /// Seconds since the epoch; a string is taken when it holds a number.
    pub resets_at: Option<f64>,
}

fn number(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
    .filter(|n: &f64| n.is_finite())
}

/// At most 100 characters, else None.
fn short(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str)
        .map(|s| s.chars().take(100).collect())
}

fn usage_window(v: Option<&Value>) -> Option<UsageWindow> {
    let o = v?.as_object()?;
    Some(UsageWindow {
        used_percentage: number(o.get("usedPercentage")),
        resets_at: number(o.get("resetsAt")),
    })
}

/// At most 64 KiB, with [`read_private`]'s checks. None: the statusbar shows N/A.
pub fn read_snapshot(path: &Path) -> Option<UsageSnapshot> {
    let bytes = read_private(path, 64 * 1024)?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    if v.get("version").and_then(Value::as_u64) != Some(u64::from(SNAPSHOT_VERSION)) {
        return None;
    }
    Some(UsageSnapshot {
        captured_at: v.get("capturedAt").and_then(Value::as_i64)?,
        session_id: v
            .get("sessionId")
            .and_then(Value::as_str)
            .map(|s| s.chars().take(100).collect()),
        five_hour: usage_window(v.get("fiveHour")),
        seven_day: usage_window(v.get("sevenDay")),
        model: short(v.get("model")),
        effort: short(v.get("effort")),
        context_used: number(v.get("contextUsed")),
    })
}
