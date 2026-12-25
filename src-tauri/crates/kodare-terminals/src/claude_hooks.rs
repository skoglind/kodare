//! The files of one terminal between Kodare and the hooks of its agent, and what they say of its state.
//!
//! `<id>.state.json` holds what the last event meant, in Kodare's own words. An agent's module writes it, from what its
//! hooks are told ([`crate::agent::claude::hooks`]).

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::private_file::{locked, read_private, write_json, Wait};
use crate::statusline::SNAPSHOT_DIR;

/// Names Kodare's terminal to the hook and the statusline.
pub const PTY_ID_ENV: &str = "KODARE_PTY_ID";
/// The shell's line that runs the hook, for an agent whose own setting has to stay the same.
pub const HOOK_ENV: &str = "KODARE_HOOK";
/// Inside `$XDG_RUNTIME_DIR/kodare`.
pub const PTY_DIR: &str = "pty";
/// The per-terminal files: `<id>.<kind>.json`.
pub const SETTINGS: &str = "settings";
pub const STATE: &str = "state";
pub const USAGE: &str = "usage";
/// The usage rules in force for the terminal (the app writes it) and the agents running there (the hook's own).
pub const LIMITS: &str = "limits";
pub const AGENTS: &str = "agents";
/// The tool calls under way and the gate for lines Kodare types (`crate::typing_gate`).
pub const GATE: &str = "gate";
/// What the app has to tell the session, and the lock of the hook that waits to wake it (`crate::session_tell`).
pub const MESSAGES: &str = "messages";
pub const WAITER: &str = "waiter";
/// The process id of the Kodare that owns the terminal's files, to tell a crashed one's from a live one's, and where
/// the session is kept (`crate::session_keep`).
pub const OWNER: &str = "owner";
pub const STATE_VERSION: u32 = 1;
/// Seconds: a hook that hangs must not hold up a turn for long.
pub const HOOK_TIMEOUT_SECS: u64 = 2;
/// The detail of a `Stop` that left background tasks running.
pub const BACKGROUND: &str = "background";
/// The detail of a turn's end where the prompt may hold a text that the user had begun before Kodare woke the agent.
pub const DRAFT: &str = "draft";
/// The detail of a `StopFailure` on the account's usage limit.
pub const RATE_LIMIT: &str = "rate_limit";
const MAX_STATE: u64 = 4096;

/// A UUID; nothing else is used in a path.
pub fn valid_pty_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// None without an absolute runtime folder.
pub fn pty_dir(runtime_dir: Option<&Path>) -> Option<PathBuf> {
    runtime_dir
        .filter(|d| d.is_absolute())
        .map(|d| d.join(SNAPSHOT_DIR).join(PTY_DIR))
}

/// None for an id that is not valid.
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
    /// The user ended the turn. Not `Idle`: a prompt that waited in Claude Code's queue begins a turn without an event.
    Interrupted,
    /// The session ended.
    Ended,
}

/// What the last event meant to Kodare. An agent's module writes these words, whatever the agent calls it: they are Claude
/// Code's, as older versions and the page read them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Last {
    /// The session, with nothing asked yet.
    Started,
    Prompted,
    /// The turn ended by itself; what goes on in the background is beside it.
    Done,
    /// The turn ended on an error. With [`RATE_LIMIT`]: on the usage limit.
    Failed,
    /// Of what was said already: a question that is open.
    Reminded,
    /// The session.
    Ended,
    /// Something in a turn.
    Other,
}

impl Last {
    pub fn of(event: &str) -> Self {
        match event {
            "SessionStart" => Self::Started,
            "UserPromptSubmit" => Self::Prompted,
            "Stop" => Self::Done,
            "StopFailure" => Self::Failed,
            "Notification" => Self::Reminded,
            "SessionEnd" => Self::Ended,
            _ => Self::Other,
        }
    }
}

/// The event that a question stands for, when it is known from elsewhere that one is open.
pub const ASKED: &str = "PermissionRequest";

/// As written to `<id>.state.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateRecord {
    pub state: HookState,
    /// For [`Last::of`].
    pub event: String,
    pub detail: Option<String>,
    pub session_id: Option<String>,
    /// How many Claude Code reported still running at the end of a turn; None for other events.
    pub background_tasks: Option<u32>,
    /// The turn ended with a wake-up or a schedule of the session's own left (`session_crons`).
    pub scheduled: bool,
    /// Milliseconds since the epoch.
    pub at: i64,
    /// The `CLAUDE_PID` of the one that ran the hook. A `claude` started by hand after Kodare's ended has no hooks,
    /// and this record is not about it.
    pub claude_pid: Option<u32>,
}

/// `text`, when it [`is_word`].
pub(crate) fn word(text: Option<&str>, max: usize) -> Option<String> {
    text.filter(|s| is_word(s, max)).map(str::to_owned)
}

/// ASCII letters, digits, `_`, `-` and `.`, 1 to `max` bytes.
pub(crate) fn is_word(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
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
    m.insert("scheduled".into(), r.scheduled.into());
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
    let text = |name: &str, max| word(v.get(name).and_then(Value::as_str), max);
    Some(StateRecord {
        state: serde_json::from_value(v.get("state")?.clone()).ok()?,
        event: text("event", 64)?,
        detail: text("detail", 64),
        session_id: text("sessionId", 100),
        background_tasks: v
            .get("backgroundTasks")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok()),
        scheduled: v.get("scheduled").and_then(Value::as_bool) == Some(true),
        at: v.get("at").and_then(Value::as_i64)?,
        claude_pid: v
            .get("claudePid")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n > 1),
    })
}

/// How much a state holds the user back, for two records stamped the same millisecond: the busier one stays.
fn weight(state: HookState) -> u8 {
    match state {
        HookState::Ended => 0,
        HookState::Idle | HookState::Interrupted => 1,
        HookState::Busy => 2,
        HookState::Asking => 3,
    }
}

/// Longer than any hook takes: Claude Code ends it after [`HOOK_TIMEOUT_SECS`].
const LATE_MS: i64 = 60_000;

/// Whether `new` may replace `current`: each hook event runs its own process and Claude Code does not wait
/// for every one (SessionStart is not waited for), so a slow process can finish after a later event's. A record is
/// stamped with its process's start, so the older one never replaces a newer one; on a tie the busier state stays.
/// One that is older by more than [`LATE_MS`] is newer: the clock was set back.
pub fn replaces(current: Option<&StateRecord>, new: &StateRecord) -> bool {
    match current {
        None => true,
        Some(cur) if new.at != cur.at => new.at > cur.at || cur.at - new.at > LATE_MS,
        Some(cur) => weight(new.state) >= weight(cur.state),
    }
}

/// Writes `record` to `path` unless the file already holds a newer one ([`replaces`]); read and write under an
/// exclusive `flock` on a lock file beside it, so two hook processes cannot interleave the check and the rename.
pub(crate) fn write_newest(path: &Path, record: &StateRecord) -> std::io::Result<()> {
    locked(path, Wait::Hook, || {
        let current = read_state(path);
        // `--resume` that finds no session ends one that never began; the launcher then starts a new one, as there is
        // no state file.
        let never_began = current.is_none() && record.state == HookState::Ended;
        if never_began || !replaces(current.as_ref(), record) {
            return Ok(());
        }
        write_json(path, &record_json(record))
    })
}

/// What Kodare makes of a terminal's hook state (the status poller's `claude.state`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeState {
    Idle,
    Busy,
    Asking,
    Ended,
    /// No hook event yet; or the user ended the turn ([`HookState::Interrupted`]); or the Claude Code in the foreground
    /// is not the one the hooks came from (a `claude` started by hand); or a later version's word.
    #[serde(other)]
    Unknown,
}

/// The state the last record says.
pub fn derive(record: Option<&StateRecord>) -> ClaudeState {
    match record.map(|r| r.state) {
        Some(HookState::Idle) => ClaudeState::Idle,
        Some(HookState::Busy) => ClaudeState::Busy,
        Some(HookState::Asking) => ClaudeState::Asking,
        Some(HookState::Ended) => ClaudeState::Ended,
        Some(HookState::Interrupted) | None => ClaudeState::Unknown,
    }
}
