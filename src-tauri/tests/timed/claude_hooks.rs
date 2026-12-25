//! Claude Code's hooks: the hook mode of `kodare-statusline`, the state file, the state Kodare derives and the files'
//! removal.

use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use std::process::{Command, Stdio};

use kodare_lib::agent::claude::hook_event::HookEvent;
use kodare_lib::agent::claude::hooks::{hook_run_from, settings_value};
use kodare_lib::claude_hooks::{
    file, live_file, read_state, record_json, valid_pty_id, ClaudeState, HookState, StateRecord,
    OWNER, SETTINGS, STATE,
};
use kodare_lib::pty::hooks::HookFiles;

use crate::support::{abs, hooks::runtime};

const ID: &str = "0b7e8a52-1f0e-4c39-9d0a-5d2f9e3c1a77";

fn record_of(input: &[u8], now_ms: i64) -> Option<StateRecord> {
    kodare_lib::agent::claude::hooks::record_of(&HookEvent::read(input)?, now_ms)
}

/// Without Claude Code's process id, and what the session is told dropped.
fn hook_run(
    stdin: impl std::io::Read,
    runtime: Option<&Path>,
    pty_id: Option<&str>,
    now_ms: i64,
) -> i32 {
    hook_run_from(stdin, runtime, pty_id, None, now_ms, &mut std::io::sink())
}

fn mode(p: &Path) -> u32 {
    kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777
}

fn payload(event: &str, extra: &str) -> Vec<u8> {
    format!(
        r#"{{"hook_event_name":"{event}","session_id":"3f06-abc","transcript_path":"/home/u/.claude/projects/x/3f06.jsonl","cwd":"/home/u/p"{extra}}}"#
    )
    .into_bytes()
}

#[test]
fn only_kodares_own_terminal_ids_are_used_in_paths() {
    assert!(valid_pty_id(ID));
    for bad in ["", "../x", "a/b", "a.b", "a\0b", &"a".repeat(65)] {
        assert_eq!(file(Some(&abs("/run/user/1")), bad, STATE), None, "{bad:?}");
    }
    assert_eq!(file(Some(Path::new("run")), ID, STATE), None);
}

/// Read by their names alone, these would set the wrong state.
#[test]
fn events_that_do_not_say_what_their_name_does() {
    for (event, more, want) in [
        // Between PreCompact and PostCompact, also in the middle of a turn: not idle.
        ("SessionStart", r#","source":"compact""#, None),
        // `/clear` ends one session and starts the next at once.
        ("SessionEnd", r#","reason":"clear""#, None),
        ("SessionEnd", r#","reason":"other""#, Some(HookState::Ended)),
        // 60 s late and suppressed by typing.
        (
            "Notification",
            r#","notification_type":"idle_prompt""#,
            None,
        ),
        (
            "Notification",
            r#","notification_type":"elicitation_url_dialog""#,
            Some(HookState::Asking),
        ),
        // The prompt-suggestion helper ends after Stop: not the user's work.
        ("SubagentStop", r#","agent_type":"""#, None),
        // An agent that met an API error: no end of the turn.
        (
            "StopFailure",
            r#","error":"rate_limit","agent_id":"a1""#,
            None,
        ),
        (
            "StopFailure",
            r#","error":"rate_limit""#,
            Some(HookState::Idle),
        ),
    ] {
        let state = record_of(&payload(event, more), 1).map(|r| r.state);
        assert_eq!(state, want, "{event} {more}");
    }
}

#[test]
fn a_record_says_what_still_runs_and_never_what_it_is() {
    let stop = payload(
        "Stop",
        r#","background_tasks":[{"id":"b1","description":"secret"},{"id":"b2"}],
           "session_crons":[{"id":"d51","schedule":"*/5 * * * *","prompt":"secret"}]"#,
    );
    let r = record_of(&stop, 1).unwrap();
    assert_eq!((r.background_tasks, r.scheduled), (Some(2), true));
    let kept = record_json(&r).to_string();
    assert!(
        !kept.contains("secret") && !kept.contains("/home/u"),
        "{kept}"
    );
    let none = payload("Stop", r#","background_tasks":[],"session_crons":[]"#);
    let r = record_of(&none, 1).unwrap();
    assert_eq!((r.background_tasks, r.scheduled), (Some(0), false));
    let odd = record_of(br#"{"hook_event_name":"Stop","session_id":"a/../b"}"#, 1).unwrap();
    assert_eq!(odd.session_id, None);
}

/// The state after each event of a session, one after another.
fn turns<'a>(run: &'a Path, files: &'a HookFiles) -> impl Fn(&str, &str) -> ClaudeState + 'a {
    let at = std::cell::Cell::new(0);
    move |event, extra| {
        at.set(at.get() + 1);
        let input = Cursor::new(payload(event, extra));
        hook_run(input, Some(run), Some(ID), at.get());
        files.status().state
    }
}

/// As Claude Code 2.1.356 sends it after "No" to a permission question; Esc and Ctrl+C in a turn have `stop`.
const INTERRUPT: &str = r#","prompt_id":"a40f0ffe-dbbf-4082-a9e0-b3b8793c3a6d","permission_mode":"default",
    "effort":{"level":"medium"},"source":"user","reason":"permission_denied","via":"terminal""#;

#[test]
fn an_interrupt_ends_the_turn_and_its_question_but_not_an_agents() {
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let hook = turns(&run, &files);
    let call = r#","tool_name":"Bash","tool_use_id":"c1""#;
    hook("PreToolUse", call);
    assert_eq!(hook("PermissionRequest", call), ClaudeState::Asking);
    assert!(!files.hold());
    assert_eq!(hook("Interrupt", INTERRUPT), ClaudeState::Unknown);
    assert!(files.hold());
    files.release();
    // A prompt that waited in the queue goes on without a UserPromptSubmit.
    assert_eq!(hook("PreToolUse", call), ClaudeState::Busy);
    let agent = r#","agent_id":"a1","tool_name":"Bash","tool_use_id":"c2""#;
    hook("PreToolUse", agent);
    hook("PermissionRequest", agent);
    assert_eq!(hook("Interrupt", INTERRUPT), ClaudeState::Asking);
}

/// The harness that tries a new Claude Code registers what Kodare does: it would else try something else.
#[test]
fn the_compat_harness_registers_the_same_hooks() {
    let harness = include_str!("../../../tests/claude-compat/hooks.json");
    let harness: serde_json::Value = serde_json::from_str(harness).unwrap();
    assert_eq!(harness, settings_value("KODARE_HOOK hook"));
}

#[test]
fn the_hook_writes_the_state_file_only_while_kodares_terminal_is_live() {
    let (_t, run) = runtime();
    let state = file(Some(&run), ID, STATE).unwrap();
    let stop = |id: &str| {
        let input = Cursor::new(payload("Stop", ""));
        assert_eq!(hook_run(input, Some(&run), Some(id), 5), 0);
    };
    // A stray KODARE_PTY_ID.
    stop(ID);
    assert!(!state.exists());
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    stop("../x");
    assert!(!state.exists());
    stop(ID);
    assert!(state.exists());
    drop(files);
    // A late one, after the terminal.
    assert!(!state.exists());
    stop(ID);
    assert!(!state.exists());
}

#[test]
fn a_late_hook_process_never_overwrites_a_newer_state() {
    // SessionStart's process (started at 10, not waited for) finishes after the prompt's (started at 20).
    let (_t, run) = runtime();
    let state = file(Some(&run), ID, STATE).unwrap();
    let _files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    for (event, at, stands) in [
        ("UserPromptSubmit", 20, HookState::Busy),
        ("SessionStart", 10, HookState::Busy),
        // The same millisecond: the busier state stays.
        ("Stop", 20, HookState::Busy),
        ("PermissionRequest", 20, HookState::Asking),
        ("Stop", 21, HookState::Idle),
        // No hook is a minute late: the clock was set back.
        ("UserPromptSubmit", 3_600_000, HookState::Busy),
        ("Stop", 30, HookState::Idle),
    ] {
        hook_run(Cursor::new(payload(event, "")), Some(&run), Some(ID), at);
        assert_eq!(read_state(&state).unwrap().state, stands, "{event} {at}");
    }
}

/// Claude Code runs what the settings file says.
#[test]
fn files_are_private_and_neither_a_link_nor_what_others_can_write_is_used() {
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 5);
    let dir = run.join("kodare/pty");
    assert_eq!((mode(&run.join("kodare")), mode(&dir)), (0o700, 0o700));
    for entry in fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        assert_eq!(mode(&path), 0o600, "{path:?}");
    }
    #[cfg(unix)]
    {
        let state = file(Some(&run), ID, STATE).unwrap();
        assert!(read_state(&state).is_some());
        kodare_core::platform::os::set_mode(&state, 0o622).unwrap();
        assert_eq!(read_state(&state), None);
    }
    drop(files);
    let other = run.join("elsewhere.json");
    fs::write(&other, "{}").unwrap();
    kodare_core::platform::os::symlink(&other, file(Some(&run), ID, SETTINGS).unwrap()).unwrap();
    assert_eq!(live_file(Some(&run), ID, STATE), None);
}

#[test]
fn a_claude_started_by_hand_after_kodares_reads_unknown_not_the_old_sessions_state() {
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let me = std::process::id();
    // Windows has no process groups: the terminal's foreground is a program's pid.
    #[cfg(windows)]
    let my_group = i32::try_from(me).unwrap();
    #[cfg(unix)]
    let my_group = kodare_lib::platform::process::process_group(me).unwrap();
    let stop = |pid, at| {
        let (input, told) = (Cursor::new(payload("Stop", "")), &mut std::io::sink());
        hook_run_from(input, Some(&run), Some(ID), Some(pid), at, told);
    };
    stop(me, 5);
    let s = files.status_for(Some(my_group));
    assert_eq!((s.state, s.unhooked), (ClaudeState::Idle, false));
    let s = files.status_for(Some(my_group + 1_000_000));
    assert_eq!((s.state, s.unhooked), (ClaudeState::Unknown, true));
    assert_eq!((s.event, s.session_id, s.at), (None, None, None));
    // One that is gone: whatever runs now is not it.
    stop(u32::MAX - 7, 6);
    assert!(files.status_for(Some(my_group)).unhooked);
}

#[test]
fn a_question_stays_asked_while_other_agents_work_until_its_own_agent_goes_on() {
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let hook = turns(&run, &files);
    let call = |agent: &str, n: u32| {
        format!(r#","agent_id":"{agent}","tool_name":"Bash","tool_use_id":"{agent}-{n}""#)
    };
    hook("PreToolUse", &call("a1", 1));
    hook("PreToolUse", &call("a2", 1));
    assert_eq!(
        hook("PermissionRequest", &call("a1", 1)),
        ClaudeState::Asking
    );
    // Another agent, and the end of the main session's turn.
    assert_eq!(hook("PostToolUse", &call("a2", 1)), ClaudeState::Asking);
    assert_eq!(hook("PreToolUse", &call("a2", 2)), ClaudeState::Asking);
    assert_eq!(
        hook(
            "Stop",
            r#","background_tasks":[{"id":"a1","type":"subagent"},{"id":"a2","type":"subagent"}]"#
        ),
        ClaudeState::Asking
    );
    // Yes: its call ends.
    assert_eq!(hook("PostToolUse", &call("a1", 1)), ClaudeState::Busy);
    // No, or Esc: nothing says so until the agent's next call, or its end.
    hook("PreToolUse", &call("a1", 2));
    hook("PermissionRequest", &call("a1", 2));
    assert_eq!(hook("PreToolUse", &call("a1", 3)), ClaudeState::Busy);
    hook("PermissionRequest", &call("a1", 3));
    hook("SubagentStop", r#","agent_id":"a1""#);
    assert_eq!(hook("PostToolUse", &call("a2", 2)), ClaudeState::Busy);
}

/// Claude Code takes what a hook prints for the hook's word.
#[test]
fn the_hook_binary_is_silent_and_stores_neither_the_prompt_nor_the_environment() {
    let (_t, run) = runtime();
    let _files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_kodare-statusline"))
        .arg("hook")
        .env_clear()
        .env("XDG_RUNTIME_DIR", &run)
        .env("KODARE_PTY_ID", ID)
        .env("CLAUDE_CODE_MESSAGING_TOKEN", "tok-very-secret")
        .env("CLAUDE_PID", "4242")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let prompt = payload("UserPromptSubmit", r#","prompt":"my private prompt""#);
    child.stdin.take().unwrap().write_all(&prompt).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    assert!(out.stdout.is_empty() && out.stderr.is_empty(), "{out:?}");
    let state = file(Some(&run), ID, STATE).unwrap();
    let text = fs::read_to_string(&state).unwrap();
    for private in ["tok-very-secret", "private prompt", "/home/u"] {
        assert!(!text.contains(private), "{text}");
    }
    let r = read_state(&state).unwrap();
    assert_eq!((r.state, r.claude_pid), (HookState::Busy, Some(4242)));
}

#[test]
fn the_files_of_a_dead_kodare_are_removed_at_the_next_start_and_those_of_a_live_one_are_not() {
    let (_t, run) = runtime();
    let mut child = Command::new("true").spawn().unwrap();
    let dead = child.id();
    child.wait().unwrap();
    let path = |id: &str, kind| file(Some(&run), id, kind).unwrap();
    let plant = |id: &str, pid: u32| {
        std::mem::forget(HookFiles::prepare(Some(&run), id, "'/x' hook").unwrap());
        fs::write(path(id, OWNER), format!("{{\"pid\":{pid}}}")).unwrap();
        fs::write(path(id, STATE), "{}").unwrap();
    };
    let (gone, kept) = ("aaaa-dead", "bbbb-live");
    plant(gone, dead);
    plant(kept, std::process::id());
    let _mine = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let left = |id: &str| {
        let kinds = [SETTINGS, STATE, OWNER];
        kinds.iter().filter(|k| path(id, k).exists()).count()
    };
    assert_eq!(left(gone), 0);
    assert_eq!(left(kept), 3);
}
