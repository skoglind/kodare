//! Heavy commands wait in Claude Code's hook until there is room, are refused after a while, and never hold up anything
//! else.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kodare_core::heavy::{Heavy, HEAVY_VERSION};
use kodare_lib::agent::claude::hook_event::HookEvent;
use kodare_lib::heavy_hook::{publish, waiting};
use serde_json::{json, Value};

use crate::support::hooks::{self, ID};

const GB: u64 = 1 << 30;
const SHORT: Duration = Duration::from_millis(60);
const PAUSE: Duration = Duration::from_millis(5);

/// With a terminal's id, for as long as `patience`.
fn run(message: &Value, runtime: &Path, id: &str, patience: Duration) -> Option<Value> {
    let event = HookEvent::read(message.to_string().as_bytes())?;
    kodare_lib::agent::claude::room::run(&event, Some(runtime), id, patience, PAUSE, now)
}

fn terminal() -> (tempfile::TempDir, PathBuf) {
    let (tmp, runtime) = hooks::runtime();
    hooks::open(&runtime, ID);
    (tmp, runtime)
}

fn now() -> i64 {
    kodare_core::time::now_ms()
}

/// `cargo test` uses 6 GB.
fn tell(runtime: &Path, left: u64, running: u64) {
    let heavy = Heavy {
        version: HEAVY_VERSION,
        at: now(),
        left: left * GB,
        running: running * GB,
        costs: [("cargo test".to_owned(), 6 * GB)].into(),
    };
    publish(Some(runtime), Some(&heavy));
}

fn call(id: &str, tool: &str, command: &str) -> Value {
    let input = json!({ "command": command });
    let more = json!({ "tool_name": tool, "tool_use_id": id, "tool_input": input });
    hooks::message("PreToolUse", &more)
}

fn ask(runtime: &Path, id: &str, command: &str) -> Option<Value> {
    run(&call(id, "Bash", command), runtime, ID, SHORT)
}

#[test]
fn a_heavy_command_that_does_not_fit_is_refused_after_a_while_with_the_reason() {
    let (_tmp, rt) = terminal();
    tell(&rt, 3, 4);
    let began = Instant::now();
    let answer = ask(&rt, "a", "cd x && cargo test --workspace").expect("refused");
    assert!(began.elapsed() >= SHORT);
    let said = &answer["hookSpecificOutput"];
    assert_eq!(said["permissionDecision"], "deny");
    let why = said["permissionDecisionReason"].as_str().unwrap();
    for part in ["Kodare: ", "`cargo test`", "6.0 GB", "3.0 GB"] {
        assert!(why.contains(part), "{why}");
    }
    assert_eq!(waiting(Some(&rt), now()).len(), 0);
}

#[test]
fn it_starts_as_soon_as_there_is_room_and_is_seen_to_wait_until_then() {
    let (_tmp, rt) = terminal();
    tell(&rt, 3, 4);
    let other = rt.clone();
    let hook = std::thread::spawn(move || {
        let input = call("a", "Bash", "cargo test");
        run(&input, &other, ID, Duration::from_secs(20))
    });
    let until = Instant::now() + Duration::from_secs(10);
    while !waiting(Some(&rt), now()).contains(ID) {
        assert!(Instant::now() < until, "it does not wait");
        std::thread::sleep(PAUSE);
    }
    tell(&rt, 9, 4);
    assert_eq!(hook.join().unwrap(), None);
    assert!(waiting(Some(&rt), now()).is_empty());
    // The next one does not count on the same room.
    assert!(ask(&rt, "b", "cargo test").is_some());
}

#[test]
fn nothing_else_waits() {
    let (_tmp, rt) = terminal();
    // Kodare has said nothing yet, or the user has the rule off.
    assert_eq!(ask(&rt, "a", "cargo test"), None);
    tell(&rt, 0, 4);
    publish(Some(&rt), None);
    assert_eq!(ask(&rt, "a", "cargo test"), None);
    tell(&rt, 0, 4);
    for command in ["cargo fmt", "ls", "echo cargo test", ""] {
        assert_eq!(ask(&rt, "a", command), None, "{command}");
    }
    let read = call("a", "Read", "cargo test");
    assert_eq!(run(&read, &rt, ID, SHORT), None);
    // Not a terminal of Kodare's.
    let input = call("a", "Bash", "cargo test");
    assert_eq!(run(&input, &rt, "other", SHORT), None);
}
