//! Keeps a line Kodare types from answering a question of Claude Code's: an Enter that arrives
//! while it asks is the answer. Every question belongs to a tool call, and Claude Code waits for
//! the `PreToolUse` hook before it goes on with one.
//! - The hook keeps the calls under way in `<id>.gate.json`.
//! - The app takes the gate ([`hold`]) right before it writes a line: refused while a call asks or
//!   may ask; else new calls wait in their hook for [`HOLD_MS`].
//!
//! Both sides change the file under its lock, so a call is either seen by the app or waits. A
//! hook that cannot use the file lets the tool go on. Only ids, tool names and times are kept.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::private_file::{locked, read_private, write_json, Wait};

/// How long new tool calls wait: longer than Claude Code needs to read the line, below the hook's
/// own time limit.
pub const HOLD_MS: i64 = 800;
/// A call that has not asked for permission this long after its hook does not any more.
pub const SETTLE_MS: i64 = 3000;
/// A hook holds the lock for one read and one write.
const LOCK_WAIT: Wait = Wait::AtMost(Duration::from_millis(200));
const MAX_FILE: u64 = 256 * 1024;

/// A tool call under way.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Call {
    pub tool: String,
    /// None: the main session.
    pub agent: Option<String>,
    /// When it may begin (ms since the epoch).
    pub at: i64,
    /// It asks the user, or may at any time.
    pub asks: bool,
    /// It asked for permission or put its question, and nothing has said yet that it was answered.
    pub asked: bool,
}

/// `<id>.gate.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Gate {
    /// New tool calls wait until then (ms since the epoch).
    pub until: i64,
    /// When the user last ended a turn of the main session's.
    pub interrupted: i64,
    pub tools: BTreeMap<String, Call>,
    pub session: Option<String>,
}

impl Gate {
    /// Whether a line typed at `now` could meet a question.
    pub fn risky(&self, now: i64) -> bool {
        self.tools
            .values()
            .any(|c| c.asks || now - c.at < SETTLE_MS)
    }

    /// When the newest open question was put (ms since the epoch). The state file cannot say it: it
    /// holds the last event only, and other agents go on beside the one that asks.
    pub fn asked_at(&self) -> Option<i64> {
        self.tools.values().filter(|c| c.asked).map(|c| c.at).max()
    }
}

pub fn read_gate(path: &Path) -> Gate {
    read_private(path, MAX_FILE)
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The app's side. False: a call under way asks or may ask, the last line may not be read yet, or
/// the file is busy.
pub fn hold(path: &Path, clock: impl Fn() -> i64) -> bool {
    locked(path, LOCK_WAIT, || {
        let mut gate = read_gate(path);
        let now = clock();
        if gate.risky(now) || (now < gate.until && gate.until <= now + HOLD_MS) {
            return Ok(false);
        }
        gate.until = now + HOLD_MS;
        write_json(path, &gate)?;
        Ok(true)
    })
    .unwrap_or(false)
}

/// The user ended a turn at `at`, of which no hook tells.
pub fn interrupted(path: &Path, at: i64) -> std::io::Result<()> {
    locked(path, LOCK_WAIT, || {
        let mut gate = read_gate(path);
        gate.interrupted = at;
        write_json(path, &gate)
    })
}

/// Nothing was typed.
pub fn release(path: &Path) {
    let _ = locked(path, LOCK_WAIT, || {
        let mut gate = read_gate(path);
        gate.until = 0;
        write_json(path, &gate)
    });
}
