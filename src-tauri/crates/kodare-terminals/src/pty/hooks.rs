//! The app's side of Claude Code's hooks (`crate::claude_hooks`): one terminal's files, and the state the status
//! poller reports.

use kodare_core::files::{self, Links};
use kodare_core::sync::lock;
use kodare_core::time::now_ms;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::interrupted::{self, Interrupted};
use crate::claude_hooks::{
    self, ClaudeState, HookState, Last, AGENTS, ASKED, BACKGROUND, GATE, LIMITS, MESSAGES, OWNER,
    RATE_LIMIT, SETTINGS, STATE, USAGE, WAITER,
};
use crate::platform::process::started_at_ms;
use crate::private_file::{lock_file, private_dir, write_json, write_private};
use crate::session_keep::{self, Kept};
use crate::session_tell::{self, Message, Told};
use crate::statusline::{read_snapshot, UsageSnapshot};
use crate::usage_rules_hook::change_agents;

#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    pub state: ClaudeState,
    /// Null before the first.
    pub event: Option<String>,
    /// The event's detail: the notification type, the start source, the end reason, `background` for a turn
    /// that ended with background tasks still running, or `draft` ([`crate::claude_hooks::DRAFT`]).
    pub detail: Option<String>,
    /// The session the last event came from.
    pub session_id: Option<String>,
    /// Subagents and background shells that ran when the last turn ended; null when the last event was not that.
    pub background_tasks: Option<u32>,
    /// Its last turn ended with a wake-up or a schedule of its own left.
    pub scheduled: bool,
    /// The prompts of the session so far, but Kodare's own that ask for no work: more of them means that something
    /// was done since.
    pub prompts: u32,
    /// ms since the epoch.
    pub at: Option<i64>,
    /// This terminal's own statusline snapshot (no account limits), when the user's statusline is Kodare's.
    pub usage: Option<UsageSnapshot>,
    /// The Claude Code in the foreground is not the one the hooks came from: one started by hand gets none. The state
    /// is then `unknown` and the event fields are null.
    pub unhooked: bool,
    /// When the Claude Code in the foreground started (ms since the epoch, to the second); null when none runs there.
    /// With no event since, its hooks may not work.
    pub started_at: Option<i64>,
    /// Kodare's Claude Code was killed here, and its session can be gone on with.
    pub interrupted: Option<Interrupted>,
}

impl ClaudeStatus {
    /// None before the first event.
    pub(crate) fn last(&self) -> Option<Last> {
        self.event.as_deref().map(Last::of)
    }

    /// Its last turn ended on the account's usage limit.
    pub(crate) fn limited(&self) -> bool {
        self.last() == Some(Last::Failed) && self.detail.as_deref() == Some(RATE_LIMIT)
    }
}

/// Dropped with the terminal's entry: the files are removed then.
#[derive(Debug)]
pub struct HookFiles {
    settings: PathBuf,
    state: PathBuf,
    usage: PathBuf,
    /// The usage rules in force, for the hook, and what was last written there.
    limits: PathBuf,
    written: std::sync::Mutex<Option<kodare_core::usage_rules::Limits>>,
    /// The agents the hook counts.
    agents: PathBuf,
    /// The tool calls under way and the gate for Kodare's lines.
    gate: PathBuf,
    /// What is told through the hooks, and the lock of the hook that waits to wake the session.
    messages: PathBuf,
    waiter: PathBuf,
    owner: PathBuf,
    /// What is kept of the session to go on in it. Not removed with these files: [`HookFiles::closed`].
    kept: Option<PathBuf>,
}

/// The shell words that run the hook: the small `kodare-statusline hook` next to Kodare's binary, else `<kodare>
/// hook`. A binary inside an AppImage's mount will do: the hook runs only while Kodare does.
pub fn hook_command(exe: &Path) -> String {
    format!("{} hook", quoted(&hook_program(exe)))
}

pub fn hook_program(exe: &Path) -> PathBuf {
    let exe = live_path(exe);
    let small = exe.with_file_name(hook_binary_file());
    if small.is_file() {
        small
    } else {
        exe
    }
}

impl HookFiles {
    /// Writes the terminal's settings file (0600, in a private folder), which registers the hooks with `command`.
    /// None when it cannot: Claude Code then starts without them.
    pub fn prepare(runtime_dir: Option<&Path>, pty_id: &str, command: &str) -> Option<HookFiles> {
        let settings = crate::agent::claude::hooks::settings_value(command);
        Self::prepare_with(runtime_dir, pty_id, &settings)
    }

    /// [`Self::prepare`] with other `registered` hooks, which too write only while that file is there.
    pub fn prepare_with(
        runtime_dir: Option<&Path>,
        pty_id: &str,
        registered: &serde_json::Value,
    ) -> Option<HookFiles> {
        let settings = claude_hooks::file(runtime_dir, pty_id, SETTINGS)?;
        let state = claude_hooks::file(runtime_dir, pty_id, STATE)?;
        let usage = claude_hooks::file(runtime_dir, pty_id, USAGE)?;
        let limits = claude_hooks::file(runtime_dir, pty_id, LIMITS)?;
        let agents = claude_hooks::file(runtime_dir, pty_id, AGENTS)?;
        let gate = claude_hooks::file(runtime_dir, pty_id, GATE)?;
        let messages = claude_hooks::file(runtime_dir, pty_id, MESSAGES)?;
        let waiter = claude_hooks::file(runtime_dir, pty_id, WAITER)?;
        let owner = claude_hooks::file(runtime_dir, pty_id, OWNER)?;
        let dir = settings.parent()?;
        private_dir(dir.parent()?).ok()?;
        private_dir(dir).ok()?;
        remove_dead_owners(dir);
        session_keep::write_owner(&owner, None).ok()?;
        let bytes = serde_json::to_vec_pretty(registered).ok()?;
        write_private(&settings, &bytes).ok()?;
        let _ = std::fs::remove_file(&state);
        for old in [&usage, &limits, &agents, &gate, &messages] {
            let _ = std::fs::remove_file(old);
        }
        Some(HookFiles {
            settings,
            state,
            usage,
            limits,
            written: std::sync::Mutex::new(None),
            agents,
            gate,
            messages,
            waiter,
            owner,
            kept: None,
        })
    }

    /// Has the hooks keep the session in `path`, which begins as `kept`. Without it nothing can be gone on with.
    pub fn keep(&mut self, path: PathBuf, kept: &Kept) {
        let made = session_keep::write(&path, kept)
            .and_then(|()| session_keep::write_owner(&self.owner, Some(&path)));
        match made {
            Ok(()) => self.kept = Some(path),
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                crate::diag_warn!("claude", "kodare: the session is not kept: {e}");
            }
        }
    }

    /// The turn ended at `at`, as the agent says itself. Not every agent's hooks tell of each end: then what they said last
    /// still holds a turn, which a session that is killed later would be offered to go on with.
    pub fn rested(&self, state: HookState, event: &str, at: i64) {
        let Some(last) = claude_hooks::read_state(&self.state) else {
            return;
        };
        let stopped = state == HookState::Interrupted;
        let goes_on = claude_hooks::derive(Some(&last)) == ClaudeState::Busy
            || (stopped && last.detail.as_deref() == Some(BACKGROUND));
        if !goes_on || last.at >= at {
            return;
        }
        let rests = claude_hooks::StateRecord {
            state,
            event: event.into(),
            detail: None,
            at,
            ..last
        };
        let note = || {
            if let Some(path) = self.kept() {
                session_keep::rests(&self.owner, path, stopped)?;
            }
            if stopped {
                crate::typing_gate::interrupted(&self.gate, at)?;
            }
            claude_hooks::write_newest(&self.state, &rests)
        };
        if let Err(e) = note() {
            crate::diag_warn!("claude", "kodare: the end of a turn is not noted: {e}");
        }
    }

    /// None of the agents that ran at `at` does any more, as the agent says itself. No hook tells of one that the user stopped.
    pub fn none_runs(&self, at: i64) {
        let done = change_agents(&self.agents, session_keep::LOCK_WAIT, |agents| {
            let gone = agents.running.extract_if(.., |_, began| *began <= at);
            agents.stopped.extend(gone);
        });
        if let Err(e) = done {
            crate::diag_warn!("claude", "kodare: the end of the agents is not noted: {e}");
        }
    }

    pub fn kept(&self) -> Option<&Path> {
        self.kept.as_deref()
    }

    /// Kodare is about to close the terminal: [`interrupted::closed`].
    pub fn closed(&self, asked: bool) {
        if let Some(path) = &self.kept {
            interrupted::closed(&self.owner, path, asked);
        }
    }

    /// The terminal is about to be replaced: [`interrupted::ended`].
    pub fn ended(&self) {
        if let Some(path) = &self.kept {
            interrupted::ended(path);
        }
    }

    /// The file that is there once a session has begun.
    pub fn began(&self) -> &Path {
        &self.state
    }

    /// Has a session that is about to be resumed told `text` as it starts.
    pub fn tell_at_start(&self, text: String) -> std::io::Result<()> {
        session_tell::tell_at_start(&self.messages, text)
    }

    /// For `--settings`.
    pub fn settings_path(&self) -> &Path {
        &self.settings
    }

    /// The agents running in the terminal, as the hook counts them.
    pub fn agents(&self) -> crate::usage_rules_hook::Agents {
        crate::usage_rules_hook::read_agents(&self.agents)
    }

    /// Writes what the usage rules put in force for the hook to read, when it changed.
    pub fn set_limits(&self, limits: &kodare_core::usage_rules::Limits) {
        let mut written = lock(&self.written);
        if written.as_ref() == Some(limits) {
            return;
        }
        let done = write_json(&self.limits, limits).is_ok();
        *written = done.then(|| limits.clone());
    }

    /// Lets new tool calls wait while a line of Kodare's is typed; false while one under way asks or may ask.
    pub fn hold(&self) -> bool {
        crate::typing_gate::hold(&self.gate, now_ms)
    }

    /// Nothing was typed after [`HookFiles::hold`].
    pub fn release(&self) {
        crate::typing_gate::release(&self.gate);
    }

    /// Has the hooks tell the session `message`, whose state now is `status`, and says how it stands.
    pub fn tell(&self, status: &ClaudeStatus, message: Message) -> std::io::Result<Told> {
        let idle_since = match (status.state, status.at) {
            (ClaudeState::Busy | ClaudeState::Asking, _) => None,
            (ClaudeState::Idle | ClaudeState::Unknown, Some(at)) if !status.unhooked => Some(at),
            _ => {
                let given = session_tell::untell(&self.messages, &message.id)?;
                return Ok(if given { Told::Given } else { Told::No });
            }
        };
        session_tell::tell(&self.messages, &self.waiter, message, idle_since, now_ms())
    }

    /// [`Self::tell`] for an agent that `wake` gives the idle session with that id a line.
    pub fn tell_or_wake(
        &self,
        status: &ClaudeStatus,
        message: Message,
        wake: impl FnOnce(&str, &str) -> std::io::Result<()>,
    ) -> std::io::Result<Told> {
        let rests = match status.state {
            ClaudeState::Idle => true,
            ClaudeState::Unknown => !message.idle,
            ClaudeState::Busy | ClaudeState::Asking | ClaudeState::Ended => false,
        };
        match status.session_id.as_deref().filter(|_| !status.unhooked) {
            Some(session) if rests => {
                session_tell::hand(&self.messages, message, |line| wake(session, line))
            }
            Some(_) if status.state == ClaudeState::Busy => self.tell(status, message),
            _ => Ok(Told::No),
        }
    }

    /// The session that was gone on in, until its hooks name it.
    pub fn resumed(&self) -> Option<String> {
        let kept = self.kept().and_then(session_keep::read)?;
        kept.session.filter(|_| kept.resumed)
    }

    /// Takes the message back; true when the session was told already.
    pub fn untell(&self, id: &str) -> std::io::Result<bool> {
        session_tell::untell(&self.messages, id)
    }

    /// The state now, from the state file and this terminal's usage file.
    pub fn status(&self) -> ClaudeStatus {
        self.status_for(None)
    }

    /// [`HookFiles::status`] while Claude Code runs as the foreground process group `claude_group`: when the one the
    /// last hook came from is not in that group, another was started by hand, without hooks (`unhooked`). A record
    /// without a pid is taken as it is.
    pub fn status_for(&self, claude_group: Option<i32>) -> ClaudeStatus {
        self.look(claude_group).0
    }

    /// [`HookFiles::status_for`] and [`HookFiles::agents`], as of the same moment.
    pub fn look(
        &self,
        claude_group: Option<i32>,
    ) -> (ClaudeStatus, crate::usage_rules_hook::Agents) {
        let agents = self.agents();
        (self.status_with(claude_group, agents.prompts), agents)
    }

    fn status_with(&self, claude_group: Option<i32>, prompts: u32) -> ClaudeStatus {
        let record = claude_hooks::read_state(&self.state);
        let started_at = claude_group
            .and_then(|g| u32::try_from(g).ok())
            .and_then(started_at_ms);
        let other = match (claude_group, record.as_ref().and_then(|r| r.claude_pid)) {
            (Some(group), Some(pid)) => !super::session::in_foreground(pid, group),
            _ => false,
        };
        if other {
            return ClaudeStatus {
                state: ClaudeState::Unknown,
                event: None,
                detail: None,
                session_id: None,
                background_tasks: None,
                scheduled: false,
                prompts: 0,
                at: None,
                usage: read_snapshot(&self.usage),
                unhooked: true,
                started_at,
                interrupted: None,
            };
        }
        let last = claude_hooks::derive(record.as_ref());
        // A question stays open while other agents' events come after it.
        let asked_at = match last {
            ClaudeState::Ended => None,
            _ => crate::typing_gate::read_gate(&self.gate).asked_at(),
        };
        let (state, event, detail) = match (asked_at, &record) {
            (Some(_), _) => (ClaudeState::Asking, Some(ASKED.to_owned()), None),
            (None, Some(r)) => (last, Some(r.event.clone()), r.detail.clone()),
            (None, None) => (last, None, None),
        };
        ClaudeStatus {
            unhooked: false,
            state,
            event,
            detail,
            session_id: record.as_ref().and_then(|r| r.session_id.clone()),
            background_tasks: record.as_ref().and_then(|r| r.background_tasks),
            scheduled: record.as_ref().is_some_and(|r| r.scheduled),
            prompts,
            at: asked_at.or_else(|| record.as_ref().map(|r| r.at)),
            usage: read_snapshot(&self.usage),
            started_at,
            interrupted: match claude_group {
                Some(_) => None,
                None => self.kept().and_then(interrupted::offered),
            },
        }
    }
}

/// Removes every file of the terminals whose owner (a Kodare that crashed) is no longer running.
fn remove_dead_owners(dir: &Path) {
    let suffix = format!(".{OWNER}.json");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(&suffix) else {
            continue;
        };
        let pid = files::read(&entry.path(), Links::Refuse, 4096)
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .and_then(|v| v["pid"].as_u64())
            .and_then(|p| u32::try_from(p).ok());
        if pid.is_some_and(kodare_core::platform::os::process_alive) {
            continue;
        }
        let prefix = format!("{id}.");
        for file in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let other = file.file_name().to_string_lossy().into_owned();
            let stem = other.strip_prefix('.').unwrap_or(&other);
            if stem.starts_with(&prefix) {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }
}

impl Drop for HookFiles {
    fn drop(&mut self) {
        for path in [
            &self.settings,
            &self.state,
            &self.usage,
            &self.limits,
            &self.agents,
            &self.gate,
            &self.messages,
            &self.owner,
        ] {
            let _ = std::fs::remove_file(path);
        }
        // The hook processes' locks.
        for path in [
            &self.state,
            &self.agents,
            &self.gate,
            &self.messages,
            &self.waiter,
            &self.owner,
        ] {
            if let Some(lock) = lock_file(path) {
                let _ = std::fs::remove_file(lock);
            }
        }
    }
}

/// Linux appends " (deleted)" to the path of a running binary that was replaced, as in an upgrade;
/// the new file is at the plain path.
pub fn live_path(exe: &Path) -> PathBuf {
    let s = exe.to_string_lossy();
    PathBuf::from(s.strip_suffix(" (deleted)").unwrap_or(&s).to_owned())
}

/// The small hook binary, installed next to Kodare.
pub const HOOK_BINARY: &str = "kodare-statusline";

pub fn hook_binary_file() -> String {
    format!("{HOOK_BINARY}{}", std::env::consts::EXE_SUFFIX)
}

/// As a shell word.
#[cfg(unix)]
pub fn quoted(path: &Path) -> String {
    kodare_core::shell::quote(&path.to_string_lossy())
}

#[cfg(windows)]
pub fn quoted(path: &Path) -> String {
    let mut word = String::from("\"");
    for c in path.to_string_lossy().chars() {
        match c {
            '\\' => word.push('/'),
            '$' | '`' | '"' => {
                word.push('\\');
                word.push(c);
            }
            c => word.push(c),
        }
    }
    word.push('"');
    word
}
