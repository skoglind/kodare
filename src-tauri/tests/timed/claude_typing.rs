//! Lines given to a Claude Code in a real terminal: an executable of that name that draws what the test asks for and keeps
//! every byte that reaches it. The rules themselves are tried in `pty::claude_input`.
#![cfg(unix)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use kodare_core::platform::os::Canonical;
use kodare_lib::agent::AgentId;
use kodare_lib::pty::claude_input::typing::{How, Kind, NotTyped};
use kodare_lib::pty::manager::{Foreground, PtyManager, Role};
use kodare_lib::pty::session::SpawnSpec;

use crate::support;
use support::term::{eventually, sh, sink, text, Out};

const LINE: &str = "Kodare: DEC-000012 answered";
const SOON: Duration = Duration::from_secs(10);
/// The input, the drawing and the end are files beside it. `cat` gets the terminal as another descriptor, as a shell gives
/// a program in the background no input.
const FAKE: &str = r#"cd "$(dirname "$0")"
stty raw -echo
printf 'ready\r\n> '
exec 3<&0
cat <&3 >> input &
while [ ! -e stop ]; do
  if [ -e draw ]; then cat draw; rm draw; printf '\033]2;drawn\007'; fi
  sleep 0.02
done
kill $!
stty sane"#;

/// The prompt as Claude Code draws it, with `text` in it.
fn prompt(text: &str) -> String {
    let rule = "─".repeat(60);
    format!("{rule}\r\n❯ {text}\r\n{rule}\r\n  auto mode on")
}

struct Fake {
    terminals: Arc<PtyManager>,
    id: String,
    out: Out,
    bin: PathBuf,
    _dir: tempfile::TempDir,
}

impl Fake {
    /// `agent` under its own command.
    fn start(agent: AgentId, command: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonical().unwrap();
        let bin = root.join("bin");
        support::write_script(&bin.join(command), FAKE);
        let terminals = Arc::new(PtyManager::default());
        let (out, s) = sink();
        let spec = SpawnSpec { agent, ..sh(&root) };
        let id = terminals.spawn("p", Role::Claude, spec, s).unwrap();
        let start = format!("{}/{command}\r", bin.display());
        terminals.write(&id, start.as_bytes()).unwrap();
        eventually("it runs", SOON, || {
            text(&out).contains("ready\r\n> ")
                && terminals
                    .foreground(&id)
                    .is_ok_and(|now| now == Foreground::Claude)
        });
        Self {
            terminals,
            id,
            out,
            bin,
            _dir: dir,
        }
    }

    fn draw(&self, screen: &str) {
        let drawn = text(&self.out).matches("drawn\x07").count();
        let new = self.bin.join("new");
        std::fs::write(&new, format!("\x1b[2J\x1b[H{screen}")).unwrap();
        std::fs::rename(new, self.bin.join("draw")).unwrap();
        eventually("it is drawn", SOON, || {
            text(&self.out).matches("drawn\x07").count() > drawn
        });
    }

    fn give(&self, line: &str, how: How) -> Result<(), NotTyped> {
        self.terminals.give_claude(&self.id, line, how, &|| false)
    }

    fn refused(&self, how: How) -> String {
        self.give(LINE, how).unwrap_err().why
    }

    fn input(&self) -> String {
        std::fs::read_to_string(self.bin.join("input")).unwrap_or_default()
    }

    /// What reached it, once that has come.
    fn got(&self, expected: &str) {
        eventually("its input", SOON, || self.input().len() >= expected.len());
        assert_eq!(self.input(), expected);
    }
}

#[test]
fn nothing_is_typed_into_a_question_or_after_the_users_own_text() {
    let fake = Fake::start(AgentId::Claude, "claude");
    fake.draw(" Switch model?\r\n ❯ 1. Yes\r\n   2. No, go back");
    assert!(fake.refused(How::default()).contains("asking a question"));
    fake.draw(&prompt("half"));
    fake.terminals.write(&fake.id, b"half").unwrap();
    assert!(fake.refused(How::default()).contains("unsent text"));
    fake.got("half");
    // The user takes it away again.
    fake.terminals.write(&fake.id, b"\x15").unwrap();
    fake.draw(&prompt(""));
    fake.give(LINE, How::default()).unwrap();
    fake.got(&format!("half\x15{LINE}\r"));
}

#[test]
fn nothing_reaches_the_shell_once_it_has_stopped() {
    let fake = Fake::start(AgentId::Claude, "claude");
    std::fs::write(fake.bin.join("stop"), "").unwrap();
    eventually("the shell is back", SOON, || {
        matches!(fake.terminals.foreground(&fake.id), Ok(Foreground::Shell))
            && text(&fake.out).ends_with("$ ")
    });
    assert_eq!(fake.refused(How::default()), "Claude Code stopped");
    let written = fake.terminals.write_if_claude(&fake.id, b"/compact");
    assert!(written.is_err());
    fake.terminals.kill(&fake.id).unwrap();
    assert_eq!(fake.refused(How::default()), "Claude Code stopped");
    let shown = text(&fake.out);
    assert!(
        !shown.contains(LINE) && !shown.contains("/compact"),
        "{shown}"
    );
}

/// Also with a prompt on the screen that looks like Claude Code's.
#[test]
fn an_agent_whose_prompt_kodare_does_not_know_gets_the_users_keys_only() {
    let fake = Fake::start(AgentId::Codex, "codex");
    fake.draw(&prompt(""));
    for (kind, line) in [
        (Kind::Prompt, "fix it"),
        (Kind::Tell { idle_only: false }, LINE),
    ] {
        let given = fake.terminals.give(&fake.id, "x", line, kind, &|| false);
        assert!(given.why.is_some() && !given.text_typed, "{line}");
    }
    let refused = fake.terminals.write_if_claude(&fake.id, b"fix it\r");
    assert!(refused.is_err());
    fake.terminals.write(&fake.id, b"one\x1b\rtwo\r").unwrap();
    fake.got("one\x1b\rtwo\r");
}
