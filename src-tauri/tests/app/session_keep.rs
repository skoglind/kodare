//! Going on in a Claude Code session that was closed or killed: what the hooks keep, when it is offered, and what the session
//! is told. Payloads as Claude Code 2.1.356 sends them (tried 2026-12-22).
//! Unix only: a process that names itself `claude`.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

use kodare_lib::agent::claude::hooks::hook_run_from;
use kodare_lib::agent::{is_alive, AgentId};
use kodare_lib::pty::hooks::HookFiles;
use kodare_lib::pty::interrupted::{find, folder, offered};
use kodare_lib::session_keep::{read, write, Kept};
use serde_json::{json, Value};

const SESSION: &str = "4a61ca38-b6e2-46cd-b37e-eb87e660de41";
const OTHER: &str = "c6254822-255c-49c0-95e9-3e9f0589a0db";
const PROJECT: &str = "11111111-2222-4333-8444-555555555555";

struct World {
    tmp: tempfile::TempDir,
}

/// A Claude terminal with its hooks, and a process that stands for its Claude Code.
struct Terminal<'a> {
    world: &'a World,
    id: &'a str,
    files: HookFiles,
    claude: Child,
}

impl World {
    fn new() -> Self {
        let world = World {
            tmp: tempfile::tempdir().unwrap(),
        };
        std::fs::create_dir(world.path("rt")).unwrap();
        kodare_core::platform::os::set_mode(world.path("rt"), 0o700).unwrap();
        std::fs::create_dir_all(world.path("project/.git")).unwrap();
        std::fs::write(world.path("project/.git/HEAD"), "ref: refs/heads/fix/a\n").unwrap();
        std::fs::create_dir_all(world.path("claude/projects/-project")).unwrap();
        std::fs::create_dir_all(world.path("claude/sessions")).unwrap();
        for session in [SESSION, OTHER] {
            std::fs::write(world.transcript(session), "{}\n").unwrap();
        }
        world
    }

    fn path(&self, name: &str) -> PathBuf {
        self.tmp.path().join(name)
    }

    /// In a configuration folder like Claude Code's.
    fn transcript(&self, session: &str) -> PathBuf {
        self.path(&format!("claude/projects/-project/{session}.jsonl"))
    }

    fn folder(&self) -> PathBuf {
        folder(Some(&self.path("state"))).unwrap()
    }

    fn find(&self) -> Option<Kept> {
        find(
            &self.folder(),
            PROJECT,
            &self.path("project"),
            Some(AgentId::Claude),
        )
        .map(|(_, kept)| kept)
    }

    fn terminal<'a>(&'a self, id: &'a str) -> Terminal<'a> {
        // Named `claude`, as the check for a live one asks.
        let sleep = ["/usr/bin/sleep", "/bin/sleep"]
            .into_iter()
            .find(|p| Path::new(p).is_file())
            .unwrap();
        let mut claude = Command::new(sleep);
        std::os::unix::process::CommandExt::arg0(&mut claude, "claude");
        let mut files = HookFiles::prepare(Some(&self.path("rt")), id, "hook").unwrap();
        files.keep(
            self.folder().join(format!("{id}.json")),
            &Kept::new(PROJECT, &self.path("project"), "."),
        );
        let claude = claude.arg("600").spawn().unwrap();
        // Just begun, it has no name for a moment.
        let until = Instant::now() + Duration::from_secs(10);
        while !is_alive(AgentId::Claude, claude.id()) {
            assert!(Instant::now() < until, "the stand-in has no name");
            std::thread::sleep(Duration::from_millis(1));
        }
        Terminal {
            world: self,
            id,
            files,
            claude,
        }
    }
}

impl Terminal<'_> {
    fn event(&self, name: &str, more: Value) {
        self.event_of(SESSION, name, more);
    }

    fn event_of(&self, session: &str, name: &str, more: Value) {
        // Of two events in the same millisecond the busier state stays.
        std::thread::sleep(Duration::from_millis(2));
        let mut event = json!({ "hook_event_name": name, "session_id": session,
            "transcript_path": self.world.transcript(session), "cwd": self.world.path("project") });
        event
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        hook_run_from(
            event.to_string().as_bytes(),
            Some(&self.world.path("rt")),
            Some(self.id),
            Some(self.claude.id()),
            kodare_core::time::now_ms(),
            &mut std::io::sink(),
        );
    }

    fn prompt(&self, text: &str) {
        self.event("UserPromptSubmit", json!({ "prompt": text }));
    }

    fn kept(&self) -> Option<Kept> {
        read(self.files.kept().unwrap())
    }

    fn kill(&mut self) {
        self.claude.kill().unwrap();
        self.claude.wait().unwrap();
    }
}

impl Drop for Terminal<'_> {
    fn drop(&mut self) {
        let _ = self.claude.kill();
        let _ = self.claude.wait();
    }
}

#[test]
fn what_is_kept_of_a_session_holds_none_of_its_input() {
    let w = World::new();
    let t = w.terminal("t-1");
    t.event("SessionStart", json!({ "source": "startup" }));
    t.prompt("SECRET prompt");
    t.event(
        "PreToolUse",
        json!({ "tool_name": "Agent", "tool_use_id": "c1",
            "tool_input": { "prompt": "SECRET", "description": "Look around" } }),
    );
    let agent = json!({ "agent_id": "a629", "agent_type": "general-purpose" });
    t.event("SubagentStart", agent.clone());
    t.event(
        "Stop",
        json!({ "background_tasks": [
            { "id": "a629", "type": "subagent", "status": "running", "description": "Look around",
              "agent_type": "general-purpose" },
            { "id": "b1", "type": "shell", "status": "running", "description": "Wait", "command": "SECRET" },
        ] }),
    );
    let kept = t.kept().unwrap();
    assert_eq!(kept.session.as_deref(), Some(SESSION));
    assert_eq!(kept.agents["a629"].what, "Look around");
    assert!(kept.working);
    let file = t.files.kept().unwrap();
    assert!(!std::fs::read_to_string(file).unwrap().contains("SECRET"));
    let mode = kodare_core::platform::os::mode_of(&std::fs::metadata(file).unwrap());
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn a_session_the_user_ended_or_that_is_empty_is_not_gone_on_in() {
    let w = World::new();
    type End = fn(&Terminal);
    let ends: [(&str, End); 5] = [
        ("restart", |t| t.files.ended()),
        ("exit", |t| {
            t.event("SessionEnd", json!({ "reason": "prompt_input_exit" }))
        }),
        ("clear", |t| {
            t.event("SessionEnd", json!({ "reason": "clear" }));
            t.event_of(OTHER, "SessionStart", json!({ "source": "clear" }));
        }),
        ("gone", |t| {
            std::fs::remove_file(t.world.transcript(SESSION)).unwrap();
        }),
        ("moved", |t| {
            std::fs::remove_dir_all(t.world.path("project")).unwrap();
        }),
    ];
    for (name, end) in ends {
        let mut t = w.terminal("t-1");
        t.prompt("work");
        end(&t);
        t.files.closed(true);
        t.kill();
        assert_eq!(w.find(), None, "{name}");
        assert!(!t.files.kept().unwrap().exists(), "{name}");
    }
}

#[test]
fn a_session_that_runs_elsewhere_is_not_gone_on_in() {
    let w = World::new();
    let mut t = w.terminal("t-1");
    t.prompt("work");
    t.files.closed(true);
    t.kill();
    let mut other = w.terminal("t-2");
    let list = w.path("claude/sessions").join("1.json");
    let running = json!({ "pid": other.claude.id(), "sessionId": OTHER, "status": "idle" });
    std::fs::write(&list, running.to_string()).unwrap();
    assert!(offered(t.files.kept().unwrap()).is_some());
    let running = json!({ "pid": other.claude.id(), "sessionId": SESSION });
    std::fs::write(&list, running.to_string()).unwrap();
    assert!(offered(t.files.kept().unwrap()).is_none());
    // Its Claude Code was killed, so the list still has it.
    other.kill();
    assert!(offered(t.files.kept().unwrap()).is_some());
}

#[test]
fn a_damaged_or_foreign_file_and_a_session_that_is_gone_offer_nothing() {
    let w = World::new();
    let file = w.folder().join("t-9.json");
    let good = Kept {
        session: Some(SESSION.into()),
        transcript: w.transcript(SESSION),
        // No Kodare's and no Claude Code's.
        owner: u32::MAX,
        ..Kept::new(PROJECT, &w.path("project"), ".")
    };
    let try_with = |kept: Kept| {
        write(&file, &kept).unwrap();
        w.find()
    };
    assert_eq!(try_with(good.clone()), Some(good.clone()));
    for session in ["--dangerously-skip-permissions", "../x", "", "4a61ca38"] {
        let transcript = w.transcript(session);
        std::fs::write(&transcript, "{}\n").unwrap();
        let bad = Kept {
            session: Some(session.into()),
            transcript,
            ..good.clone()
        };
        assert_eq!(try_with(bad), None, "{session}");
    }
    assert!(try_with(Kept {
        version: 9,
        ..good.clone()
    })
    .is_none());

    write(&file, &good).unwrap();
    std::fs::write(&file, "{ not json").unwrap();
    assert_eq!(w.find(), None);
    std::fs::remove_file(&file).unwrap();
    // A link, such as one to a project's file; a file others can write.
    let elsewhere = w.path("project/kept.json");
    std::fs::write(&elsewhere, serde_json::to_vec(&good).unwrap()).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &file).unwrap();
    assert_eq!(w.find(), None);
    std::fs::remove_file(&file).unwrap();
    std::fs::copy(&elsewhere, &file).unwrap();
    kodare_core::platform::os::set_mode(&file, 0o666).unwrap();
    assert_eq!(w.find(), None);
    std::fs::remove_file(&file).unwrap();

    // Claude Code has removed the session: the file goes too.
    std::fs::remove_file(w.transcript(SESSION)).unwrap();
    assert_eq!(try_with(good), None);
    assert!(!file.exists());
}
