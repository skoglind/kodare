//! What the hooks of one terminal's Claude Code give it: the one place where a hook's `additionalContext` is put together,
//! from the usage rules ([`super::usage_rules`]) and the messages the app has waiting ([`crate::session_tell`]).
//!
//! - The hook gives a message beside the next prompt or tool result of the main session.
//! - An idle session has no such event. [`wait_main`] is a hook that runs in the background (`asyncRewake`), one per
//!   terminal, and ends with 2 when a message waits: Claude Code then starts a turn with a notice, whose
//!   `UserPromptSubmit` gives the message. It holds `<id>.waiter.json`'s lock while it waits, which tells the app that
//!   the session can be woken; without it the app types the line.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::hook_event::{Field, HookEvent, Name};
use super::hooks::{claude_pid, CLAUDE_PID_ENV};
use crate::claude_hooks::{
    derive, live_file, read_state, ClaudeState, HookState, MESSAGES, PTY_ID_ENV, STATE, WAITER,
};
use crate::private_file::{change, locked, write_json, Wait};
use crate::session_tell::{read_messages, Messages};

/// How often a waiting hook looks for a message.
const LOOK: Duration = Duration::from_millis(500);
/// How long a waiting hook tries for the lock another one may be about to leave.
const WAITER_LOCK: Wait = Wait::AtMost(Duration::from_millis(300));
/// What Claude Code reads when it is woken. The message itself comes beside it, from `UserPromptSubmit`.
pub const WAKE: &str =
    "Kodare has a message for this session: it is in the hook context beside this notice. \
                        Without one there, nothing is to be done.";

/// Whether a prompt is the notice of a session that was woken for a message.
pub fn is_wake(prompt: &str) -> bool {
    prompt.starts_with("<task-notification>") && prompt.contains(WAKE)
}

/// The messages to give with this event, now marked as given. `at_rest`: the session was idle before the event.
fn take(event: &HookEvent, path: &Path, at_rest: bool) -> Vec<String> {
    let starts = event.name == Name::SessionStart;
    let idle_too = at_rest && event.prompt.as_deref().is_some_and(is_wake);
    let give = |all: &mut Messages| {
        let waiting = std::mem::take(&mut all.waiting);
        let (give, keep): (Vec<_>, Vec<_>) = waiting.into_iter().partition(|m| match m.start {
            true => starts,
            false => !starts && (!m.idle || idle_too),
        });
        all.waiting = keep;
        if !give.is_empty() {
            all.give(give.iter().map(|m| m.id.clone()));
        }
        give.into_iter().map(|m| m.text).collect()
    };
    let read = || read_messages(path);
    change(path, Wait::Hook, read, give, |all| write_json(path, all)).unwrap_or_default()
}

/// The hook's answer for one event of terminal `id`: the usage rules' refusal, or everything the session is told now.
/// `before`: the state the event found.
pub fn answer(
    event: &HookEvent,
    runtime_dir: Option<&Path>,
    id: &str,
    before: Option<HookState>,
    now: i64,
) -> Option<Value> {
    if event.garbles(&[Field::AgentId, Field::Prompt, Field::Source]) {
        return None;
    }
    let tells = match event.name {
        Name::UserPromptSubmit | Name::PostToolUse | Name::PostToolUseFailure => {
            event.agent_id.is_none()
        }
        Name::SessionStart => event.source.as_deref() == Some("resume"),
        _ => false,
    };
    let messages = match live_file(runtime_dir, id, MESSAGES).filter(|_| tells) {
        Some(path) => take(event, &path, before == Some(HookState::Idle)),
        None => Vec::new(),
    };
    let rules = super::usage_rules::answer(event, runtime_dir, id, &messages, now);
    if messages.is_empty() {
        return rules;
    }
    // The user sees the messages in the terminal, as the lines typed there were seen.
    let shown = messages.join("\n");
    let rules = rules.as_ref().and_then(super::usage_rules::context);
    let all: Vec<&str> = messages.iter().map(String::as_str).chain(rules).collect();
    Some(json!({
        "hookSpecificOutput": { "hookEventName": event.name.as_str(), "additionalContext": all.join("\n") },
        "systemMessage": shown,
    }))
}

/// Whether the session should be woken now: a message waits, and the session is idle (or the user interrupted its turn).
fn wakes(runtime_dir: Option<&Path>, id: &str, messages: &Path) -> bool {
    let mut waiting = read_messages(messages).waiting;
    waiting.retain(|m| !m.start);
    if waiting.is_empty() {
        return false;
    }
    let state = live_file(runtime_dir, id, STATE).and_then(|p| read_state(&p));
    match derive(state.as_ref()) {
        ClaudeState::Idle => true,
        ClaudeState::Unknown => waiting.iter().any(|m| !m.idle),
        ClaudeState::Busy | ClaudeState::Asking | ClaudeState::Ended => false,
    }
}

/// Waits for a message as the only one of terminal `id`; true: wake the session. False when another waits, or when
/// the terminal or its Claude Code (`claude`) is gone.
pub fn wait(runtime_dir: Option<&Path>, id: &str, claude: u32, clock: impl Fn() -> i64) -> bool {
    let Some(waiter) = live_file(runtime_dir, id, WAITER) else {
        return false;
    };
    locked(&waiter, WAITER_LOCK, || loop {
        let Some(messages) = live_file(runtime_dir, id, MESSAGES) else {
            return Ok(false);
        };
        if !kodare_core::platform::os::process_alive(claude) {
            return Ok(false);
        }
        if wakes(runtime_dir, id, &messages) {
            return locked(&messages, Wait::Hook, || {
                let mut all = read_messages(&messages);
                all.woke = clock();
                write_json(&messages, &all)?;
                Ok(true)
            });
        }
        std::thread::sleep(LOOK);
    })
    .unwrap_or(false)
}

/// `kodare-statusline hook wait` / `kodare hook wait`: the process entry. 2 wakes the session, with [`WAKE`] on stderr.
pub fn wait_main() -> i32 {
    // The event is not needed: read, so that Claude Code never writes into a closed pipe.
    let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
    let runtime = crate::platform::runtime_dir();
    let env = |name| std::env::var(name).ok();
    let (Some(id), Some(claude)) = (env(PTY_ID_ENV), claude_pid(env(CLAUDE_PID_ENV).as_deref()))
    else {
        return 0;
    };
    if !wait(runtime.as_deref(), &id, claude, kodare_core::time::now_ms) {
        return 0;
    }
    eprint!("{WAKE}");
    2
}
