//! One Claude terminal's hook, with payloads as Claude Code 2.1.353 sends them.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};

use kodare_core::usage_rules::{
    in_force, Figure, Figures, InForce, Limits, Mode, Runs, UsageRules,
};
use kodare_lib::claude_hooks::{file, AGENTS, LIMITS};
use kodare_lib::private_file::write_private;
use kodare_lib::usage_rules_hook::{read_agents, Agents};
use serde_json::{json, Value};

use crate::support::hooks::{self, ID};

const NOW: i64 = 1_800_000_000_000;

struct Terminal {
    _tmp: Option<tempfile::TempDir>,
    runtime: PathBuf,
    id: String,
    /// Of the next event, and the ms to the one after it: of two in the same ms the busier one stands.
    clock: AtomicI64,
    step: i64,
}

impl Terminal {
    fn new() -> Self {
        let (tmp, runtime) = hooks::runtime();
        hooks::open(&runtime, ID);
        Self {
            _tmp: Some(tmp),
            step: 0,
            ..Self::of(&runtime, ID)
        }
    }

    /// One that Kodare started.
    fn of(runtime: &Path, id: &str) -> Self {
        Self {
            _tmp: None,
            runtime: runtime.to_owned(),
            id: id.to_owned(),
            clock: AtomicI64::new(NOW),
            step: 1,
        }
    }

    fn path(&self, kind: &str) -> PathBuf {
        file(Some(&self.runtime), &self.id, kind).unwrap()
    }

    /// `five`: percent of the 5-hour quota.
    fn at(&self, mode: Mode, five: f64) {
        let rules = UsageRules {
            mode,
            ..UsageRules::default()
        };
        let f = Figures {
            captured_at: NOW,
            five_hour: Some(Figure {
                percent: five,
                resets_at: Some(NOW + 3_600_000),
            }),
            seven_day: None,
        };
        let limits = Limits::of(mode, &in_force(&rules, Some(&f), NOW));
        write_private(&self.path(LIMITS), &serde_json::to_vec(&limits).unwrap()).unwrap();
    }

    fn agents_with(&self, mode: Mode, model: Option<&str>, effort: Option<&str>) {
        let limits = Limits {
            agents: Runs {
                model: model.map(str::to_owned),
                effort: effort.map(str::to_owned),
            },
            ..Limits::of(mode, &InForce::none())
        };
        write_private(&self.path(LIMITS), &serde_json::to_vec(&limits).unwrap()).unwrap();
    }

    /// The user ended the turn. Not by `hook`: the gate goes by the system's clock there.
    fn interrupted(&self) {
        let event = br#"{"hook_event_name":"Interrupt","source":"user","reason":"stop"}"#;
        let event = kodare_lib::agent::claude::hook_event::HookEvent::read(event).unwrap();
        kodare_lib::agent::claude::gate::pass(&event, Some(&self.runtime), &self.id, || NOW + 1);
    }

    fn hook(&self, event: Value) -> Option<Value> {
        let now = self.clock.fetch_add(self.step, Ordering::Relaxed);
        hooks::hook(&self.runtime, &self.id, &event, now)
    }

    fn agents(&self) -> Agents {
        read_agents(&self.path(AGENTS))
    }

    /// None when it may go on, else why not.
    fn agent(&self, call: &str) -> Option<String> {
        refusal(self.hook(
            json!({ "hook_event_name": "PreToolUse", "tool_name": "Agent",
            "tool_use_id": call, "tool_input": { "prompt": "look" } }),
        ))
    }

    fn started(&self, id: &str) {
        assert_eq!(
            self.hook(json!({ "hook_event_name": "SubagentStart", "agent_id": id })),
            None
        );
    }

    fn used(&self, agent: Option<&str>) -> Option<String> {
        let mut e =
            json!({ "hook_event_name": "PostToolUse", "tool_name": "Read", "tool_use_id": "t" });
        if let Some(id) = agent {
            e["agent_id"] = id.into();
        }
        said(self.hook(e))
    }
}

fn refusal(answer: Option<Value>) -> Option<String> {
    let o = answer?["hookSpecificOutput"].clone();
    assert_eq!(o["hookEventName"], "PreToolUse");
    assert_eq!(o["permissionDecision"], "deny");
    Some(o["permissionDecisionReason"].as_str().unwrap().to_owned())
}

fn said(answer: Option<Value>) -> Option<String> {
    let o = answer?["hookSpecificOutput"].clone();
    assert!(o.get("permissionDecision").is_none());
    Some(o["additionalContext"].as_str().unwrap().to_owned())
}

#[test]
fn calls_of_one_message_cannot_pass_the_maximum_together() {
    for _ in 0..50 {
        let t = Terminal::new();
        t.at(Mode::Enforce, 72.0);
        let together = std::sync::Barrier::new(8);
        let refused: usize = std::thread::scope(|s| {
            let call = |n| {
                let (t, together) = (&t, &together);
                s.spawn(move || {
                    together.wait();
                    t.agent(&format!("c{n}")).is_some()
                })
            };
            let all: Vec<_> = (0..8).map(call).collect();
            all.into_iter()
                .map(|h| usize::from(h.join().unwrap()))
                .sum()
        });
        assert_eq!((refused, t.agents().count()), (6, 2));
    }
}

#[test]
fn an_ended_agent_makes_room() {
    let t = Terminal::new();
    t.at(Mode::Enforce, 72.0);
    assert_eq!(t.agent("c1"), None);
    assert_eq!(t.agent("c2"), None);
    t.started("a1");
    t.started("a2");
    assert_eq!(t.agents().count(), 2);
    assert!(t.agent("c3").is_some());
    t.hook(json!({ "hook_event_name": "SubagentStop", "agent_id": "a1" }));
    assert_eq!(t.agent("c4"), None);
    assert!(t.agent("c5").is_some());
    // A call that failed before its agent started gives its place back.
    t.hook(json!({ "hook_event_name": "PostToolUseFailure", "tool_name": "Agent", "tool_use_id": "c4" }));
    assert_eq!(t.agent("c6"), None);
}

#[test]
fn agents_lost_to_an_interrupt_do_not_refuse_the_next_turns() {
    let t = Terminal::new();
    t.at(Mode::Enforce, 72.0);
    let prompt = || t.hook(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "go" }));
    t.started("a1");
    t.started("a2");
    // The turn ended by itself with both running: a prompt changes nothing.
    t.hook(
        json!({ "hook_event_name": "StopFailure", "background_tasks": [
        { "id": "a1", "type": "subagent" }, { "id": "a2", "type": "subagent" }] }),
    );
    prompt();
    assert!(t.agent("c1").is_some());
    // A prompt queued while the turn goes on changes nothing.
    prompt();
    assert_eq!(t.agents().count(), 2);
    // Interrupted: the next prompt starts at none, and one that does run is counted when it works.
    t.interrupted();
    prompt();
    assert_eq!(t.agents().count(), 0);
    t.used(Some("a2"));
    assert_eq!(t.agents().count(), 1);
    t.interrupted();
    prompt();
    assert_eq!(t.agent("c2"), None);
}

#[test]
fn work_and_the_user_are_told_from_looks_and_kodares_lines() {
    let used = |tool: &str, input: Value| {
        let t = Terminal::new();
        t.hook(json!({ "hook_event_name": "PostToolUse", "tool_name": tool, "tool_input": input }));
        (t.agents().acted, t.agents().user)
    };
    for (tool, input, works) in [
        ("Edit", json!({}), true),
        ("Agent", json!({}), true),
        ("Read", json!({}), false),
        ("Grep", json!({}), false),
        (
            "Bash",
            json!({ "command": "git status -s; git log -3 | head -5 2>/dev/null" }),
            false,
        ),
        ("Bash", json!({ "command": "sed -i s/a/b/ a.md" }), true),
        ("Bash", json!({ "command": "echo a 2>&1>notes.md" }), true),
        (
            "Bash",
            json!({ "command": "git status && git commit -m x" }),
            true,
        ),
        ("Bash", json!({ "command": "echo new >> notes.md" }), true),
    ] {
        let expected = if works { NOW } else { 0 };
        assert_eq!(used(tool, input.clone()), (expected, 0), "{tool} {input}");
    }
    assert_eq!(used("AskUserQuestion", json!({})), (0, NOW));
    for (prompt, user) in [
        ("go on", NOW),
        ("Kodare: keep going: the user is away", 0),
        ("Kodare is about to close: save", 0),
        ("<task-notification>done</task-notification>", 0),
    ] {
        let t = Terminal::new();
        t.hook(json!({ "hook_event_name": "UserPromptSubmit", "prompt": prompt }));
        assert_eq!(t.agents().user, user, "{prompt}");
    }

    // The worklog written before a pause: else that and "keep going" would wake each other.
    let t = Terminal::new();
    let acts = |prompt: &str| {
        t.hook(json!({ "hook_event_name": "Stop" }));
        t.hook(json!({ "hook_event_name": "UserPromptSubmit", "prompt": prompt }));
        t.hook(json!({ "hook_event_name": "PostToolUse", "tool_name": "Edit" }));
        t.agents().acted
    };
    assert_eq!(acts("Kodare: pause: save the worklog"), 0);
    assert_eq!(acts("Kodare: keep going: the user is away"), NOW);
}

#[test]
fn a_level_is_told_once_to_the_main_session_and_to_each_agent() {
    let t = Terminal::new();
    t.started("a1");
    t.started("a2");
    t.at(Mode::Enforce, 86.0);
    assert!(t.used(None).unwrap().contains("no new agents"));
    assert_eq!(t.used(None), None);
    assert!(t.used(Some("a1")).unwrap().contains("finish safely"));
    assert_eq!(t.used(Some("a1")), None);
    assert!(t.used(Some("a2")).is_some());
    t.at(Mode::Enforce, 90.0);
    assert_eq!(t.used(None), None);
    t.at(Mode::Enforce, 97.0);
    assert!(t.used(None).unwrap().contains("ends its turn"));
    assert_eq!(t.used(Some("a1")), None);
    // After a compaction the main session may have forgotten it.
    t.hook(json!({ "hook_event_name": "SessionStart", "source": "compact" }));
    assert!(t.used(None).is_some());
    t.at(Mode::Enforce, 3.0);
    let prompt = || said(t.hook(json!({ "hook_event_name": "UserPromptSubmit" })));
    assert!(prompt().unwrap().contains("lifted"));
    assert_eq!(prompt(), None);
}

#[test]
fn a_new_agent_gets_the_levels_model_and_effort() {
    let t = Terminal::new();
    let call = |input: Value| {
        t.hook(
            json!({ "hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_use_id": "c",
            "tool_input": input }),
        )
    };
    let changed = |input: Value| {
        let o = call(input).unwrap()["hookSpecificOutput"].clone();
        assert!(o.get("permissionDecision").is_none());
        o["updatedInput"].clone()
    };
    t.agents_with(Mode::Enforce, Some("sonnet"), Some("low"));
    assert_eq!(
        changed(json!({ "prompt": "look", "subagent_type": "mine", "model": "opus" })),
        json!({ "prompt": "look", "subagent_type": "mine", "model": "sonnet", "effort": "low" })
    );
    assert_eq!(t.agents().count(), 1);
    // A cheaper model that Claude chose is kept, by alias and by id; one not known is not taken as cheaper.
    for (asked, runs) in [
        ("haiku", "haiku"),
        ("claude-haiku-5-5", "claude-haiku-5-5"),
        ("claude-sonnet-4-6", "sonnet"),
        ("other", "sonnet"),
    ] {
        assert_eq!(
            changed(json!({ "prompt": "look", "model": asked })),
            json!({ "prompt": "look", "model": runs, "effort": "low" })
        );
    }
    // Started so already, as after a refusal of the changed call: left as it is.
    let right = json!({ "prompt": "look", "model": "sonnet", "effort": "low" });
    assert_eq!(call(right), None);
}

#[test]
fn only_the_switch_kodare_types_is_allowed_without_a_question() {
    let t = Terminal::new();
    let switch = |to: Value, source: &str| {
        t.hook(
            json!({ "hook_event_name": "PreModelSwitch", "requested_model": to, "source": source,
            "from_model": "claude-opus-5-6", "to_model": "claude-sonnet-5-6" }),
        )
    };
    let types = |to: Option<&str>| {
        let limits = Limits {
            switch_to: to.map(str::to_owned),
            ..Limits::of(Mode::Off, &InForce::none())
        };
        write_private(&t.path(LIMITS), &serde_json::to_vec(&limits).unwrap()).unwrap();
    };
    assert_eq!(switch("sonnet".into(), "command"), None);
    types(Some("sonnet"));
    let answer = switch("sonnet".into(), "command").unwrap();
    assert_eq!(answer["hookSpecificOutput"]["permissionDecision"], "allow");
    assert_eq!(switch("haiku".into(), "command"), None);
    assert_eq!(switch("sonnet".into(), "picker"), None);
    assert_eq!(switch(Value::Null, "command"), None);
    types(Some("default"));
    assert!(switch(Value::Null, "command").is_some());
    types(None);
    assert_eq!(switch(Value::Null, "command"), None);
}
