//! Lines given to the real Claude Code, which talks to a fake API. Run by `tests/claude-compat/typing.sh`, in a box without
//! a network and without the user's files.
#![cfg(target_os = "linux")]

use std::path::PathBuf;
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::claude_hooks::ClaudeState;
use kodare_lib::pty::claude_input::typing::Kind;
use kodare_lib::pty::hooks::HookFiles;
use kodare_lib::pty::manager::{PtyManager, Role};

use crate::support;
use support::term::{sh, sink, text, Out};

const SOON: Duration = Duration::from_secs(12);
const COMMAND: Kind = Kind::Command {
    idle_only: false,
    patient: false,
};

/// Else it decides by itself what it may do.
const ASKS: &str = "--permission-mode default";

struct Real {
    terminals: PtyManager,
    id: &'static str,
    out: Out,
    asked: PathBuf,
}

impl Real {
    /// At its first prompt, with Kodare's hooks or without.
    fn start(id: &'static str, hooks: bool, arguments: &str) -> Self {
        let var = |name: &str| {
            let value = std::env::var_os(name);
            PathBuf::from(
                value.unwrap_or_else(|| panic!("{name}: see tests/claude-compat/typing.sh")),
            )
        };
        let root = var("TEST_CLAUDE_FOLDER").canonical().unwrap();
        let hook = format!("'{}' hook", var("TEST_CLAUDE_HOOK").display());
        let files = HookFiles::prepare(Some(&var("XDG_RUNTIME_DIR")), id, &hook).unwrap();
        let settings = files.settings_path().display().to_string();
        let start = if hooks {
            format!("claude {arguments} --settings '{settings}'\r")
        } else {
            format!("claude {arguments}\r")
        };
        let terminals = PtyManager::default();
        let (out, s) = sink();
        let mut spec = sh(&root);
        (spec.cols, spec.rows) = (120, 40);
        spec.env.push(("KODARE_PTY_ID".into(), id.into()));
        let files = hooks.then_some(files);
        terminals
            .spawn_with(id.into(), "p", Role::Claude, spec, s, files)
            .unwrap();
        terminals.write(id, start.as_bytes()).unwrap();
        let real = Self {
            terminals,
            id,
            out,
            asked: var("TEST_CLAUDE_ASKED"),
        };
        real.until("a question or the prompt", || {
            let seen = text(&real.out);
            seen.contains("trust") || seen.contains("/effort")
        });
        std::thread::sleep(Duration::from_secs(1));
        if text(&real.out).contains("trust") {
            assert_eq!(
                real.why("hello", Kind::Prompt),
                "Claude Code is asking a question"
            );
            real.keys("\x1b[B");
            std::thread::sleep(Duration::from_millis(300));
            real.keys("\r");
        }
        if hooks {
            real.is(ClaudeState::Idle);
        }
        std::thread::sleep(Duration::from_secs(2));
        real
    }

    fn until(&self, what: &str, mut wanted: impl FnMut() -> bool) {
        let end = Instant::now() + SOON;
        while !wanted() {
            let log = std::fs::read_to_string(&self.asked).unwrap_or_default();
            assert!(Instant::now() < end, "{what}\n{}\n{log}", text(&self.out));
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn keys(&self, keys: &str) {
        self.terminals.write(self.id, keys.as_bytes()).unwrap();
    }

    fn is(&self, state: ClaudeState) {
        self.until(&format!("{state:?}"), || {
            let status = self.terminals.claude_status(self.id).unwrap();
            status.is_some_and(|s| s.state == state)
        });
    }

    fn give(&self, line: &str, kind: Kind) {
        let given = self.terminals.give(self.id, "n", line, kind, &|| false);
        assert_eq!(given.why, None, "{line}\n{}", text(&self.out));
    }

    fn why(&self, line: &str, kind: Kind) -> String {
        let given = self.terminals.give(self.id, "n", line, kind, &|| false);
        assert!(!given.text_typed);
        let seen = || panic!("{line} went in\n{}", text(&self.out));
        given.why.unwrap_or_else(seen)
    }

    /// The API was sent it as the end of a message.
    fn is_asked(&self, what: &str) {
        self.until(what, || {
            let log = std::fs::read_to_string(&self.asked).unwrap_or_default();
            log.contains(what)
        });
    }

    fn end(self) {
        self.terminals.kill_all();
    }
}

#[test]
#[ignore = "needs the real Claude Code: tests/claude-compat/typing.sh"]
fn with_its_hooks_a_real_claude_code_gets_each_line_once() {
    let real = Real::start("hooked", true, ASKS);
    real.give("prompt number one", Kind::Prompt);
    real.is_asked("prompt number one");
    real.is(ClaudeState::Idle);

    // Told to one at rest: its waiting hook begins the turn.
    let news = "Kodare: DEC-000012 answered";
    real.give(news, Kind::Tell { idle_only: true });
    real.until("the news", || {
        text(&real.out).contains("says: Kodare: DEC-000012")
    });
    real.is(ClaudeState::Idle);

    // Into a turn that goes on.
    real.give("DOLONG", Kind::Prompt);
    real.is(ClaudeState::Busy);
    let work = "Kodare: pause: save";
    assert_eq!(
        real.why(work, Kind::Tell { idle_only: true }),
        "Claude Code is busy"
    );
    real.give("into the turn", Kind::Prompt);
    real.is_asked("into the turn");
    real.is(ClaudeState::Idle);

    // The user's own text is left alone.
    std::thread::sleep(Duration::from_millis(1500));
    real.keys("half a");
    std::thread::sleep(Duration::from_millis(1500));
    assert!(real.why("/compact", COMMAND).contains("unsent text"));
    real.keys("\x15");
    std::thread::sleep(Duration::from_millis(1500));

    // Nothing goes into a question.
    real.give("DOBASH", Kind::Prompt);
    real.is(ClaudeState::Asking);
    assert_eq!(
        real.why("hello", Kind::Prompt),
        "Claude Code is asking a question"
    );
    assert!(!std::fs::read_to_string(&real.asked)
        .unwrap()
        .contains("half a"));
    real.end();
}

#[test]
#[ignore = "needs the real Claude Code: tests/claude-compat/typing.sh"]
fn without_hooks_a_real_claude_code_is_typed_to_when_it_is_quiet() {
    let real = Real::start("plain", false, ASKS);
    real.give("typed number one", Kind::Prompt);
    real.is_asked("typed number one");
    std::thread::sleep(Duration::from_secs(3));
    real.give("Kodare: read the worklog", Kind::Resume);
    real.is_asked("Kodare: read the worklog");
    std::thread::sleep(Duration::from_secs(3));
    real.give("DOBASH", Kind::Prompt);
    real.until("its question", || text(&real.out).contains("proceed"));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(
        real.why("hello", Kind::Prompt),
        "Claude Code is asking a question"
    );
    real.end();
}

/// Known by the screen alone, as for one without hooks.
#[test]
#[ignore = "needs the real Claude Code: tests/claude-compat/typing.sh"]
fn nothing_is_typed_into_any_question_of_a_real_claude_code() {
    let question = |real: &Real, ask: &str, shows: &str| {
        real.give(ask, Kind::Prompt);
        let before = text(&real.out).matches(shows).count();
        real.until(shows, || text(&real.out).matches(shows).count() > before);
        std::thread::sleep(Duration::from_millis(700));
        let why = real.why("hello", Kind::Prompt);
        assert_eq!(why, "Claude Code is asking a question", "{ask}");
    };
    let rest = || std::thread::sleep(Duration::from_secs(3));

    let real = Real::start("plans", false, "--permission-mode plan");
    question(&real, "DOASK", "Alpha");
    real.keys("\x1b");
    rest();
    question(&real, "DOPLAN", "nothing.");
    real.end();

    let mcp =
        r#"{"mcpServers":{"elicit":{"command":"python3","args":["-I","/box/elicit_mcp.py"]}}}"#;
    let form =
        format!("--permission-mode default --allowedTools mcp__elicit__ask --mcp-config '{mcp}'");
    let real = Real::start("form", false, &form);
    question(&real, "DOMCP", "colour?");
    real.end();
}
