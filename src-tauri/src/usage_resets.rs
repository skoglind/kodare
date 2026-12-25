//! `usage_resets`: the limit resets the user has left, as Claude Code last saved them. Only to be shown: using one is
//! the user's own to do in Claude Code.
//! - They stand in Claude Code's `.claude.json`, which is only read. Its form is not documented, so anything unexpected
//!   there gives nothing.
//! - Claude Code asks for them only when the user opens `/usage`: what is shown can be old, and says from when it is.

use std::path::Path;
use std::sync::Mutex;
use std::time::SystemTime;

use kodare_core::files::{self, Links};
use kodare_core::sync::lock;
use kodare_core::time::instant;
use kodare_core::time::now_ms;
use serde::{Deserialize, Serialize};

use crate::agent::AgentId;
use crate::statusline_install;

/// It also holds Claude Code's history per project: tens of MB at the very most.
const MAX_FILE: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitReset {
    pub left: u32,
    /// The last moment it can be used; none: not said.
    pub until_ms: Option<i64>,
    /// Which windows it clears.
    pub five_hour: bool,
    pub seven_day: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitResets {
    /// Never empty; the one that ends first comes first.
    pub resets: Vec<LimitReset>,
}

/// What of the file matters here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeFile {
    oauth_account: Option<Account>,
    cached_usage_utilization: Option<Cached>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    account_uuid: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cached {
    account_uuid: String,
    utilization: Utilization,
}

#[derive(Deserialize)]
struct Utilization {
    /// Claude Code's name for the resets.
    cedar_ember: Option<Offered>,
}

#[derive(Deserialize)]
struct Offered {
    grants: Vec<Grant>,
}

#[derive(Debug, Clone, Deserialize)]
struct Grant {
    resets_left: u32,
    starts_at: Option<String>,
    ends_at: Option<String>,
    #[serde(default)]
    clears: Vec<String>,
    #[serde(default)]
    paused: bool,
}

#[derive(Debug, Clone)]
struct Saved {
    grants: Vec<Grant>,
}

/// None: no resets there, in another form, or of another account than the one signed in now.
fn saved(bytes: &[u8]) -> Option<Saved> {
    let file: ClaudeFile = serde_json::from_slice(bytes).ok()?;
    let cached = file.cached_usage_utilization?;
    if file.oauth_account?.account_uuid != cached.account_uuid {
        return None;
    }
    Some(Saved {
        grants: cached.utilization.cedar_ember?.grants,
    })
}

/// `Err`: a time that is not one.
fn ms_of(time: Option<&str>) -> Result<Option<i64>, ()> {
    let Some(time) = time else { return Ok(None) };
    let ns = instant(time).ok_or(())?;
    i64::try_from(ns / 1_000_000).map(Some).map_err(|_| ())
}

/// None when nothing is left at `now`.
fn left(saved: &Saved, now: i64) -> Option<LimitResets> {
    let mut resets: Vec<LimitReset> = saved
        .grants
        .iter()
        .filter(|g| g.resets_left > 0 && !g.paused)
        .filter_map(|g| {
            let from = ms_of(g.starts_at.as_deref()).ok()?;
            let until_ms = ms_of(g.ends_at.as_deref()).ok()?;
            if from.is_some_and(|t| t > now) || until_ms.is_some_and(|t| t <= now) {
                return None;
            }
            let clears = |window: &str| g.clears.iter().any(|c| c == window);
            Some(LimitReset {
                left: g.resets_left,
                until_ms,
                five_hour: clears("five_hour"),
                seven_day: clears("seven_day"),
            })
        })
        .collect();
    resets.sort_by_key(|r| r.until_ms.unwrap_or(i64::MAX));
    (!resets.is_empty()).then_some(LimitResets { resets })
}

/// A file's time of change and size.
type Stamp = (SystemTime, u64);

/// Reads the file again only when it has changed: it can be large, and is asked for every few seconds.
#[derive(Default)]
struct Reader(Mutex<Option<(Stamp, Option<Saved>)>>);

impl Reader {
    fn read(&self, path: &Path, now: i64) -> Option<LimitResets> {
        let meta = std::fs::metadata(path).ok()?;
        let stamp = (meta.modified().ok()?, meta.len());
        let mut last = lock(&self.0);
        if last.as_ref().is_none_or(|(of, _)| *of != stamp) {
            let bytes = files::read(path, Links::Follow, MAX_FILE).ok()?;
            *last = Some((stamp, saved(&bytes)));
        }
        left(last.as_ref()?.1.as_ref()?, now)
    }
}

/// The limit resets left (`usage_resets`); null when the agent has told of none. Only Claude Code has any.
#[tauri::command(async)]
pub fn usage_resets(agent: AgentId) -> Option<LimitResets> {
    static READER: Reader = Reader(Mutex::new(None));
    match agent {
        AgentId::Claude => READER.read(&statusline_install::settings_location().global?, now_ms()),
        AgentId::Codex
        | AgentId::Copilot
        | AgentId::Opencode
        | AgentId::Qwen
        | AgentId::Antigravity
        | AgentId::Unknown => None,
    }
}
