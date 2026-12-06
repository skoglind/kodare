//! `kodare statusline` (REQ-USE-01, -02; ADR-0014; AC-M13-01, -02; T-M13-01): the command Claude Code runs as its
//! statusline once the user installed it (T-M13-02). Headless, no window.
//!
//! 1. Reads the statusline JSON Claude Code pipes to stdin (at most [`MAX_INPUT`] bytes are parsed).
//! 2. When it carries `rate_limits.five_hour` / `seven_day`, writes a snapshot — those values, `session_id` and the
//!    capture time — to `$XDG_RUNTIME_DIR/kodare/claude-usage.json` (folder 0700, file 0600, atomic rename). Missing
//!    `rate_limits` leaves the previous snapshot as it is; invalid JSON writes nothing.
//! 3. Runs the statusline command the user had before (stored by the install in `<config>/statusline.json` as the
//!    previous `statusLine` value) through `sh -c` with the same stdin, passing its stdout and exit code through.
//!    Without one it prints nothing and exits 0.
//!
//! This file has no dependency on the rest of the app except `crate::xdg`: the `kodare-statusline` binary includes it
//! directly (D-090). `usage_read` (the statusbar's command) is in `usage.rs`.
//!
//! Only documented fields are read; values are kept as given when they are numbers or short strings. Nothing here
//! ever fails the statusline: a snapshot that cannot be written is skipped silently (stderr would reach Claude Code's
//! screen), and the previous command still runs.

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use kodare_core::platform::os::{DirBuilderExt, OpenOptionsExt};
use kodare_core::platform::sys;
use serde_json::{Map, Value};

/// The statusline input parsed at most.
pub const MAX_INPUT: usize = 1024 * 1024;
pub const SNAPSHOT_DIR: &str = "kodare";
pub const SNAPSHOT_FILE: &str = "claude-usage.json";
/// Kodare's record of the user's previous statusline (written by the install, T-M13-02).
pub const PREVIOUS_FILE: &str = "statusline.json";
pub const SNAPSHOT_VERSION: u32 = 1;
/// The previous command's time limit; then its process group is killed.
pub const CHAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
/// Set for the previous command, so a chain that leads back to `kodare statusline` stops there.
const DEPTH_ENV: &str = "KODARE_STATUSLINE";

/// What the input says about usage.
#[derive(Debug, Clone, PartialEq)]
pub enum Parsed {
    /// Not JSON (or too large): nothing is written.
    Invalid,
    /// No `rate_limits` (no subscription limits, no response yet): the previous snapshot stays.
    NoLimits,
    Snapshot(Value),
}

/// A limit's value as given: a number, or a string of at most 100 characters.
fn plain(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Number(n)) => Value::Number(n.clone()),
        Some(Value::String(s)) if s.len() <= 100 => Value::String(s.clone()),
        _ => Value::Null,
    }
}

fn window(v: Option<&Value>) -> Value {
    let Some(Value::Object(o)) = v else {
        return Value::Null;
    };
    let mut m = Map::new();
    m.insert("usedPercentage".into(), plain(o.get("used_percentage")));
    m.insert("resetsAt".into(), plain(o.get("resets_at")));
    m.into()
}

/// The snapshot of a statusline input, captured at `now_ms`.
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
    let mut m = Map::new();
    m.insert("version".into(), SNAPSHOT_VERSION.into());
    m.insert("capturedAt".into(), now_ms.into());
    m.insert("sessionId".into(), plain(root.get("session_id")));
    m.insert("fiveHour".into(), five);
    m.insert("sevenDay".into(), seven);
    // For the Claude widget (F14-18): the model's name, the effort level and how full the context is.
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
        plain(
            root.get("context_window")
                .and_then(|v| v.get("used_percentage")),
        ),
    );
    Parsed::Snapshot(m.into())
}

/// Owned by this user, with none of the `forbidden` permission bits (Windows: in the user's profile, private by its
/// ACL, [`kodare_core::platform::os::private_owner_ok`]).
fn private(meta: &fs::Metadata, forbidden: u32) -> bool {
    use kodare_core::platform::os;
    os::private_owner_ok(meta) && os::mode_of(meta) & forbidden == 0
}

/// `$XDG_RUNTIME_DIR/kodare/claude-usage.json` (None without an absolute runtime directory).
pub fn snapshot_path(runtime_dir: Option<&Path>) -> Option<PathBuf> {
    runtime_dir
        .filter(|d| d.is_absolute())
        .map(|d| d.join(SNAPSHOT_DIR).join(SNAPSHOT_FILE))
}

/// Makes sure `dir` is a private plain folder of this user's (created 0700 when missing) inside a private parent
/// folder: the runtime folder and ours must be the user's own and closed to others (XDG; F-M12-S-05). Neither may be
/// a link.
pub fn private_dir(dir: &Path) -> std::io::Result<()> {
    let parent = dir
        .parent()
        .ok_or_else(|| std::io::Error::other("no parent folder"))?;
    if !fs::symlink_metadata(parent).is_ok_and(|m| m.is_dir() && private(&m, 0o077)) {
        return Err(std::io::Error::other("the parent folder is not private"));
    }
    match fs::symlink_metadata(dir) {
        Ok(m) if m.file_type().is_symlink() || !m.is_dir() || !private(&m, 0o077) => Err(
            std::io::Error::other("the folder is not a private plain folder"),
        ),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::DirBuilder::new().mode(0o700).create(dir)
        }
        Err(e) => Err(e),
    }
}

/// Writes `bytes` to `path` atomically (a new temporary file, then a rename), mode 0600 (a umask can only take bits
/// away), in a folder [`private_dir`] accepts (created when missing).
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("no folder"))?;
    private_dir(dir)?;
    let name = path
        .file_name()
        .ok_or_else(|| std::io::Error::other("no file name"))?
        .to_string_lossy();
    let tmp = dir.join(format!(".{name}.tmp-{}", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(sys::O_NOFOLLOW)
            .open(&tmp)?;
        f.write_all(bytes)?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Writes `snapshot` to `path` atomically, mode 0600, in a 0700 folder that must not be a link.
pub fn write_snapshot(path: &Path, snapshot: &Value) -> std::io::Result<()> {
    write_private(
        path,
        &serde_json::to_vec(snapshot).map_err(std::io::Error::other)?,
    )
}

/// The bytes of `path` when it is a regular file of this user's (not through a link, no FIFO to block on), closed to
/// others, of at most `max` bytes, in a private folder; None otherwise or when there is none.
pub fn read_private(path: &Path, max: u64) -> Option<Vec<u8>> {
    let dir = path.parent()?;
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && private(&m, 0o077)) {
        return None;
    }
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(sys::O_NOFOLLOW | sys::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !private(&meta, 0o077) || meta.len() > max {
        return None;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

/// Kodare's install record `<config>/statusline.json`, read only when the folder and the file are the user's own and
/// writable by nobody else, the file is a regular file (not through a link, no FIFO to block on) of at most 64 KiB
/// (F-M12-S-04). The hook and Install / Remove both read it this way (F-M13-S-07); None otherwise.
pub fn read_record(dir: &Path) -> Option<Value> {
    if !private(&fs::symlink_metadata(dir).ok()?, 0o022) {
        return None;
    }
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(sys::O_NOFOLLOW | sys::O_NONBLOCK)
        .open(dir.join(PREVIOUS_FILE))
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !private(&meta, 0o022) || meta.len() > 64 * 1024 {
        return None;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// The previous statusline command from `<config>/statusline.json` (`{"previous": {"type": "command", "command":
/// "…"}}`); None when there is none or it is not a command. The command runs through a shell in every Claude Code
/// session: the record is read by [`read_record`]'s checks.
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

/// Runs `command` through `sh -c` with `input` (then the rest of `stdin`) on its stdin; its stdout goes to `out`.
/// The exit code is the command's (1 when it could not run or was killed by a signal).
pub fn chain(
    command: &str,
    input: &[u8],
    rest: impl Read + Send + 'static,
    out: &mut impl Write,
) -> i32 {
    chain_within(command, input, rest, out, CHAIN_TIMEOUT)
}

/// [`chain`] with its time limit (tests).
pub fn chain_within(
    command: &str,
    input: &[u8],
    rest: impl Read + Send + 'static,
    out: &mut impl Write,
    timeout: std::time::Duration,
) -> i32 {
    // Without the AppImage's additions (T-INV-12, PLAT-03): `'<appimage>' statusline` runs through AppRun again.
    let mut env = crate::child_env::current();
    env.push((DEPTH_ENV.into(), Some("1".into())));
    // The shell Claude Code ran the command with: `sh` here, Git Bash on Windows (none there: it cannot run).
    #[cfg(unix)]
    let shell = std::path::PathBuf::from("/bin/sh");
    #[cfg(windows)]
    let Some(shell) = git_bash() else {
        return 1;
    };
    // Here, or on the host from the Flatpak, where Claude Code and the user's command are (T-PUB-07a, D-entry of
    // TASK-000044: it gets the host's session environment, not Claude Code's).
    let launch =
        crate::platform::host::launch(shell.as_os_str(), &["-c".into(), command.into()], None, env);
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    for (key, value) in &launch.env {
        match value {
            Some(v) => cmd.env(key, v),
            None => cmd.env_remove(key),
        };
    }
    // Its own process group, killed with us (F-M12-S-08): nothing is left running when Claude Code ends the hook.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            cmd.pre_exec(|| {
                libc::setpgid(0, 0);
                crate::platform::process::die_with_parent();
                Ok(())
            });
        }
    }
    // Windows: no console window of its own; the group is a job object (below), which also ends with this process.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // CREATE_NO_WINDOW
    let Ok(mut child) = cmd.spawn() else {
        return 1;
    };
    // A command still running after the timeout is ended with its whole group. The watchdog waits on a channel, so it
    // ends the moment the command does (F-M13-A-03).
    #[cfg(unix)]
    let kill_group = {
        let group = child.id() as libc::pid_t;
        // SAFETY: a negative pid names the child's own process group.
        move || unsafe {
            libc::kill(-group, libc::SIGKILL);
        }
    };
    #[cfg(windows)]
    let kill_group = {
        let Ok(tree) = kodare_core::platform::os::ProcessTree::new()
            .and_then(|t| t.add(child.id()).map(|()| t))
        else {
            let _ = child.kill();
            let _ = child.wait();
            return 1;
        };
        move || tree.kill()
    };
    let (done, finished) = std::sync::mpsc::channel::<()>();
    let watchdog = std::thread::spawn(move || {
        if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = finished.recv_timeout(timeout) {
            kill_group();
        }
    });
    let mut stdin = child.stdin.take();
    let input = input.to_vec();
    // Fed on its own thread, so a command that writes before it reads cannot deadlock against us.
    let feeder = std::thread::spawn(move || {
        if let Some(s) = stdin.as_mut() {
            let mut rest = rest;
            let _ = s.write_all(&input);
            let _ = std::io::copy(&mut rest, s);
        }
        drop(stdin);
    });
    if let Some(mut stdout) = child.stdout.take() {
        let _ = std::io::copy(&mut stdout, out);
    }
    let code = match child.wait() {
        Ok(status) => status.code().unwrap_or(1),
        Err(_) => 1,
    };
    let _ = done.send(());
    let _ = watchdog.join();
    // The feeder is not waited for: it may still be copying a stdin the command never read.
    drop(feeder);
    code
}

/// Git for Windows' `bash.exe`, the shell Claude Code runs commands with on Windows (TASK-000132): Claude Code's own
/// `CLAUDE_CODE_GIT_BASH_PATH` when it names a file, else the `bash.exe` of the Git found on `PATH` (`<git>\cmd` or
/// `<git>\bin` or `<git>\mingw64\bin` there), else `%ProgramFiles%\Git\bin\bash.exe`. None without Git for Windows.
#[cfg(windows)]
pub fn git_bash() -> Option<PathBuf> {
    git_bash_from(
        std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH"),
        std::env::var_os("PATH"),
        std::env::var_os("ProgramFiles"),
        |p| p.is_file(),
    )
}

/// [`git_bash`] over the given variables and file test (tests).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn git_bash_from(
    claude_bash: Option<std::ffi::OsString>,
    path: Option<std::ffi::OsString>,
    program_files: Option<std::ffi::OsString>,
    is_file: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if let Some(bash) = claude_bash.map(PathBuf::from).filter(|b| is_file(b)) {
        return Some(bash);
    }
    // Windows' `PATH` separator; the entries are folders (quotes around one are allowed and dropped).
    let path = path.unwrap_or_default();
    for dir in path.to_string_lossy().split(';') {
        let dir = Path::new(dir.trim().trim_matches('"'));
        if dir.as_os_str().is_empty() || !is_file(&dir.join("git.exe")) {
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

/// The whole command over explicit inputs (tests): returns the exit code.
pub fn run(
    stdin: impl Read + Send + 'static,
    runtime_dir: Option<&Path>,
    config_dir: Option<&Path>,
    now_ms: i64,
    out: &mut impl Write,
) -> i32 {
    run_in_pty(stdin, runtime_dir, config_dir, None, now_ms, out)
}

/// The session's own part of a statusline input (H7, T-HOOK-02): `session_id`, model, effort and context used —
/// never the account-wide `rate_limits`. None unless it is a JSON object with a session id.
pub fn session_snapshot(input: &[u8], now_ms: i64) -> Option<Value> {
    if input.len() > MAX_INPUT {
        return None;
    }
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(input) else {
        return None;
    };
    let session = plain(root.get("session_id"));
    if !session.is_string() {
        return None;
    }
    let mut m = Map::new();
    m.insert("version".into(), SNAPSHOT_VERSION.into());
    m.insert("capturedAt".into(), now_ms.into());
    m.insert("sessionId".into(), session);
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
        plain(
            root.get("context_window")
                .and_then(|v| v.get("used_percentage")),
        ),
    );
    Some(m.into())
}

/// [`run`] in the Claude terminal `pty_id` of a running Kodare (`KODARE_PTY_ID`, T-HOOK-02): the session's own
/// snapshot also goes to that terminal's usage file, so each project shows its own session's model and context (H7).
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

/// `kodare statusline`: the process entry (before Tauri starts).
pub fn main() -> i32 {
    let runtime = crate::platform::runtime_dir();
    let config = crate::xdg::config_dir();
    let mut out = std::io::stdout().lock();
    let pty = std::env::var("KODARE_PTY_ID").ok();
    let code = run_in_pty(
        std::io::stdin(),
        runtime.as_deref(),
        config.as_deref(),
        pty.as_deref(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as i64),
        &mut out,
    );
    let _ = out.flush();
    code
}

/// The usage snapshot as the statusbar reads it (`usage_read`, T-M13-03). Values as Claude Code gave them.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub captured_at: i64,
    pub session_id: Option<String>,
    pub five_hour: Option<UsageWindow>,
    pub seven_day: Option<UsageWindow>,
    /// The model's display name, the effort level and the context used (%), as Claude Code gave them (F14-18).
    pub model: Option<String>,
    pub effort: Option<String>,
    pub context_used: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub used_percentage: Option<f64>,
    /// Seconds since the epoch, as Claude Code reports it (a number; a string is taken when it holds one).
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

/// A short text value (at most 100 characters), else None.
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

/// Reads the snapshot at `path`: only a regular file of this user's, in a private folder, at most 64 KiB; None
/// otherwise or when there is none (the statusbar then shows N/A).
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

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    #[test]
    fn git_bash_is_claude_codes_then_the_one_beside_git_then_the_default_install() {
        let files =
            |list: &'static [&'static str]| move |p: &Path| list.iter().any(|f| Path::new(f) == p);
        let path = Some(r#"relative;"C:\Program Files\Git\cmd";C:\Windows"#.into());
        let pf = || Some(r"C:\Program Files".into());
        // CLAUDE_CODE_GIT_BASH_PATH first, when it is a file.
        assert_eq!(
            git_bash_from(
                Some(r"D:\tools\bash.exe".into()),
                path.clone(),
                pf(),
                files(&[r"D:\tools\bash.exe", r"C:\Program Files\Git\bin\bash.exe"])
            ),
            Some(PathBuf::from(r"D:\tools\bash.exe"))
        );
        // Beside `git.exe` on PATH: `cmd\git.exe` → `bin\bash.exe`.
        assert_eq!(
            git_bash_from(
                Some(r"D:\missing.exe".into()),
                path.clone(),
                None,
                files(&[
                    r"C:\Program Files\Git\cmd\git.exe",
                    r"C:\Program Files\Git\bin\bash.exe"
                ])
            ),
            Some(PathBuf::from(r"C:\Program Files\Git\bin\bash.exe"))
        );
        // The default install, else none.
        assert_eq!(
            git_bash_from(
                None,
                None,
                pf(),
                files(&[r"C:\Program Files\Git\bin\bash.exe"])
            ),
            Some(PathBuf::from(r"C:\Program Files\Git\bin\bash.exe"))
        );
        assert_eq!(git_bash_from(None, path, pf(), files(&[])), None);
    }
}
