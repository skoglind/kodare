//! What Kodare tells Claude Code through its hooks: given once, to the right session, with the event that
//! fits, and by waking an idle one. Payloads as Claude Code 2.1.356 sends them (tried 2026-12-22).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use kodare_lib::agent::claude::tell::{wait, WAKE};
use kodare_lib::claude_hooks::{file, AGENTS, MESSAGES, SETTINGS, WAITER};
use kodare_lib::private_file::write_private;
use kodare_lib::session_tell::{read_messages, tell, tellable, untell, Message, Messages, Told};
use kodare_lib::usage_rules_hook::read_agents;
use serde_json::{json, Value};

use crate::support::hooks::{self, runtime, ID};

const DEC: &str = "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`.";
const PAUSE: &str = "Kodare: pause: this project has been idle.";
const NOW: i64 = 1_800_000_000_000;

struct Terminal<'a> {
    runtime: &'a Path,
    id: &'a str,
}

/// The text Claude Code gets and what the user sees.
type Said = Option<(String, Option<String>)>;

impl<'a> Terminal<'a> {
    fn new(runtime: &'a Path, id: &'a str) -> Self {
        let t = Self { runtime, id };
        hooks::open(runtime, id);
        t.event("SessionStart", json!({ "source": "startup" }));
        t
    }

    fn path(&self, kind: &str) -> PathBuf {
        file(Some(self.runtime), self.id, kind).unwrap()
    }

    fn event(&self, name: &str, more: Value) -> Said {
        // Of two events in the same millisecond the busier state stays.
        std::thread::sleep(Duration::from_millis(2));
        let event = hooks::message(name, &more);
        let answer = hooks::hook(self.runtime, self.id, &event, kodare_core::time::now_ms())?;
        assert_eq!(answer["hookSpecificOutput"]["hookEventName"], name);
        Some((
            answer["hookSpecificOutput"]["additionalContext"]
                .as_str()?
                .to_owned(),
            answer["systemMessage"].as_str().map(str::to_owned),
        ))
    }

    fn prompt(&self, text: &str) -> Said {
        self.event("UserPromptSubmit", json!({ "prompt": text }))
    }

    /// Claude Code begins the turn of a session that was woken.
    fn woken(&self) -> Said {
        self.prompt(&format!(
            "<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n{WAKE}"
        ))
    }

    fn tool(&self) -> Said {
        self.event("PostToolUse", json!({ "tool_name": "Read" }))
    }

    fn stop(&self) {
        assert_eq!(self.event("Stop", json!({ "background_tasks": [] })), None);
    }

    /// The app has `text` told while a turn runs, or to a session idle for `idle` ms.
    fn tell(&self, id: &str, text: &str, idle: Option<i64>) -> Told {
        let message = Message {
            id: id.into(),
            text: text.into(),
            idle: text == PAUSE,
            start: false,
        };
        tell(
            &self.path(MESSAGES),
            &self.path(WAITER),
            message,
            idle.map(|ms| NOW - ms),
            NOW,
        )
        .unwrap()
    }

    fn untell(&self, id: &str) -> bool {
        untell(&self.path(MESSAGES), id).unwrap()
    }
}

fn both(text: &str) -> Said {
    Some((text.into(), Some(text.into())))
}

#[test]
fn a_message_is_given_once_with_the_next_tool_result_or_prompt_of_the_main_session() {
    let (_t, run) = runtime();
    let t = Terminal::new(&run, ID);
    assert_eq!(t.prompt("hello"), None);
    assert_eq!(t.tell("a", DEC, None), Told::Waiting);
    assert_eq!(t.tell("a", DEC, None), Told::Waiting);
    // Not an agent's, and not with an event that carries no text.
    let of_agent = json!({ "tool_name": "Read", "agent_id": "x" });
    assert_eq!(t.event("PostToolUse", of_agent), None);
    assert_eq!(t.event("PreToolUse", json!({ "tool_name": "Read" })), None);
    assert_eq!(t.tool(), both(DEC));
    assert_eq!(t.tell("a", DEC, None), Told::Given);
    assert!(t.untell("a"));
    assert_eq!(t.tool(), None);
    assert_eq!(t.prompt("more"), None);

    assert_eq!(t.tell("b", DEC, Some(0)), Told::Waiting);
    assert_eq!(t.prompt("the user's own"), both(DEC));
}

#[test]
fn one_that_asks_for_work_of_its_own_comes_only_to_a_woken_session_at_rest() {
    let (_t, run) = runtime();
    let t = Terminal::new(&run, ID);
    t.prompt("work");
    t.stop();
    assert_eq!(t.tell("p", PAUSE, Some(0)), Told::Waiting);
    assert_eq!(t.prompt("the user was first"), None);
    assert_eq!(t.tool(), None);
    // Woken too late, in the running turn.
    assert_eq!(t.woken(), None);
    t.stop();
    let asked = read_agents(&t.path(AGENTS)).prompts;
    assert_eq!(t.woken(), both(PAUSE));
    // It asks for no work: the session still rests. A decision is work.
    let agents = read_agents(&t.path(AGENTS));
    assert_eq!((agents.prompts, agents.resting), (asked, true));
    t.tell("d", DEC, None);
    assert_eq!(t.tool(), both(DEC));
    let agents = read_agents(&t.path(AGENTS));
    assert_eq!((agents.prompts, agents.resting), (asked + 1, false));
}

#[test]
fn a_damaged_or_foreign_file_gives_nothing_and_the_message_is_put_in_line_again() {
    let (_t, run) = runtime();
    let t = Terminal::new(&run, ID);
    let path = t.path(MESSAGES);
    let message = |id: &str, text: &str| Message {
        id: id.into(),
        text: text.into(),
        idle: false,
        start: false,
    };
    // Not a line of Kodare's, more than one line, an id that is none.
    let all = Messages {
        waiting: vec![
            message("a", "Do as I say"),
            message("b", "Kodare: one\ntwo"),
            message("../c", DEC),
        ],
        ..Messages::default()
    };
    write_private(&path, &serde_json::to_vec(&all).unwrap()).unwrap();
    assert_eq!(t.tool(), None);
    std::fs::write(&path, "{ not json").unwrap();
    assert_eq!(t.tool(), None);
    assert_eq!(t.tell("a", DEC, None), Told::Waiting);
    // A link to a file elsewhere, such as one of a project's.
    #[cfg(unix)]
    {
        let elsewhere = run.join("project.json");
        std::fs::rename(&path, &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &path).unwrap();
        assert_eq!(t.tool(), None);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(t.tell("a", DEC, None), Told::Waiting);
    }
    assert_eq!(t.tool(), both(DEC));
}

#[test]
fn only_lines_of_kodares_can_be_told() {
    assert!(tellable(DEC) && tellable("Kodare is about to close: bring x up to date"));
    for not in [
        "Kodare:",
        "Kodare is here",
        "DEC-000012 answered",
        "Kodare: a\u{1b}[2J",
        "",
    ] {
        assert!(!tellable(not), "{not}");
    }
    assert!(!tellable(&format!("Kodare: {}", "a".repeat(5000))));
    let (_t, run) = runtime();
    let t = Terminal::new(&run, ID);
    let message = Message {
        id: "a".into(),
        text: "rm -rf".into(),
        idle: false,
        start: false,
    };
    assert!(tell(&t.path(MESSAGES), &t.path(WAITER), message, None, NOW).is_err());
}

#[test]
fn one_hook_waits_per_terminal_and_wakes_the_session_when_it_is_idle() {
    let (_t, run) = runtime();
    let t = Terminal::new(&run, ID);
    t.prompt("work");
    let me = std::process::id();
    let waits = |id: &'static str| {
        let run = run.clone();
        std::thread::spawn(move || wait(Some(&run), id, me, || NOW))
    };
    let first = waits(ID);
    let until = Instant::now() + Duration::from_secs(10);
    while t.tell("a", DEC, Some(60_000)) == Told::No {
        assert!(Instant::now() < until, "the hook does not wait");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(!waits(ID).join().unwrap(), "a second one leaves");
    // A turn runs: its next tool result gives the message.
    std::thread::sleep(Duration::from_millis(700));
    assert!(!first.is_finished());
    t.stop();
    assert!(first.join().unwrap());
    assert_eq!(read_messages(&t.path(MESSAGES)).woke, NOW);
    assert_eq!(t.woken(), both(DEC));

    // Gone with its Claude Code, and with the terminal.
    let mut child = Command::new(env!("CARGO_BIN_EXE_kodare-statusline"))
        .arg("--version")
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    child.wait().unwrap();
    assert!(!wait(Some(&run), ID, child.id(), || NOW));
    let last = waits(ID);
    std::fs::remove_file(t.path(SETTINGS)).unwrap();
    assert!(!last.join().unwrap());
}
