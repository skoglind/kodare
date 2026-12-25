//! Claude Code's hooks for Kodare's Claude terminals.
//!
//! Claude Code is started with `--settings $XDG_RUNTIME_DIR/kodare/pty/<id>.settings.json`, which registers
//! [`EVENTS`], and `KODARE_PTY_ID=<id>`. That adds to the user's own settings; nothing under `~/.claude` is touched,
//! and there is no `statusLine` in the file, as it would replace the user's.
//!
//! The hook (`kodare-statusline hook`, else `kodare hook`) writes what an event says of the state to
//! `<id>.state.json` ([`crate::claude_hooks`]): no prompt text, no tool input, no environment, which carries a messaging
//! token. It prints only what Kodare tells the session ([`super::tell`]), as stdout can go into Claude's context, always
//! exits 0 and is quick, as Claude Code waits for it. It writes only while its settings file exists, so a late `SessionEnd`
//! or a stray `KODARE_PTY_ID` leaves nothing behind.

use std::io::Read;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::hook_event::{HookEvent, Name, EVENTS};
use super::words::{Words, CLAUDE};
use crate::claude_hooks::{
    live_file, read_state, word, write_newest, HookState, StateRecord, BACKGROUND,
    HOOK_TIMEOUT_SECS, PTY_ID_ENV, RATE_LIMIT, STATE,
};

/// Claude Code sets it in a hook's environment: its own process id.
pub const CLAUDE_PID_ENV: &str = "CLAUDE_PID";
/// The same for `PreModelSwitch`, where a hook that is ended blocks the user's own switch.
const SWITCH_TIMEOUT_SECS: u64 = 30;
/// The waiting hook's own limit: Claude Code ends it then, and the next `Stop` starts another.
const WAIT_TIMEOUT_SECS: u64 = 7 * 24 * 3600;
/// The events that start the waiting hook: the session is at its prompt after them.
const WAIT_EVENTS: [Name; 2] = [Name::SessionStart, Name::Stop];
/// A tool's result can be large.
const MAX_EVENT: u64 = 64 * 1024 * 1024;

/// None when it changes nothing. A compaction's `SessionStart` (`compact`) is not idle: an automatic one can run in
/// the middle of a turn, which goes on after it.
pub fn state_for(event: Name, detail: Option<&str>) -> Option<HookState> {
    match event {
        Name::SessionStart if detail == Some("compact") => None,
        Name::SessionStart | Name::Stop | Name::StopFailure => Some(HookState::Idle),
        Name::UserPromptSubmit
        | Name::PreToolUse
        | Name::PostToolUse
        | Name::PostToolUseFailure
        | Name::PermissionDenied
        | Name::ElicitationResult => Some(HookState::Busy),
        Name::PermissionRequest | Name::Elicitation => Some(HookState::Asking),
        Name::Interrupt => Some(HookState::Interrupted),
        Name::Notification => match detail {
            Some("permission_prompt" | "elicitation_dialog" | "elicitation_url_dialog") => {
                Some(HookState::Asking)
            }
            _ => None,
        },
        Name::SessionEnd if detail == Some("clear") => None,
        Name::SessionEnd => Some(HookState::Ended),
        Name::SubagentStart | Name::SubagentStop | Name::PreModelSwitch | Name::Other => None,
    }
}

/// None for a too large message and for events that change nothing ([`state_for`]).
pub fn record_of(event: &HookEvent, now_ms: i64) -> Option<StateRecord> {
    // An agent that ended in an API error: the main session goes on.
    if event.too_large || (event.name == Name::StopFailure && event.agent_id.is_some()) {
        return None;
    }
    let ends_turn = matches!(event.name, Name::Stop | Name::StopFailure);
    // Only the number of background tasks is kept, never what they are.
    let background_tasks = ends_turn.then(|| {
        let tasks = event.background_tasks.as_deref().unwrap_or_default();
        u32::try_from(tasks.len()).unwrap_or(u32::MAX)
    });
    let limited = event.name == Name::StopFailure && event.error.as_deref() == Some(RATE_LIMIT);
    let detail = match event.name {
        Name::Notification => word(event.notification_type.as_deref(), 64),
        Name::SessionStart => word(event.source.as_deref(), 64),
        Name::SessionEnd => word(event.reason.as_deref(), 64),
        _ if limited => Some(RATE_LIMIT.to_owned()),
        // Idle at the prompt, but with background tasks still running: a close would end them.
        _ => background_tasks
            .is_some_and(|n| n > 0)
            .then(|| BACKGROUND.to_owned()),
    };
    Some(StateRecord {
        state: state_for(event.name, detail.as_deref())?,
        event: event.name.as_str().to_owned(),
        detail,
        session_id: word(event.session_id.as_deref(), 100),
        background_tasks,
        scheduled: event.scheduled,
        at: now_ms,
        claude_pid: None,
    })
}

/// `CLAUDE_PID` as Claude Code sets it for its hooks: a process id above 1; else None.
pub fn claude_pid(value: Option<&str>) -> Option<u32> {
    value.and_then(|v| v.parse::<u32>().ok()).filter(|n| *n > 1)
}

/// [`hook_run`] for Claude Code.
pub fn hook_run_from(
    stdin: impl Read,
    runtime_dir: Option<&Path>,
    pty_id: Option<&str>,
    claude_pid: Option<u32>,
    now_ms: i64,
    out: &mut impl std::io::Write,
) -> i32 {
    hook_run(&CLAUDE, stdin, runtime_dir, pty_id, claude_pid, now_ms, out)
}

/// The hook over explicit inputs, of the agent with these words. Always 0. The process id of the agent that runs it is
/// recorded with the state; what the session is told goes to `out` ([`super::tell`]).
pub fn hook_run(
    words: &'static Words,
    mut stdin: impl Read,
    runtime_dir: Option<&Path>,
    pty_id: Option<&str>,
    claude_pid: Option<u32>,
    now_ms: i64,
    out: &mut impl std::io::Write,
) -> i32 {
    let mut input = Vec::new();
    let _ = (&mut stdin).take(MAX_EVENT).read_to_end(&mut input);
    // The rest of a payload too large to parse is read and dropped, so Claude Code never writes into a closed pipe.
    let _ = std::io::copy(&mut stdin, &mut std::io::sink());
    let (Some(id), Some(event)) = (pty_id, HookEvent::read_of(words, &input)) else {
        return 0;
    };
    let Some(path) = live_file(runtime_dir, id, STATE) else {
        return 0;
    };
    let before = read_state(&path).map(|r| r.state);
    if let Some(mut record) = record_of(&event, now_ms) {
        record.claude_pid = claude_pid;
        let _ = write_newest(&path, &record);
    }
    let answer = super::tell::answer(&event, runtime_dir, id, before, now_ms);
    // A call refused here asks nobody and has no later event.
    if !answer.as_ref().is_some_and(super::usage_rules::refuses) {
        super::gate::pass(&event, runtime_dir, id, kodare_core::time::now_ms);
    }
    super::keep::note(&event, runtime_dir, id);
    if let Some(answer) = answer {
        let _ = writeln!(out, "{answer}").and_then(|()| out.flush());
    }
    0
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
        kodare_core::time::now_ms(),
        &mut std::io::stdout().lock(),
    )
}

/// The runtime settings for `--settings`: the [`EVENTS`] as command hooks running `command`, each with
/// [`HOOK_TIMEOUT_SECS`]. Two more wait: one to wake an idle session (`async` too: a Claude Code that does not know
/// `asyncRewake` must not wait for it), and one that holds a heavy command until there is memory for it. Hooks only: no
/// `statusLine`, no permissions.
pub fn settings_value(command: &str) -> Value {
    let hook = |event: Name| {
        let timeout = if event == Name::PreModelSwitch {
            SWITCH_TIMEOUT_SECS
        } else {
            HOOK_TIMEOUT_SECS
        };
        json!({ "type": "command", "command": command, "timeout": timeout })
    };
    let wait = json!({ "type": "command", "command": format!("{command} wait"), "timeout": WAIT_TIMEOUT_SECS,
        "async": true, "asyncRewake": true });
    let room = json!({ "type": "command", "command": format!("{command} room"),
        "timeout": super::room::TIMEOUT_SECS, "statusMessage": "Kodare: waiting for room in the memory" });
    let hooks: Map<String, Value> = EVENTS
        .iter()
        .map(|e| {
            let all = if WAIT_EVENTS.contains(e) {
                json!([{ "hooks": [hook(*e), wait] }])
            } else if *e == Name::PreToolUse {
                json!([{ "hooks": [hook(*e)] }, { "matcher": CLAUDE.shells.join("|"), "hooks": [room] }])
            } else {
                json!([{ "hooks": [hook(*e)] }])
            };
            (e.as_str().to_owned(), all)
        })
        .collect();
    json!({ "hooks": hooks })
}
