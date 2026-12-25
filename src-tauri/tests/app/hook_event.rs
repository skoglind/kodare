//! What each part of the hook makes of a message that is not as expected: a field of the wrong type, an event Kodare does
//! not know, one too large, and what is no message at all.

use std::path::{Path, PathBuf};

use kodare_core::usage_rules::{in_force, Figure, Figures, Limits, Mode, UsageRules};
use kodare_lib::agent::claude::hook_event::MAX_MESSAGE;
use kodare_lib::agent::claude::hooks::hook_run_from;
use kodare_lib::claude_hooks::{file, AGENTS, GATE, LIMITS, STATE};
use kodare_lib::private_file::write_private;
use kodare_lib::pty::hooks::HookFiles;
use kodare_lib::pty::interrupted::folder;
use kodare_lib::session_keep::Kept;
use serde_json::{json, Value};

const ID: &str = "0b7f3c1e-terminal";
const SESSION: &str = "4a61ca38-b6e2-46cd-b37e-eb87e660de41";
const OTHER: &str = "c6254822-255c-49c0-95e9-3e9f0589a0db";

struct Terminal {
    tmp: tempfile::TempDir,
    files: HookFiles,
}

impl Terminal {
    /// In a session with a prompt.
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let runtime = tmp.path().join("rt");
        std::fs::create_dir(&runtime).unwrap();
        kodare_core::platform::os::set_mode(&runtime, 0o700).unwrap();
        let kept = folder(Some(&tmp.path().join("state"))).unwrap();
        let mut files = HookFiles::prepare(Some(&runtime), ID, "hook").unwrap();
        files.keep(kept.join("k.json"), &Kept::new("p", tmp.path(), "."));
        let t = Self { tmp, files };
        // Both the session and an agent are told of these.
        let rules = UsageRules {
            mode: Mode::Advise,
            ..UsageRules::default()
        };
        let figures = Figures {
            captured_at: 1,
            five_hour: Some(Figure {
                percent: 99.0,
                resets_at: Some(9_000_000),
            }),
            seven_day: None,
        };
        let limits = Limits::of(Mode::Advise, &in_force(&rules, Some(&figures), 1));
        write_private(&t.path(LIMITS), &serde_json::to_vec(&limits).unwrap()).unwrap();
        t.hook(
            &t.message("UserPromptSubmit", SESSION, json!({ "prompt": "go on" })),
            1,
        );
        t
    }

    fn path(&self, kind: &str) -> PathBuf {
        file(Some(&self.tmp.path().join("rt")), ID, kind).unwrap()
    }

    fn message(&self, event: &str, session: &str, more: Value) -> Value {
        let mut message = json!({ "hook_event_name": event, "session_id": session,
            "transcript_path": self.tmp.path().join(format!("{session}.jsonl")), "cwd": self.tmp.path() });
        let all = message.as_object_mut().unwrap();
        all.extend(more.as_object().unwrap().clone());
        message
    }

    /// A tool's end in another session: every part has something to do with it.
    fn tool_ended(&self, more: Value) -> Value {
        let mut message = self.message(
            "PostToolUse",
            OTHER,
            json!({ "tool_name": "Edit", "tool_use_id": "c1", "tool_input": { "file_path": "/x" } }),
        );
        message
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        message
    }

    fn hook(&self, message: &Value, at: i64) -> String {
        self.hook_bytes(message.to_string().as_bytes(), at)
    }

    fn hook_bytes(&self, input: &[u8], at: i64) -> String {
        let mut out = Vec::new();
        let runtime = self.tmp.path().join("rt");
        let code = hook_run_from(input, Some(&runtime), Some(ID), None, at, &mut out);
        assert_eq!(code, 0);
        String::from_utf8(out).unwrap()
    }

    /// What was done with `input`: the state that the user sees, the count for the usage rules, the gate for lines that
    /// are typed, what a killed session goes on with, and a word to Claude Code.
    fn acted(&self, input: &[u8]) -> String {
        let read = |p: &Path| std::fs::read(p).ok();
        let kept = self.files.kept().unwrap().to_path_buf();
        let parts = [
            ("state", self.path(STATE)),
            ("rules", self.path(AGENTS)),
            ("gate", self.path(GATE)),
            ("kept", kept),
        ];
        let before: Vec<_> = parts.iter().map(|(_, p)| read(p)).collect();
        let said = self.hook_bytes(input, 100_000);
        let mut acted: Vec<&str> = parts
            .iter()
            .zip(&before)
            .filter(|((_, p), old)| read(p) != **old)
            .map(|((name, _), _)| *name)
            .collect();
        if !said.is_empty() {
            acted.push("says");
        }
        acted.join(" ")
    }
}

#[test]
fn a_field_of_the_wrong_type_stops_only_the_parts_that_read_it() {
    let all = "state rules gate kept says";
    let cases: &[(Value, &str)] = &[
        (json!({}), all),
        (json!({ "something_new": 5 }), all),
        (json!({ "tool_input": 5 }), all),
        (json!({ "agent_id": null }), all),
        // What it is about is not known: nothing is done.
        (json!({ "hook_event_name": 5 }), ""),
        // Not whose it is: it works, and nothing is kept or said under a wrong name.
        (json!({ "session_id": 5 }), "state rules"),
        (json!({ "session_id": "../x" }), "state rules"),
        (json!({ "agent_id": 5 }), "state"),
        // Only what this field is for is left out.
        (json!({ "transcript_path": 5 }), "state rules gate says"),
        (json!({ "tool_name": 5 }), "state rules kept says"),
        (json!({ "background_tasks": [5] }), "state rules says"),
    ];
    let mut wrong = String::new();
    for (more, want) in cases {
        let t = Terminal::new();
        let got = t.acted(t.tool_ended(more.clone()).to_string().as_bytes());
        if got != *want {
            wrong += &format!("{more}: {got}\n");
        }
    }
    assert!(wrong.is_empty(), "\n{wrong}");
}

#[test]
fn an_unknown_event_a_too_large_one_and_no_message() {
    let t = Terminal::new();
    let big = "a".repeat(MAX_MESSAGE);
    let named = |event: &str| {
        t.tool_ended(json!({ "hook_event_name": event }))
            .to_string()
    };
    let cases: Vec<(&str, String, &str)> = vec![
        ("unknown", named("SomethingNew"), "rules gate kept"),
        ("not a word", named("Stop\n"), "rules gate kept"),
        (
            "large result",
            t.tool_ended(json!({ "tool_response": big })).to_string(),
            "gate kept",
        ),
        (
            "large input",
            t.tool_ended(json!({ "tool_input": { "content": big } }))
                .to_string(),
            "gate kept",
        ),
        ("nothing", String::new(), ""),
        ("no JSON", "hello".into(), ""),
        ("a list", "[1]".into(), ""),
        ("cut", named("Stop")[..40].into(), ""),
    ];
    let mut wrong = String::new();
    for (what, input, want) in cases {
        let got = Terminal::new().acted(input.as_bytes());
        if got != want {
            wrong += &format!("{what}: {got}\n");
        }
    }
    assert!(wrong.is_empty(), "\n{wrong}");
}
