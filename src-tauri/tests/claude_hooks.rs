//! T-HOOK-02 — Claude Code's hooks: the hook mode of `kodare-statusline`, the state file, the runtime settings, the
//! state Kodare derives (Esc / Ctrl+C → unknown), the per-terminal usage file (H7) and the files' removal.

use std::fs;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use kodare_lib::claude_hooks::{
    claude_pid, derive, file, hook_run, hook_run_from, is_interrupt, live_file, read_state,
    record_of, settings_value, state_for, valid_pty_id, ClaudeState, HookState, StateRecord,
    EVENTS, SETTINGS, STATE, USAGE,
};
use kodare_lib::platform::process::process_group;
#[cfg(unix)]
use kodare_lib::platform::process::started_at_ms;
use kodare_lib::pty::hooks::{hook_command, hook_command_for, HookFiles};
use kodare_lib::pty::manager::{PtyManager, Role};
use kodare_lib::pty::session::SpawnSpec;
use kodare_lib::statusline_install::hook_binary_file;

mod support;
use support::abs;

const ID: &str = "0b7e8a52-1f0e-4c39-9d0a-5d2f9e3c1a77";

/// A private runtime folder (0700) in a temporary folder.
fn runtime() -> (tempfile::TempDir, PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let run = t.path().join("run");
    fs::create_dir(&run).unwrap();
    kodare_core::platform::os::set_mode(&run, 0o700).unwrap();
    (t, run)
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

// ---- pure parts ------------------------------------------------------------------------------------------------

#[test]
fn only_kodares_own_terminal_ids_are_used_in_paths() {
    assert!(valid_pty_id(ID));
    assert!(valid_pty_id("a"));
    for bad in [
        "",
        "../x",
        "a/b",
        "a b",
        "a.b",
        "a\0b",
        "ä",
        &"a".repeat(65),
    ] {
        assert!(!valid_pty_id(bad), "{bad:?}");
        assert_eq!(file(Some(&abs("/run/user/1")), bad, STATE), None);
    }
    assert_eq!(
        file(Some(&abs("/run/user/1")), ID, STATE),
        Some(abs(&format!("/run/user/1/kodare/pty/{ID}.state.json")))
    );
    // A relative runtime folder is not used.
    assert_eq!(file(Some(Path::new("run")), ID, STATE), None);
    assert_eq!(file(None, ID, STATE), None);
}

#[test]
fn events_map_to_states_and_the_ones_that_say_nothing_change_nothing() {
    use HookState::*;
    let cases: &[(&str, Option<&str>, Option<HookState>)] = &[
        ("SessionStart", Some("startup"), Some(Idle)),
        ("SessionStart", Some("clear"), Some(Idle)),
        ("UserPromptSubmit", None, Some(Busy)),
        ("PreToolUse", None, Some(Busy)),
        ("PostToolUse", None, Some(Busy)),
        ("PostToolUseFailure", None, Some(Busy)),
        ("PermissionDenied", None, Some(Busy)),
        ("PermissionRequest", None, Some(Asking)),
        ("Elicitation", None, Some(Asking)),
        ("Notification", Some("permission_prompt"), Some(Asking)),
        ("Notification", Some("elicitation_dialog"), Some(Asking)),
        // T-INV-31 (Claude Code 2.1.332): a URL elicitation asks too; the user's answer to a form lets its tool go on.
        ("Notification", Some("elicitation_url_dialog"), Some(Asking)),
        ("ElicitationResult", None, Some(Busy)),
        ("Notification", Some("elicitation_response"), None),
        // A compaction's SessionStart comes between PreCompact and PostCompact, also in the middle of a turn: not idle.
        ("SessionStart", Some("compact"), None),
        ("SessionStart", Some("resume"), Some(Idle)),
        ("PreCompact", None, None),
        ("PostCompact", None, None),
        // A hint only, 60 s late and suppressed by typing.
        ("Notification", Some("idle_prompt"), None),
        ("Stop", None, Some(Idle)),
        ("StopFailure", None, Some(Idle)),
        // The prompt-suggestion helper ends after Stop: not the user's work.
        ("SubagentStop", None, None),
        ("SubagentStart", None, None),
        ("MessageDisplay", None, None),
        // `/clear` ends one session and starts the next at once.
        ("SessionEnd", Some("clear"), None),
        ("SessionEnd", Some("prompt_input_exit"), Some(Ended)),
        ("SessionEnd", Some("other"), Some(Ended)),
        ("SomethingNew", None, None),
    ];
    for (event, detail, want) in cases {
        assert_eq!(state_for(event, *detail), *want, "{event} {detail:?}");
    }
}

#[test]
fn a_record_keeps_the_event_its_detail_and_the_session_and_nothing_else() {
    let r = record_of(
        &payload(
            "UserPromptSubmit",
            r#","prompt":"the secret prompt text","prompt_id":"51c8","permission_mode":"auto""#,
        ),
        42,
    )
    .unwrap();
    assert_eq!(
        r,
        StateRecord {
            state: HookState::Busy,
            event: "UserPromptSubmit".into(),
            detail: None,
            session_id: Some("3f06-abc".into()),
            background_tasks: None,
            at: 42,
            claude_pid: None,
        }
    );
    let json = serde_json::to_string(&kodare_lib::claude_hooks::record_json(&r)).unwrap();
    assert!(!json.contains("secret"));
    assert!(!json.contains("/home/u"));

    let n = record_of(
        &payload(
            "Notification",
            r#","notification_type":"permission_prompt","message":"Claude needs your permission""#,
        ),
        1,
    )
    .unwrap();
    assert_eq!(
        (n.state, n.detail.as_deref()),
        (HookState::Asking, Some("permission_prompt"))
    );
    let s = record_of(
        &payload("SessionStart", r#","source":"resume","model":"x""#),
        1,
    )
    .unwrap();
    assert_eq!(
        (s.state, s.detail.as_deref()),
        (HookState::Idle, Some("resume"))
    );
    let e = record_of(&payload("SessionEnd", r#","reason":"other""#), 1).unwrap();
    assert_eq!(
        (e.state, e.detail.as_deref()),
        (HookState::Ended, Some("other"))
    );
    // A turn that left background tasks running: idle, marked.
    let b = record_of(
        &payload(
            "Stop",
            r#","background_tasks":[{"id":"b1","description":"secret task"},{"id":"b2"}]"#,
        ),
        1,
    )
    .unwrap();
    assert_eq!(
        (b.state, b.detail.as_deref(), b.background_tasks),
        (HookState::Idle, Some("background"), Some(2))
    );
    // Only the number is kept (T-CHG-19), never what the tasks are.
    let json = serde_json::to_string(&kodare_lib::claude_hooks::record_json(&b)).unwrap();
    assert!(json.contains("\"backgroundTasks\":2") && !json.contains("secret"));
    let b = record_of(&payload("Stop", r#","background_tasks":[]"#), 1).unwrap();
    assert_eq!(
        (b.state, b.detail, b.background_tasks),
        (HookState::Idle, None, Some(0))
    );
    let b = record_of(
        &payload("PreToolUse", r#","background_tasks":[{"id":"b1"}]"#),
        1,
    )
    .unwrap();
    assert_eq!(b.background_tasks, None);
    // Events that change nothing, invalid or oversized input, a strange session id.
    assert_eq!(
        record_of(&payload("SubagentStop", r#","agent_type":"""#), 1),
        None
    );
    assert_eq!(record_of(b"not json", 1), None);
    assert_eq!(record_of(b"[1]", 1), None);
    assert_eq!(record_of(br#"{"session_id":"x"}"#, 1), None);
    let mut big = payload("Stop", r#","x":""#);
    big.extend(std::iter::repeat_n(b'a', kodare_lib::statusline::MAX_INPUT));
    big.extend(b"\"}");
    assert_eq!(record_of(&big, 1), None);
    let odd = record_of(br#"{"hook_event_name":"Stop","session_id":"a/../b"}"#, 1).unwrap();
    assert_eq!(odd.session_id, None);
    let odd = record_of(br#"{"hook_event_name":"Stop\n","session_id":"a"}"#, 1);
    assert_eq!(odd, None);
}

#[test]
fn kodare_derives_unknown_after_an_esc_or_ctrl_c_while_busy_or_asking_until_the_next_event() {
    let rec = |state, at| StateRecord {
        state,
        event: "X".into(),
        detail: None,
        session_id: None,
        background_tasks: None,
        at,
        claude_pid: None,
    };
    assert_eq!(derive(None, 0), ClaudeState::Unknown);
    assert_eq!(
        derive(Some(&rec(HookState::Busy, 100)), 0),
        ClaudeState::Busy
    );
    assert_eq!(
        derive(Some(&rec(HookState::Busy, 100)), 150),
        ClaudeState::Unknown
    );
    assert_eq!(
        derive(Some(&rec(HookState::Asking, 100)), 100),
        ClaudeState::Unknown
    );
    // An event after the interrupt counts again.
    assert_eq!(
        derive(Some(&rec(HookState::Busy, 200)), 150),
        ClaudeState::Busy
    );
    assert_eq!(
        derive(Some(&rec(HookState::Idle, 200)), 150),
        ClaudeState::Idle
    );
    // Esc at an idle prompt changes nothing; neither does it after the end.
    assert_eq!(
        derive(Some(&rec(HookState::Idle, 100)), 150),
        ClaudeState::Idle
    );
    assert_eq!(
        derive(Some(&rec(HookState::Ended, 100)), 150),
        ClaudeState::Ended
    );

    assert!(is_interrupt(b"\x1b"));
    assert!(is_interrupt(b"\x03"));
    assert!(is_interrupt(b"ab\x03"));
    // Arrow keys, Alt+key, a bracketed paste and Shift+Enter are not interrupts.
    for not in [
        &b"\x1b[A"[..],
        b"\x1bx",
        b"\x1b[200~text\x1b[201~",
        b"\x1b\r",
        b"a",
    ] {
        assert!(!is_interrupt(not), "{not:?}");
    }
}

#[test]
fn the_runtime_settings_register_only_hooks_with_a_short_timeout() {
    let v = settings_value("'/opt/kodare/kodare-statusline' hook");
    let o = v.as_object().unwrap();
    assert_eq!(o.keys().collect::<Vec<_>>(), vec!["hooks"]);
    let hooks = o["hooks"].as_object().unwrap();
    assert_eq!(hooks.keys().map(String::as_str).collect::<Vec<_>>(), EVENTS);
    assert!(hooks.contains_key("ElicitationResult"));
    for name in [
        "MessageDisplay",
        "SubagentStop",
        "SubagentStart",
        "PreCompact",
        "PostCompact",
    ] {
        assert!(!hooks.contains_key(name), "{name}");
    }
    for (_, groups) in hooks {
        assert_eq!(
            groups,
            &serde_json::json!([{ "hooks": [{
                "type": "command",
                "command": "'/opt/kodare/kodare-statusline' hook",
                "timeout": 2
            }] }])
        );
    }
    let text = v.to_string();
    assert!(!text.contains("statusLine"));
    assert!(!text.contains("permissions"));
}

#[test]
fn the_hook_command_prefers_the_small_binary_next_to_kodare() {
    let t = tempfile::tempdir().unwrap();
    let exe = t.path().join("it's/kodare");
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    fs::write(&exe, "").unwrap();
    // The shell word (`statusline_install::quoted`): single-quoted for a POSIX shell; on Windows double-quoted for
    // Git Bash, with `/` for `\`.
    let (q, quoted_dir) = if cfg!(windows) {
        let dir = t.path().display().to_string().replace('\\', "/");
        ('"', format!("\"{dir}/it's"))
    } else {
        ('\'', format!("'{}/it'\\''s", t.path().display()))
    };
    assert_eq!(hook_command(&exe), format!("{quoted_dir}/kodare{q} hook"));
    let small = hook_binary_file();
    fs::write(exe.with_file_name(&small), "").unwrap();
    assert_eq!(hook_command(&exe), format!("{quoted_dir}/{small}{q} hook"));
    // A running binary replaced by an upgrade: the new file at the plain path.
    let deleted = PathBuf::from(format!("{} (deleted)", exe.display()));
    assert_eq!(
        hook_command(&deleted),
        format!("{quoted_dir}/{small}{q} hook")
    );
    // From the Flatpak (T-PUB-07d): the helper in the app's sandbox, whatever is next to the binary.
    assert_eq!(
        hook_command_for(&exe, Some("app.kodare.Kodare")),
        "flatpak run --command=kodare-statusline app.kodare.Kodare hook"
    );
    assert_eq!(hook_command_for(&exe, None), hook_command(&exe));
}

// ---- files -----------------------------------------------------------------------------------------------------

#[test]
fn the_hook_writes_the_state_file_only_while_kodares_terminal_is_live() {
    let (_t, run) = runtime();
    let state = file(Some(&run), ID, STATE).unwrap();
    // No settings file (no live terminal, a stray KODARE_PTY_ID): nothing.
    assert_eq!(
        hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 5),
        0
    );
    assert!(!state.exists());
    assert!(!run.join("kodare").exists());

    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    assert_eq!(live_file(Some(&run), ID, STATE), Some(state.clone()));
    assert_eq!(
        hook_run(
            Cursor::new(payload("PreToolUse", "")),
            Some(&run),
            Some(ID),
            5
        ),
        0
    );
    assert_eq!(read_state(&state).unwrap().state, HookState::Busy);
    assert_eq!(read_state(&state).unwrap().background_tasks, None);
    // A turn's end keeps how many background tasks still run (T-CHG-19).
    let stop = payload(
        "Stop",
        r#","background_tasks":[{"id":"a"},{"id":"b"},{"id":"c"}]"#,
    );
    assert_eq!(hook_run(Cursor::new(stop), Some(&run), Some(ID), 6), 0);
    assert_eq!(read_state(&state).unwrap().background_tasks, Some(3));
    assert_eq!(
        hook_run(
            Cursor::new(payload("PreToolUse", "")),
            Some(&run),
            Some(ID),
            7
        ),
        0
    );
    // An event that changes nothing leaves the file as it is.
    assert_eq!(
        hook_run(
            Cursor::new(payload("SubagentStop", "")),
            Some(&run),
            Some(ID),
            8
        ),
        0
    );
    assert_eq!(read_state(&state).unwrap().at, 7);
    // Another id, a bad id, no id: nothing.
    assert_eq!(
        hook_run(
            Cursor::new(payload("Stop", "")),
            Some(&run),
            Some("../x"),
            7
        ),
        0
    );
    assert_eq!(
        hook_run(Cursor::new(payload("Stop", "")), Some(&run), None, 7),
        0
    );
    assert_eq!(read_state(&state).unwrap().at, 7);
    drop(files);
    // Removed with the terminal; a late SessionEnd writes nothing.
    assert!(!state.exists());
    assert_eq!(
        hook_run(
            Cursor::new(payload("SessionEnd", r#","reason":"other""#)),
            Some(&run),
            Some(ID),
            8
        ),
        0
    );
    assert!(!state.exists());
}

#[test]
fn a_late_hook_process_never_overwrites_a_newer_state() {
    // BUG-03: SessionStart's process (started at 10, not waited for) finishes after the prompt's (started at 20).
    let (_t, run) = runtime();
    let state = file(Some(&run), ID, STATE).unwrap();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    hook_run(
        Cursor::new(payload("UserPromptSubmit", "")),
        Some(&run),
        Some(ID),
        20,
    );
    hook_run(
        Cursor::new(payload("SessionStart", r#","source":"startup""#)),
        Some(&run),
        Some(ID),
        10,
    );
    let now = read_state(&state).unwrap();
    assert_eq!((now.state, now.at), (HookState::Busy, 20));
    // The same millisecond: the busier state stays.
    hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 20);
    assert_eq!(read_state(&state).unwrap().state, HookState::Busy);
    // A newer event replaces it as before.
    hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 21);
    assert_eq!(read_state(&state).unwrap().state, HookState::Idle);
    // The lock file goes with the terminal.
    let lock = kodare_lib::claude_hooks::lock_file(&state).unwrap();
    assert!(lock.exists());
    drop(files);
    assert!(!lock.exists() && !state.exists());
}

#[test]
fn replaces_orders_by_time_then_by_weight() {
    use kodare_lib::claude_hooks::replaces;
    let rec = |state, at| StateRecord {
        state,
        event: "x".into(),
        detail: None,
        session_id: None,
        background_tasks: None,
        at,
        claude_pid: None,
    };
    assert!(replaces(None, &rec(HookState::Idle, 1)));
    assert!(!replaces(
        Some(&rec(HookState::Idle, 5)),
        &rec(HookState::Busy, 4)
    ));
    assert!(replaces(
        Some(&rec(HookState::Busy, 5)),
        &rec(HookState::Idle, 6)
    ));
    assert!(!replaces(
        Some(&rec(HookState::Asking, 5)),
        &rec(HookState::Busy, 5)
    ));
    assert!(replaces(
        Some(&rec(HookState::Busy, 5)),
        &rec(HookState::Asking, 5)
    ));
    assert!(replaces(
        Some(&rec(HookState::Ended, 5)),
        &rec(HookState::Idle, 5)
    ));
}

#[test]
fn files_are_private_under_a_permissive_umask_and_a_settings_file_that_is_a_link_is_not_live() {
    // SAFETY: umask has no preconditions; restored at the end (the files of the other tests are private anyway).
    // Windows has no umask.
    #[cfg(unix)]
    let old = unsafe { libc::umask(0o002) };
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 5);
    #[cfg(unix)]
    unsafe {
        libc::umask(old)
    };
    let dir = run.join("kodare/pty");
    assert_eq!(mode(&run.join("kodare")), 0o700);
    assert_eq!(mode(&dir), 0o700);
    assert_eq!(mode(files.settings_path()), 0o600);
    assert_eq!(mode(&file(Some(&run), ID, STATE).unwrap()), 0o600);
    // No temporary files left: the settings, the state and its lock (BUG-03), all private.
    let names: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names.len(), 3, "{names:?}");
    let lock = kodare_lib::claude_hooks::lock_file(&file(Some(&run), ID, STATE).unwrap()).unwrap();
    assert_eq!(mode(&lock), 0o600);
    drop(files);

    // A link in place of the settings file does not make a terminal live.
    let other = run.join("elsewhere.json");
    fs::write(&other, "{}").unwrap();
    kodare_core::platform::os::symlink(&other, file(Some(&run), ID, SETTINGS).unwrap()).unwrap();
    assert_eq!(live_file(Some(&run), ID, STATE), None);
}

#[test]
fn a_state_file_others_can_write_or_that_is_too_large_is_not_read() {
    let (_t, run) = runtime();
    let _files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let state = file(Some(&run), ID, STATE).unwrap();
    hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 5);
    assert!(read_state(&state).is_some());
    // Writable by others (Unix modes).
    #[cfg(unix)]
    {
        kodare_core::platform::os::set_mode(&state, 0o622).unwrap();
        assert_eq!(read_state(&state), None);
        kodare_core::platform::os::set_mode(&state, 0o600).unwrap();
    }
    fs::write(&state, vec![b' '; 5000]).unwrap();
    assert_eq!(read_state(&state), None);
    fs::write(
        &state,
        r#"{"version":2,"state":"idle","event":"Stop","at":1}"#,
    )
    .unwrap();
    assert_eq!(read_state(&state), None);
}

#[test]
fn the_terminals_status_follows_the_hooks_and_an_esc_while_busy_makes_it_unknown() {
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let s = files.status();
    assert_eq!((s.state, s.event), (ClaudeState::Unknown, None));
    let now = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    };
    hook_run(
        Cursor::new(payload("Stop", "")),
        Some(&run),
        Some(ID),
        now(),
    );
    assert_eq!(files.status().state, ClaudeState::Idle);
    assert_eq!(files.status().session_id.as_deref(), Some("3f06-abc"));
    files.input(b"\x1b");
    assert_eq!(files.status().state, ClaudeState::Idle);
    std::thread::sleep(Duration::from_millis(5));
    hook_run(
        Cursor::new(payload("UserPromptSubmit", "")),
        Some(&run),
        Some(ID),
        now(),
    );
    assert_eq!(files.status().state, ClaudeState::Busy);
    std::thread::sleep(Duration::from_millis(5));
    files.input(b"x");
    assert_eq!(files.status().state, ClaudeState::Busy);
    files.input(b"\x1b");
    assert_eq!(files.status().state, ClaudeState::Unknown);
    std::thread::sleep(Duration::from_millis(5));
    hook_run(
        Cursor::new(payload("PermissionRequest", "")),
        Some(&run),
        Some(ID),
        now(),
    );
    assert_eq!(files.status().state, ClaudeState::Asking);
    std::thread::sleep(Duration::from_millis(5));
    files.input(b"\x03");
    assert_eq!(files.status().state, ClaudeState::Unknown);
}

#[test]
fn a_claude_started_by_hand_after_kodares_reads_unknown_not_the_old_sessions_state() {
    // DEC-000013 `hand_claude` (T-INV-31): the hooks record the pid of the Claude Code they came from; while another
    // one is the terminal's foreground program, its state is unknown (`unhooked`), and the old session's is not shown.
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let me = std::process::id();
    // Windows has no process groups: the terminal's foreground is a program's pid (TASK-000132).
    let my_group = if cfg!(windows) {
        i32::try_from(me).unwrap()
    } else {
        process_group(me).expect("this process's group")
    };
    assert_eq!(claude_pid(Some(&me.to_string())), Some(me));
    for bad in [None, Some(""), Some("1"), Some("0"), Some("-5"), Some("x")] {
        assert_eq!(claude_pid(bad), None, "{bad:?}");
    }
    hook_run_from(
        Cursor::new(payload("Stop", "")),
        Some(&run),
        Some(ID),
        Some(me),
        5,
    );
    let state = file(Some(&run), ID, STATE).unwrap();
    assert_eq!(read_state(&state).unwrap().claude_pid, Some(me));
    // That Claude Code is the foreground program (its group): the hooks' state.
    let s = files.status_for(Some(my_group));
    assert_eq!((s.state, s.unhooked), (ClaudeState::Idle, false));
    assert_eq!(s.session_id.as_deref(), Some("3f06-abc"));
    // Another one (a group the recorded Claude Code is not in): unknown, the old session's fields cleared.
    let s = files.status_for(Some(my_group + 1_000_000));
    assert_eq!((s.state, s.unhooked), (ClaudeState::Unknown, true));
    assert_eq!((s.event, s.session_id, s.at), (None, None, None));
    // No Claude Code in the foreground: as before.
    assert_eq!(files.status_for(None).state, ClaudeState::Idle);
    // A recorded pid that is gone: whatever runs now is not it.
    hook_run_from(
        Cursor::new(payload("Stop", "")),
        Some(&run),
        Some(ID),
        Some(u32::MAX - 7),
        6,
    );
    assert!(files.status_for(Some(my_group)).unhooked);
    // A record without a pid (a hook binary from before T-INV-31): taken as it is.
    hook_run(Cursor::new(payload("Stop", "")), Some(&run), Some(ID), 7);
    let s = files.status_for(Some(my_group + 1_000_000));
    assert_eq!((s.state, s.unhooked), (ClaudeState::Idle, false));
    assert_eq!(process_group(u32::MAX - 7), None);
}

#[test]
#[cfg(unix)] // a process group of its own (Windows has none; the foreground is found in the process tree)
fn the_status_says_when_the_foreground_claude_code_started_also_before_its_first_event() {
    // T-INV-31b: with no hook event yet, the start of the Claude Code in the foreground (its group leader) is known,
    // so the frontend can tell "not yet" from "its hooks may not work".
    let (_t, run) = runtime();
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    // A process leading its own group, standing in for the Claude Code the shell started as a job.
    let mut child = {
        use std::os::unix::process::CommandExt;
        Command::new("sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .unwrap()
    };
    let leader = child.id();
    let my_group = i32::try_from(leader).unwrap();
    assert_eq!(process_group(leader), Some(my_group));
    let s = files.status_for(Some(my_group));
    assert_eq!((s.state, s.event.as_deref()), (ClaudeState::Unknown, None));
    assert!(s.started_at.is_some());
    assert_eq!(s.started_at, started_at_ms(leader));
    // No Claude Code in the foreground (the shell, or no group known): no start.
    assert_eq!(files.status_for(None).started_at, None);
    assert_eq!(files.status().started_at, None);
    // An event later: the start stays the process's.
    hook_run_from(
        Cursor::new(payload("SessionStart", r#","source":"startup""#)),
        Some(&run),
        Some(ID),
        Some(leader),
        5,
    );
    let s = files.status_for(Some(my_group));
    assert_eq!(s.event.as_deref(), Some("SessionStart"));
    assert_eq!(s.started_at, started_at_ms(leader));
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn the_manager_notes_the_users_esc_reports_the_status_and_removes_the_files_with_the_terminal() {
    let (_t, run) = runtime();
    let id = ID.to_string();
    let files = HookFiles::prepare(Some(&run), &id, "'/x' hook").unwrap();
    let settings = files.settings_path().to_path_buf();
    let manager = PtyManager::default();
    // A program that reads its input until it is ended: `cmd.exe` waiting at its prompt on Windows.
    let (program, args) = if cfg!(windows) {
        ("cmd.exe", vec!["/d".into()])
    } else {
        ("/bin/sh", vec!["-c".into(), "cat > /dev/null".into()])
    };
    let spec = SpawnSpec {
        program: program.into(),
        args,
        cwd: run.clone(),
        env: vec![],
        env_remove: vec![],
        cols: 80,
        rows: 24,
    };
    let got = manager
        .spawn_with(
            id.clone(),
            "p",
            Role::Claude,
            spec.clone(),
            |_| {},
            Some(files),
        )
        .unwrap();
    assert_eq!(got, id);
    assert_eq!(manager.hook_settings(&id).unwrap(), Some(settings.clone()));
    hook_run(
        Cursor::new(payload("UserPromptSubmit", "")),
        Some(&run),
        Some(&id),
        1,
    );
    assert_eq!(
        manager.claude_status(&id).unwrap().unwrap().state,
        ClaudeState::Busy
    );
    manager.write(&id, b"\x1b").unwrap();
    assert_eq!(
        manager.claude_status(&id).unwrap().unwrap().state,
        ClaudeState::Unknown
    );
    // Replaced by a new terminal of the same role: the old one's files go.
    let other = manager.spawn("p", Role::Claude, spec, |_| {}).unwrap();
    assert!(!settings.exists());
    assert!(!file(Some(&run), &id, STATE).unwrap().exists());
    assert_eq!(manager.claude_status(&other).unwrap(), None);
    manager.kill_all();
}

#[test]
fn the_statusline_writes_the_sessions_own_snapshot_for_a_live_terminal_without_account_limits() {
    let (_t, run) = runtime();
    let input = br#"{"session_id":"s-1","model":{"display_name":"Opus"},"effort":{"level":"high"},
        "context_window":{"used_percentage":12},
        "rate_limits":{"five_hour":{"used_percentage":44,"resets_at":1}}}"#;
    let run_it = |pty: Option<&str>| {
        let mut out = Vec::new();
        kodare_lib::statusline::run_in_pty(
            Cursor::new(input.to_vec()),
            Some(&run),
            None,
            pty,
            7,
            &mut out,
        );
        assert!(out.is_empty());
    };
    run_it(Some(ID));
    assert!(!run.join("kodare/pty").exists());
    let files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    run_it(Some(ID));
    let usage = file(Some(&run), ID, USAGE).unwrap();
    assert_eq!(mode(&usage), 0o600);
    let s = files.status().usage.unwrap();
    assert_eq!(s.session_id.as_deref(), Some("s-1"));
    assert_eq!(s.model.as_deref(), Some("Opus"));
    assert_eq!(s.effort.as_deref(), Some("high"));
    assert_eq!(s.context_used, Some(12.0));
    assert_eq!((s.five_hour, s.seven_day), (None, None));
    // The account's limits still go to the shared snapshot.
    let shared =
        kodare_lib::statusline::read_snapshot(&run.join("kodare/claude-usage.json")).unwrap();
    assert!(shared.five_hour.is_some());
    drop(files);
    assert!(!usage.exists());
}

// ---- the binary ------------------------------------------------------------------------------------------------

#[test]
fn the_hook_binary_is_silent_fast_and_stores_neither_the_prompt_nor_the_environment() {
    let (_t, run) = runtime();
    let _files = HookFiles::prepare(Some(&run), ID, "'/x' hook").unwrap();
    let state = file(Some(&run), ID, STATE).unwrap();
    let started = Instant::now();
    let mut child = Command::new(env!("CARGO_BIN_EXE_kodare-statusline"))
        .arg("hook")
        .env_clear()
        .env("XDG_RUNTIME_DIR", &run)
        .env("KODARE_PTY_ID", ID)
        .env("CLAUDE_CODE_MESSAGING_TOKEN", "tok-very-secret")
        .env("CLAUDE_PID", "4242")
        .env("HOME", "/nonexistent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&payload(
            "UserPromptSubmit",
            r#","prompt":"my private prompt""#,
        ))
        .unwrap();
    let out = child.wait_with_output().unwrap();
    let took = started.elapsed();
    assert!(out.status.success());
    assert!(out.stdout.is_empty(), "{:?}", out.stdout);
    assert!(out.stderr.is_empty(), "{:?}", out.stderr);
    assert!(took < Duration::from_secs(2), "{took:?}");
    let text = fs::read_to_string(&state).unwrap();
    assert!(!text.contains("tok-very-secret"));
    assert!(!text.contains("private prompt"));
    assert!(!text.contains("/home/u"));
    let r = read_state(&state).unwrap();
    assert_eq!(
        (r.state, r.event.as_str()),
        (HookState::Busy, "UserPromptSubmit")
    );
    // The Claude Code that ran the hook (T-INV-31).
    assert_eq!(r.claude_pid, Some(4242));
}
