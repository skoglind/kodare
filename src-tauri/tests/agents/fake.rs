//! An agent in a real terminal, started as Kodare starts it: a program of its name that does what the agent was recorded to
//! do, with the real hook.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use kodare_core::platform::os::Canonical;
use kodare_lib::agent::AgentId;
use kodare_lib::claude_hooks::ClaudeState;
use kodare_lib::error::AppResult;
use kodare_lib::pty::claude_input::typing::{Given, Kind};
use kodare_lib::pty::hooks::ClaudeStatus;
use kodare_lib::pty::interrupted::Choice;
use kodare_lib::pty::manager::{Foreground, PtyManager, Role, SpawnResult};
use kodare_lib::pty::session::session_members;
use kodare_lib::pty::start::{App, Ask, Environment, Project, Resume};
use kodare_lib::terminals::Terminals;
use kodare_terminals::terminal_gate::TerminalGate;
use serde_json::Value;
use uuid::Uuid;

use super::support::term::{eventually, sink, Out};
use super::support::write_script;

pub const SOON: Duration = Duration::from_secs(15);
pub const LINE: &str = "Kodare: DEC-000012 answered";
pub const WORKLOG: &str = "Kodare: read the worklog";
pub const TELL: Kind = Kind::Tell { idle_only: false };
pub const REST: Kind = Kind::Tell { idle_only: true };

/// Of all of them. It prints something, as many do, and puts the test's own hook program in Kodare's line.
const PROFILE: &str = concat!(
    "PS1='$ '\nunset HISTFILE\nPATH=\"$HOME/bin:$PATH\"\necho hello\n",
    "export FAKE_EVENTS='",
    env!("CARGO_MANIFEST_DIR"),
    "/crates/kodare-terminals/tests/recorded/opencode-2.6.7.jsonl'\n",
    "KODARE_HOOK=$(printf %s \"$KODARE_HOOK\" | sed \"s|'[^']*'|'$HOOK_PROGRAM'|g\")\n",
);

const PROGRAMS: [(&str, &str); 4] = [
    ("codex", include_str!("codex.sh")),
    ("copilot", include_str!("copilot.sh")),
    ("agy", include_str!("antigravity.sh")),
    (
        "opencode",
        concat!(
            "exec bash -c 'exec -a opencode python3 -B \"$0\" \"$@\"' '",
            env!("CARGO_MANIFEST_DIR"),
            "/tests/agents/opencode.py' \"$@\""
        ),
    ),
];

/// A home of the tests' own, before anything reads the environment.
pub fn home() -> &'static Path {
    static HOME: OnceLock<tempfile::TempDir> = OnceLock::new();
    HOME.get_or_init(|| {
        let dir = private();
        kodare_testkit::remove_at_end(dir.path());
        for name in [".profile", ".bash_profile"] {
            std::fs::write(dir.path().join(name), PROFILE).unwrap();
        }
        // First on the path, so that no real one is ever started.
        for (name, script) in PROGRAMS {
            write_script(&dir.path().join("bin").join(name), script);
        }
        for name in [
            "HOME",
            "XDG_CONFIG_HOME",
            "XDG_STATE_HOME",
            "XDG_DATA_HOME",
            "XDG_CACHE_HOME",
            "ZDOTDIR",
            "XDG_RUNTIME_DIR",
        ] {
            std::env::set_var(name, dir.path());
        }
        dir
    })
    .path()
}

pub struct Fake {
    pub agent: AgentId,
    /// Where it keeps its own things: the variable, and the folder in the world.
    pub home: (&'static str, &'static str),
}

impl Fake {
    pub fn world(&'static self) -> World {
        let config = home().join("kodare");
        let mut world = World {
            fake: self,
            dir: private(),
            uuid: Uuid::new_v4(),
            trusted: true,
            vars: Vec::new(),
        };
        for name in ["p/.fake", self.home.1] {
            std::fs::create_dir_all(world.path(name)).unwrap();
        }
        std::fs::create_dir_all(&config).unwrap();
        // The runtime folder is the same.
        kodare_core::platform::os::set_mode(&config, 0o700).unwrap();
        world.trust(true);
        world
    }
}

fn private() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    kodare_core::platform::os::set_mode(dir.path(), 0o700).unwrap();
    dir
}

pub fn terminals() -> Arc<Terminals> {
    Arc::new(Terminals::over(Arc::new(PtyManager::default())))
}

/// A project, trusted from the start, and a folder for what the agent keeps.
pub struct World {
    fake: &'static Fake,
    dir: tempfile::TempDir,
    pub uuid: Uuid,
    trusted: bool,
    /// Of the window's environment, besides those that all have.
    pub vars: Vec<(&'static str, String)>,
}

pub struct Running<'a> {
    pub world: &'a World,
    pub terminals: Arc<Terminals>,
    pub started: SpawnResult,
    pub out: Out,
}

impl World {
    pub fn path(&self, name: &str) -> PathBuf {
        self.dir.path().canonical().unwrap().join(name)
    }

    pub fn trust(&mut self, trusted: bool) {
        // One file for all tests.
        static ONE: Mutex<()> = Mutex::new(());
        let _one = ONE.lock().unwrap();
        let config = home().join("kodare");
        kodare_core::project_trust::set(&config, &self.uuid, &self.path("p"), trusted).unwrap();
        self.trusted = trusted;
    }

    pub fn start(&self, prompt: Option<&str>, choice: Option<Choice>) -> Running<'_> {
        self.start_in(terminals(), prompt, choice, &|| true)
            .unwrap()
    }

    /// `open`: whether the project still is, asked at the end of the start.
    pub fn start_in(
        &self,
        terminals: Arc<Terminals>,
        prompt: Option<&str>,
        choice: Option<Choice>,
        open: &dyn Fn() -> bool,
    ) -> AppResult<Running<'_>> {
        let mut vars = Environment::own().vars().to_vec();
        vars.extend(self.vars.iter().map(|(n, v)| (n.into(), v.into())));
        let (variable, folder) = self.fake.home;
        vars.push((variable.into(), self.path(folder).into()));
        vars.push((
            "HOOK_PROGRAM".into(),
            env!("CARGO_BIN_EXE_kodare-statusline").into(),
        ));
        let environment = Environment::new(vars);
        let line = || Some(WORKLOG.to_owned());
        let app = App {
            worklog: &|_, _, _| Resume {
                prompt: line().filter(|_| self.trusted),
                withheld: line().filter(|_| !self.trusted),
                notice: None,
            },
            environment: Some(&environment),
            open,
        };
        let root = self.path("p");
        let gate = TerminalGate::default();
        gate.start(&root);
        let project = Project {
            id: "p",
            root: &root,
            uuid: &self.uuid,
        };
        let ask = Ask {
            role: Role::Claude,
            agent: self.fake.agent,
            cwd: None,
            size: (80, 24),
            install: false,
            prompt: prompt.map(str::to_owned),
            choice,
        };
        let (out, to) = sink();
        let started = terminals.start(&gate, project, ask, app, to)?;
        Ok(Running {
            world: self,
            terminals,
            started,
            out,
        })
    }

    /// Everything it was given or has said, one a line.
    pub fn lines(&self, name: &str) -> Vec<String> {
        let all = std::fs::read_to_string(self.path("p/.fake").join(name)).unwrap_or_default();
        all.lines().map(str::to_owned).collect()
    }
}

impl<'a> Running<'a> {
    pub fn id(&self) -> &str {
        &self.started.session_id
    }

    pub fn status(&self) -> ClaudeStatus {
        self.terminals.claude_status(self.id()).unwrap().unwrap()
    }

    /// `event`: empty for none.
    pub fn is(&self, state: ClaudeState, event: &str) -> ClaudeStatus {
        eventually(event, SOON, || {
            let now = self.status();
            now.state == state && now.event.as_deref().unwrap_or_default() == event
        });
        self.status()
    }

    pub fn does(&self, what: &str) {
        let at = |name: &str| self.world.path("p/.fake").join(name);
        let _ = std::fs::remove_file(at("did"));
        std::fs::write(at("new"), what).unwrap();
        std::fs::rename(at("new"), at("do")).unwrap();
        if what != "quit" && what != "die" {
            eventually(what, SOON, || at("did").exists());
        }
    }

    /// In its first turn, with all that the prompt's hooks do behind it.
    pub fn begun(self) -> Self {
        self.is(ClaudeState::Busy, "UserPromptSubmit");
        eventually("its session", SOON, || self.status().session_id.is_some());
        self.does("tool");
        self
    }

    pub fn give(&self, line: &str, kind: Kind) -> Given {
        self.terminals.give(self.id(), "x", line, kind).unwrap()
    }

    /// Not a word while it asks: Enter would be a yes.
    pub fn refuses_all(&self) {
        for kind in [TELL, REST, Kind::Resume] {
            let why = self.give(LINE, kind).why.unwrap();
            assert!(why.contains("asking a question"), "{why}");
        }
    }

    pub fn types(&self, keys: &str) {
        self.terminals.write(self.id(), keys.as_bytes()).unwrap();
    }

    /// What its hooks were answered.
    pub fn heard(&self) -> Vec<Value> {
        let lines = self.world.lines("answers");
        let read = |line: &String| serde_json::from_str(line).unwrap();
        lines.iter().map(read).collect()
    }

    pub fn ended(&self) {
        eventually("it ends", SOON, || {
            self.terminals.foreground(self.id()).unwrap() == Foreground::Shell
        });
    }

    /// The program in the terminal, and what the shell started besides.
    pub fn kill(&self) {
        let shell = self.terminals.shells()[0].3;
        for pid in session_members(shell) {
            if pid != shell {
                kodare_core::platform::process::signal(pid, 9);
            }
        }
        self.ended();
    }

    /// No hook failed, which may refuse a tool, and no question was answered by Kodare.
    pub fn unharmed(&self) {
        assert_eq!(self.world.lines("failed"), [""; 0]);
        assert_eq!(self.world.lines("approved"), [""; 0]);
    }
}
