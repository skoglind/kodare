//! Claude Code's hooks for Kodare's Claude terminals (T-HOOK-02; J3, J5, H7; ADR-0014 addendum; runtime findings in
//! `.kodare/workspace/quality/hooks-runtime-tests-2026-11-28.md`).
//!
//! When Kodare starts Claude Code in a project's Claude terminal it writes a runtime settings file
//! `$XDG_RUNTIME_DIR/kodare/pty/<id>.settings.json` (0600) that registers [`EVENTS`] as command hooks, and starts
//! Claude Code with `--settings <that file>` and `KODARE_PTY_ID=<id>` in its environment. `--settings` adds to the
//! user's own settings (their hooks and their statusline stay); nothing under `~/.claude` is touched. The file holds
//! no `statusLine`: one there would replace the user's statusline for the session.
//!
//! The hook (`kodare-statusline hook`, else `kodare hook`) reads the event JSON Claude Code pipes to stdin and writes
//! `<id>.state.json` (atomic rename, 0600, private folder): the state the event implies, the event's name, a short
//! detail (notification type, start source, end reason), the session id, the number of background tasks a turn left running, the process id of the
//! Claude Code that ran it (`CLAUDE_PID`, T-INV-31), and the time. Nothing else is kept — no
//! prompt text, no tool input, no environment (it carries `CLAUDE_CODE_MESSAGING_TOKEN`). It prints nothing (stdout
//! would go into Claude's context on SessionStart and UserPromptSubmit), always exits 0 and is quick: Claude Code
//! waits for UserPromptSubmit, PreToolUse and Stop hooks. It writes only while Kodare's terminal is live, that is
//! while its settings file exists (Kodare removes the files when the terminal ends), so a late SessionEnd or a
//! `claude` started elsewhere with a stray `KODARE_PTY_ID` leaves nothing behind.
//!
//! This file depends only on `crate::statusline` (the private-file helpers): the `kodare-statusline` binary includes
//! both directly (D-090).

use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::statusline::{read_private, write_private, MAX_INPUT, SNAPSHOT_DIR};

/// The environment variable that names Kodare's terminal to the hook and the statusline.
pub const PTY_ID_ENV: &str = "KODARE_PTY_ID";
/// The process id of the Claude Code running a hook, which Claude Code sets in the hook's environment.
pub const CLAUDE_PID_ENV: &str = "CLAUDE_PID";
/// The folder of the per-terminal files, inside `$XDG_RUNTIME_DIR/kodare`.
pub const PTY_DIR: &str = "pty";
/// The per-terminal files: `<id>.<kind>.json`.
pub const SETTINGS: &str = "settings";
pub const STATE: &str = "state";
pub const USAGE: &str = "usage";
pub const STATE_VERSION: u32 = 1;
/// Each hook's time limit in Claude Code (seconds): a hook that hangs must not hold up a turn for long.
pub const HOOK_TIMEOUT_SECS: u64 = 2;
/// The detail of a `Stop` that left background tasks running.
pub const BACKGROUND: &str = "background";
/// The largest state file read.
const MAX_STATE: u64 = 4096;

/// The events Kodare registers. Not `MessageDisplay` (one call per streamed chunk), not `SubagentStop` (the
/// prompt-suggestion helper ends after `Stop` and is not the user's work), not `SubagentStart`, not `PreCompact` /
/// `PostCompact` (a manual `/compact` fires `PostCompact` after its `SessionStart`, T-INV-31). `ElicitationResult`
/// (the user answered an MCP server's form, and its tool goes on) since T-INV-31.
pub const EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PermissionDenied",
    "PostToolUse",
    "PostToolUseFailure",
    "Notification",
    "Elicitation",
    "ElicitationResult",
    "Stop",
    "StopFailure",
    "SessionEnd",
];

/// A terminal id Kodare gives out (a UUID): 1–64 ASCII letters, digits and `-`. Anything else is not used in a path.
pub fn valid_pty_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// `$XDG_RUNTIME_DIR/kodare/pty` (None without an absolute runtime folder).
pub fn pty_dir(runtime_dir: Option<&Path>) -> Option<PathBuf> {
    runtime_dir
        .filter(|d| d.is_absolute())
        .map(|d| d.join(SNAPSHOT_DIR).join(PTY_DIR))
}

/// `<pty dir>/<id>.<kind>.json` for a valid id.
pub fn file(runtime_dir: Option<&Path>, id: &str, kind: &str) -> Option<PathBuf> {
    if !valid_pty_id(id) {
        return None;
    }
    Some(pty_dir(runtime_dir)?.join(format!("{id}.{kind}.json")))
}

/// [`file`], only while Kodare's terminal `id` is live: its settings file is there (a plain file, not a link).
pub fn live_file(runtime_dir: Option<&Path>, id: &str, kind: &str) -> Option<PathBuf> {
    let settings = file(runtime_dir, id, SETTINGS)?;
    if !std::fs::symlink_metadata(settings).is_ok_and(|m| m.file_type().is_file()) {
        return None;
    }
    file(runtime_dir, id, kind)
}

/// What Claude Code is doing, as its last hook event says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HookState {
    /// At its prompt: the session started, or a turn ended (`Stop`).
    Idle,
    /// A turn runs (a prompt was submitted, a tool runs).
    Busy,
    /// A question of Claude Code's own is open (a permission or elicitation dialog).
    Asking,
    /// The session ended.
    Ended,
}

/// The state an event implies; None when it changes nothing (`Notification idle_prompt`, `SubagentStop`, the
/// `SessionEnd` of `/clear` that a `SessionStart` follows, the `SessionStart` of a compaction, unknown events).
///
/// A compaction's `SessionStart` (`compact`) is not idle (T-INV-31): an automatic compaction can run in the middle of
/// a turn, which goes on after it; a manual `/compact` at the prompt leaves the state as it was (idle since `Stop`).
pub fn state_for(event: &str, detail: Option<&str>) -> Option<HookState> {
    match event {
        "SessionStart" if detail == Some("compact") => None,
        "SessionStart" | "Stop" | "StopFailure" => Some(HookState::Idle),
        "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure"
        | "PermissionDenied" | "ElicitationResult" => Some(HookState::Busy),
        "PermissionRequest" | "Elicitation" => Some(HookState::Asking),
        "Notification" => match detail {
            Some("permission_prompt" | "elicitation_dialog" | "elicitation_url_dialog") => {
                Some(HookState::Asking)
            }
            _ => None,
        },
        "SessionEnd" if detail == Some("clear") => None,
        "SessionEnd" => Some(HookState::Ended),
        _ => None,
    }
}

/// One terminal's last hook state, as written to `<id>.state.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateRecord {
    pub state: HookState,
    pub event: String,
    pub detail: Option<String>,
    pub session_id: Option<String>,
    /// How many background tasks (subagents, background shells, monitors) Claude Code reported still running at the
    /// end of a turn (`Stop` / `StopFailure`'s `background_tasks`); None for other events (T-CHG-19).
    pub background_tasks: Option<u32>,
    /// Milliseconds since the epoch.
    pub at: i64,
    /// The process id of the Claude Code that ran the hook (its `CLAUDE_PID`); None when unknown (a hook binary from
    /// before T-INV-31). Kodare compares it with the terminal's foreground program: a `claude` started by hand after
    /// Kodare's ended has no hooks, and this record is not about it (DEC-000013 `hand_claude`).
    pub claude_pid: Option<u32>,
}

/// A short identifier from the payload: ASCII letters, digits, `_`, `-` and `.`, at most `max` bytes; else None.
fn word(v: Option<&Value>, max: usize) -> Option<String> {
    v.and_then(Value::as_str)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= max
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        })
        .map(str::to_owned)
}

/// The record a hook payload makes, captured at `now_ms`; None for invalid or too large input and for events that
/// change nothing ([`state_for`]). Only the event name, its detail and the session id are read.
pub fn record_of(input: &[u8], now_ms: i64) -> Option<StateRecord> {
    if input.len() > MAX_INPUT {
        return None;
    }
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(input) else {
        return None;
    };
    let event = word(root.get("hook_event_name"), 64)?;
    let detail = match event.as_str() {
        "Notification" => word(root.get("notification_type"), 64),
        "SessionStart" => word(root.get("source"), 64),
        "SessionEnd" => word(root.get("reason"), 64),
        // Idle at the prompt, but with background tasks still running: a close would end them (J5).
        "Stop" | "StopFailure" => root
            .get("background_tasks")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .map(|_| BACKGROUND.to_owned()),
        _ => None,
    };
    let state = state_for(&event, detail.as_deref())?;
    // Only the number of background tasks is kept, never what they are.
    let background_tasks = match event.as_str() {
        "Stop" | "StopFailure" => Some(
            root.get("background_tasks")
                .and_then(Value::as_array)
                .map_or(0, |a| u32::try_from(a.len()).unwrap_or(u32::MAX)),
        ),
        _ => None,
    };
    Some(StateRecord {
        state,
        event,
        detail,
        session_id: word(root.get("session_id"), 100),
        background_tasks,
        at: now_ms,
        claude_pid: None,
    })
}

/// The file's JSON for `r`.
pub fn record_json(r: &StateRecord) -> Value {
    let mut m = Map::new();
    m.insert("version".into(), STATE_VERSION.into());
    m.insert(
        "state".into(),
        serde_json::to_value(r.state).unwrap_or(Value::Null),
    );
    m.insert("event".into(), r.event.clone().into());
    m.insert("detail".into(), r.detail.clone().into());
    m.insert("sessionId".into(), r.session_id.clone().into());
    m.insert("backgroundTasks".into(), r.background_tasks.into());
    m.insert("at".into(), r.at.into());
    m.insert("claudePid".into(), r.claude_pid.into());
    m.into()
}

/// Reads a state file (a private regular file, at most 4 KiB, of this version); None otherwise.
pub fn read_state(path: &Path) -> Option<StateRecord> {
    let v: Value = serde_json::from_slice(&read_private(path, MAX_STATE)?).ok()?;
    if v.get("version").and_then(Value::as_u64) != Some(u64::from(STATE_VERSION)) {
        return None;
    }
    Some(StateRecord {
        state: serde_json::from_value(v.get("state")?.clone()).ok()?,
        event: word(v.get("event"), 64)?,
        detail: word(v.get("detail"), 64),
        session_id: word(v.get("sessionId"), 100),
        background_tasks: v
            .get("backgroundTasks")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok()),
        at: v.get("at").and_then(Value::as_i64)?,
        claude_pid: v
            .get("claudePid")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n > 1),
    })
}

/// The hook over explicit inputs (tests). Always 0; writes nothing to stdout.
pub fn hook_run(
    stdin: impl Read,
    runtime_dir: Option<&Path>,
    pty_id: Option<&str>,
    now_ms: i64,
) -> i32 {
    hook_run_from(stdin, runtime_dir, pty_id, None, now_ms)
}

/// `CLAUDE_PID` as Claude Code sets it for its hooks: a process id above 1; else None.
pub fn claude_pid(value: Option<&str>) -> Option<u32> {
    value.and_then(|v| v.parse::<u32>().ok()).filter(|n| *n > 1)
}

/// [`hook_run`] with the process id of the Claude Code that runs the hook, recorded with the state.
pub fn hook_run_from(
    mut stdin: impl Read,
    runtime_dir: Option<&Path>,
    pty_id: Option<&str>,
    claude_pid: Option<u32>,
    now_ms: i64,
) -> i32 {
    let mut input = Vec::new();
    let _ = (&mut stdin)
        .take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut input);
    // The rest of a payload too large to parse is read and dropped, so Claude Code never writes into a closed pipe.
    let _ = std::io::copy(&mut stdin, &mut std::io::sink());
    let Some(path) = pty_id.and_then(|id| live_file(runtime_dir, id, STATE)) else {
        return 0;
    };
    if let Some(mut record) = record_of(&input, now_ms) {
        record.claude_pid = claude_pid;
        let _ = write_newest(&path, &record);
    }
    0
}

/// How much a state holds the user back, for two records stamped the same millisecond: the busier one stays.
fn weight(state: HookState) -> u8 {
    match state {
        HookState::Ended => 0,
        HookState::Idle => 1,
        HookState::Busy => 2,
        HookState::Asking => 3,
    }
}

/// Whether `new` may replace `current` (BUG-03): each hook event runs its own process and Claude Code does not wait
/// for every one (SessionStart is not waited for), so a slow process can finish after a later event's. A record is
/// stamped with its process's start, so the older one never replaces a newer one; on a tie the busier state stays.
pub fn replaces(current: Option<&StateRecord>, new: &StateRecord) -> bool {
    match current {
        None => true,
        Some(cur) if new.at != cur.at => new.at > cur.at,
        Some(cur) => weight(new.state) >= weight(cur.state),
    }
}

/// The lock file beside a state file (`.<name>.lock`), removed with it when the terminal goes.
pub fn lock_file(state: &Path) -> Option<PathBuf> {
    let name = state.file_name()?.to_string_lossy();
    Some(state.with_file_name(format!(".{name}.lock")))
}

/// Writes `record` to `path` unless the file already holds a newer one ([`replaces`]); read and write under an
/// exclusive `flock` on a lock file beside it, so two hook processes cannot interleave the check and the rename.
fn write_newest(path: &Path, record: &StateRecord) -> std::io::Result<()> {
    use kodare_core::platform::os::OpenOptionsExt;
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("no folder"))?;
    crate::statusline::private_dir(dir)?;
    let lock_path = lock_file(path).ok_or_else(|| std::io::Error::other("no file name"))?;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(kodare_core::platform::sys::O_NOFOLLOW)
        .open(lock_path)?;
    lock_exclusive(&lock)?;
    let result = (|| {
        if !replaces(read_state(path).as_ref(), record) {
            return Ok(());
        }
        let bytes = serde_json::to_vec(&record_json(record)).map_err(std::io::Error::other)?;
        write_private(path, &bytes)
    })();
    // Windows releases a closed handle's locks only "eventually": at once here, for the next hook process.
    #[cfg(windows)]
    kodare_core::platform::os::unlock(&lock);
    result
}

/// Waits for the exclusive lock on `lock`, released when the file is closed: `flock(2)` on Unix.
#[cfg(unix)]
fn lock_exclusive(lock: &std::fs::File) -> std::io::Result<()> {
    use std::os::unix::io::AsRawFd;
    // SAFETY: flock on a descriptor the caller owns; released when `lock` is dropped (closed).
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// [`lock_exclusive`] on Windows (TASK-000132): `LockFileEx` without waiting ([`kodare_core::platform::os::try_lock`]),
/// tried again every 2 ms for at most the hook's own time limit; then the write is given up (an error), as Claude Code
/// would end the hook there anyway.
#[cfg(windows)]
fn lock_exclusive(lock: &std::fs::File) -> std::io::Result<()> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(HOOK_TIMEOUT_SECS);
    while !kodare_core::platform::os::try_lock(lock, true)? {
        if std::time::Instant::now() >= until {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "the state file's lock was held too long",
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    Ok(())
}

/// `kodare-statusline hook` / `kodare hook`: the process entry.
pub fn hook_main() -> i32 {
    let runtime = crate::platform::runtime_dir();
    let pty = std::env::var(PTY_ID_ENV).ok();
    let pid = claude_pid(std::env::var(CLAUDE_PID_ENV).ok().as_deref());
    hook_run_from(
        std::io::stdin(),
        runtime.as_deref(),
        pty.as_deref(),
        pid,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as i64),
    )
}

/// The runtime settings for `--settings`: [`EVENTS`] as command hooks running `command`, each with
/// [`HOOK_TIMEOUT_SECS`]. Hooks only — no `statusLine`, no permissions, nothing else.
pub fn settings_value(command: &str) -> Value {
    let hook = json!([{ "hooks": [{ "type": "command", "command": command, "timeout": HOOK_TIMEOUT_SECS }] }]);
    let hooks: Map<String, Value> = EVENTS
        .iter()
        .map(|e| ((*e).to_string(), hook.clone()))
        .collect();
    json!({ "hooks": hooks })
}

/// What Kodare makes of a terminal's hook state (the status poller's `claude.state`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeState {
    Idle,
    Busy,
    Asking,
    Ended,
    /// No hook event yet, or the user sent Esc / Ctrl+C while a turn ran or a question was open (an interrupt and a
    /// cancelled dialog fire no hook), until the next event; or the Claude Code in the foreground is not the one the
    /// hooks came from (a `claude` started by hand, DEC-000013).
    Unknown,
}

/// The state from the last record and the time of the last Esc / Ctrl+C the user sent (ms, 0 for none).
pub fn derive(record: Option<&StateRecord>, interrupted_at: i64) -> ClaudeState {
    let Some(r) = record else {
        return ClaudeState::Unknown;
    };
    match r.state {
        HookState::Busy | HookState::Asking if interrupted_at > 0 && interrupted_at >= r.at => {
            ClaudeState::Unknown
        }
        HookState::Idle => ClaudeState::Idle,
        HookState::Busy => ClaudeState::Busy,
        HookState::Asking => ClaudeState::Asking,
        HookState::Ended => ClaudeState::Ended,
    }
}

/// Whether input the user sends is Esc on its own or holds Ctrl+C: Claude Code may then end a turn or a dialog
/// without any hook.
pub fn is_interrupt(bytes: &[u8]) -> bool {
    bytes == b"\x1b" || bytes.contains(&0x03)
}
