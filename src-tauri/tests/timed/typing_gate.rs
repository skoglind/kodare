//! The gate for lines Kodare types into a working Claude Code, with hook payloads as Claude Code
//! 2.1.353 sends them.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use kodare_core::time::now_ms as now;
use kodare_lib::claude_hooks::{file, GATE};
use kodare_lib::typing_gate::{hold, read_gate, release, SETTLE_MS};
use serde_json::{json, Value};

use crate::support::hooks::{self, ID};

struct Terminal {
    _tmp: tempfile::TempDir,
    runtime: PathBuf,
}

impl Terminal {
    fn new() -> Self {
        let (tmp, runtime) = hooks::runtime();
        hooks::open(&runtime, ID);
        Self { _tmp: tmp, runtime }
    }

    fn gate(&self) -> PathBuf {
        file(Some(&self.runtime), ID, GATE).unwrap()
    }

    fn hook(&self, name: &str, more: Value) {
        hooks::hook(&self.runtime, ID, &hooks::message(name, &more), now());
    }

    fn begins(&self, call: &str, tool: &str) {
        self.hook(
            "PreToolUse",
            json!({ "tool_name": tool, "tool_use_id": call }),
        );
    }

    fn ends(&self, call: &str) {
        self.hook(
            "PostToolUse",
            json!({ "tool_name": "Bash", "tool_use_id": call }),
        );
    }

    /// Whether a line could be typed `after` ms from now; the gate is open again afterwards.
    fn free(&self, after: i64) -> bool {
        let free = hold(&self.gate(), || now() + after);
        release(&self.gate());
        free
    }
}

#[test]
fn a_call_that_may_still_ask_holds_the_line_back_until_it_settles_or_ends() {
    let t = Terminal::new();
    assert!(t.free(0), "nothing under way");
    t.begins("c1", "Bash");
    assert!(!t.free(0));
    assert!(t.free(SETTLE_MS + 1), "a long command that did not ask");
    t.ends("c1");
    assert!(t.free(0));
}

#[test]
fn a_question_holds_the_line_back_for_as_long_as_it_is_open() {
    let t = Terminal::new();
    let late = SETTLE_MS * 100;
    for tool in ["AskUserQuestion", "ExitPlanMode", "mcp__forms__ask"] {
        t.begins("c1", tool);
        assert!(!t.free(late), "{tool}");
        t.ends("c1");
        assert!(t.free(0), "{tool}");
    }
    // A permission: the request names the tool, not the call.
    t.begins("c1", "Bash");
    t.begins("c2", "Read");
    t.hook("PermissionRequest", json!({ "tool_name": "Bash" }));
    assert!(!t.free(late));
    t.ends("c1");
    assert!(t.free(late));
    // An agent's question is its own; the end of the main session's turn does not answer it.
    let agent = json!({ "agent_id": "a1", "tool_name": "Bash", "tool_use_id": "c3" });
    t.hook("PreToolUse", agent.clone());
    t.hook("PermissionRequest", agent);
    t.hook("Stop", json!({}));
    assert!(!t.free(late));
    t.hook("SubagentStop", json!({ "agent_id": "a1" }));
    assert!(t.free(late));
    // An agent that ended without its event: the end of a turn lists those that run.
    t.hook("PreToolUse", agent_call("a2"));
    t.hook("PreToolUse", agent_call("a3"));
    t.hook(
        "Stop",
        json!({ "background_tasks": [{ "id": "a3", "type": "subagent" }] }),
    );
    let left = || read_gate(&t.gate()).tools.into_keys().collect::<Vec<_>>();
    assert_eq!(left(), ["call-a3"]);
    // A workflow is listed without its agents (Claude Code 2.1.353): the call may be one of theirs.
    t.hook(
        "Stop",
        json!({ "background_tasks": [{ "id": "w1", "type": "workflow" }] }),
    );
    assert_eq!(left(), ["call-a3"]);
    t.hook("Stop", json!({ "background_tasks": [] }));
    assert!(left().is_empty());
}

fn agent_call(agent: &str) -> Value {
    json!({ "agent_id": agent, "tool_name": "Bash", "tool_use_id": format!("call-{agent}") })
}

#[test]
fn the_end_of_a_call_with_a_very_large_result_is_seen() {
    let t = Terminal::new();
    t.begins("c1", "mcp__browser__screenshot");
    let image = "A".repeat(3 * 1024 * 1024);
    t.hook(
        "PostToolUse",
        json!({ "tool_response": { "data": image }, "tool_use_id": "c1" }),
    );
    assert!(t.free(0));
}

#[test]
fn a_question_without_an_answer_does_not_hold_for_good() {
    let t = Terminal::new();
    t.begins("c1", "AskUserQuestion");
    t.hook("Interrupt", json!({ "source": "user", "reason": "stop" }));
    assert!(t.free(0));
    // Another session.
    t.begins("c4", "AskUserQuestion");
    t.hook("SessionStart", json!({ "session_id": "s2" }));
    assert!(t.free(0));
}

#[test]
fn new_calls_wait_while_a_line_is_typed() {
    let t = Terminal::new();
    assert!(hold(&t.gate(), now));
    assert!(!hold(&t.gate(), now), "the first may not be read yet");
    let until = read_gate(&t.gate()).until;
    t.begins("c1", "AskUserQuestion");
    assert!(now() >= until);
    assert!(read_gate(&t.gate()).tools.contains_key("c1"));
    // Not for a hold that a clock set back would make long.
    t.ends("c1");
    assert!(hold(&t.gate(), || now() + 3_600_000));
    let start = Instant::now();
    t.begins("c2", "Bash");
    assert!(start.elapsed() < Duration::from_secs(60));
}
