//! The agents Kodare can start in the upper terminal: a module each, which alone knows how its agent works.

pub mod antigravity;
pub mod claude;
pub mod cli;
pub mod codex;
pub mod copilot;
pub mod launch;
pub mod opencode;
pub mod prompt;
pub mod running;
pub mod said;

use std::path::Path;

use kodare_core::settings::ClaudeSettings;

use crate::claude_hooks::{valid_pty_id, HOOK_ENV, PTY_ID_ENV};
use crate::pty::hooks::{hook_program, quoted, ClaudeStatus};
use crate::pty::session::SpawnSpec;
use crate::pty::shell::{with_first_command, Launch, Start};
use crate::session_keep;
use crate::statusline::{read_snapshot, snapshot_path, UsageSnapshot};
pub use kodare_core::agent::{Abilities, AgentId, AgentInfo};
use launch::{Program, Untrusted};
pub use opencode::{server_spec, unheard, Connection};
pub use running::{is_alive, runs};
use serde::Serialize;
use serde_json::Value;

/// None: not known, so never started.
pub fn program(agent: AgentId) -> Option<Program> {
    let program = Program {
        name: agent.name(),
        command: "",
        option: None,
        prompt: Some("-i"),
        untrusted: None,
        names: &[],
        windows_script: None,
        stand_ins: &[],
        installed: None,
        install: "",
    };
    Some(match agent {
        AgentId::Claude => claude::PROGRAM,
        AgentId::Codex => Program {
            command: "codex",
            // Its shared server would answer a second terminal with the first one's environment. From 0.156.
            option: Some("--no-daemon"),
            prompt: Some("--"),
            names: &["codex", "codex.js"],
            install: "npm install -g @openai/codex",
            ..program
        },
        AgentId::Copilot => copilot::PROGRAM,
        AgentId::Opencode => Program {
            command: "opencode",
            // With `--prompt` it can go to a free model of opencode's own, although the user has chosen another.
            prompt: None,
            // It runs a project's plugins and `mcp` commands without a question. The variable is read by its server, and the
            // shared one may run already: so one of its own.
            untrusted: Some(Untrusted {
                option: "--standalone",
                variable: "OPENCODE_DISABLE_PROJECT_CONFIG",
            }),
            // npm's package has the second name on every system.
            names: &["opencode", "opencode.exe"],
            installed: in_home(".opencode/bin/opencode", None),
            install: "npm install -g @opencode/cli",
            ..program
        },
        AgentId::Qwen => Program {
            command: "qwen",
            // 0.x runs as `node …/cli-entry.js`, with a child.
            names: &["qwen", "cli-entry.js"],
            installed: in_home(".local/bin/qwen", None),
            install: "npm install -g @qwen-code/qwen-code@latest",
            ..program
        },
        AgentId::Antigravity => antigravity::PROGRAM,
        AgentId::Unknown => return None,
    })
}

/// Where the official script puts a program, which only a later login shell may find on its `PATH`.
const fn in_home(unix: &'static str, windows: Option<&'static str>) -> Option<&'static str> {
    if cfg!(windows) {
        windows
    } else {
        Some(unix)
    }
}

/// How Kodare knows what an agent does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateBy {
    /// Hooks that Kodare starts it with.
    Hooks,
    /// It says so in the terminal ([`said`]).
    Terminal,
    /// Its server tells Kodare's [`Connection`]. Of one that was started without, only that it runs is known.
    Connection,
}

/// None for one without the ability `state`.
pub fn state_by(agent: AgentId) -> Option<StateBy> {
    match agent {
        AgentId::Claude => Some(StateBy::Hooks),
        AgentId::Codex | AgentId::Copilot | AgentId::Qwen | AgentId::Antigravity => {
            Some(StateBy::Terminal)
        }
        AgentId::Opencode => Some(StateBy::Connection),
        AgentId::Unknown => None,
    }
}

/// Whether nothing of its own goes on, in the background either, when it says itself that it is done. Codex says so while its
/// agents still run.
pub fn rests_alone(agent: AgentId) -> bool {
    agent == AgentId::Copilot
}

/// Whether a session is kept in a file of the agent's that can be looked for. Else its server is asked.
pub fn has_transcript(agent: AgentId) -> bool {
    state_by(agent) != Some(StateBy::Connection)
}

/// Whether `session` can be one of the agent's, with that transcript: nothing else becomes an argument.
pub fn is_session(agent: AgentId, session: &str, transcript: &Path) -> bool {
    if has_transcript(agent) {
        session_keep::is_session(session) && session_keep::is_transcript(agent, transcript, session)
    } else {
        opencode::is_session(session)
    }
}

/// Whether Kodare can start it with hooks of its own on this system. On Windows only Claude Code's are tried.
pub fn takes_hooks(agent: AgentId) -> bool {
    match agent {
        AgentId::Claude => true,
        AgentId::Codex | AgentId::Copilot | AgentId::Antigravity => cfg!(unix),
        AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => false,
    }
}

/// What its hooks are registered as; `command` runs the hook.
pub fn registered(agent: AgentId, command: &str) -> Value {
    match agent {
        AgentId::Codex => codex::hook_args().into(),
        AgentId::Copilot => copilot::hooks(),
        AgentId::Antigravity => antigravity::hooks(),
        AgentId::Claude | AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => {
            claude::hooks::settings_value(command)
        }
    }
}

/// The oldest version that Kodare's hooks are for.
pub fn outdated(agent: AgentId, version: Option<String>) -> Option<Outdated> {
    match agent {
        AgentId::Claude => claude::outdated(version),
        AgentId::Codex => Outdated::before(codex::OLDEST, version),
        AgentId::Copilot => Outdated::before(copilot::OLDEST, version),
        AgentId::Antigravity => Outdated::before(antigravity::OLDEST, version),
        AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => None,
    }
}

/// Whether it can be told something now. One that Kodare never types to only through its hooks or its server: they must work,
/// and a session must have begun.
pub fn hears(agent: AgentId, status: Option<&ClaudeStatus>) -> bool {
    let by_hooks = || status.is_some_and(|s| !s.unhooked && s.session_id.is_some());
    agent.abilities().told && (prompt::prompt(agent).is_some() || by_hooks())
}

/// Whether the file is the transcript of `session`.
pub fn is_transcript(agent: AgentId, path: &Path, session: &str) -> bool {
    let name = path.file_name().and_then(|n| n.to_str());
    let of = name.and_then(|n| n.strip_suffix(".jsonl"));
    match agent {
        AgentId::Copilot => copilot::is_transcript(path, session),
        AgentId::Antigravity => antigravity::is_transcript(path, session),
        AgentId::Codex => {
            let of = of.and_then(|n| n.strip_suffix(session));
            of.is_some_and(|n| n.starts_with("rollout-") && n.ends_with('-'))
        }
        AgentId::Claude | AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => {
            of == Some(session)
        }
    }
}

/// What a session is told of how to go on with the agents it had; empty: it finds its own way.
pub fn agents_go_on(agent: AgentId) -> &'static str {
    match agent {
        AgentId::Claude => claude::AGENTS_GO_ON,
        AgentId::Codex
        | AgentId::Copilot
        | AgentId::Opencode
        | AgentId::Qwen
        | AgentId::Antigravity
        | AgentId::Unknown => "",
    }
}

/// Gives the idle session of the agent with that process id, by its own id, a line as its next prompt.
pub type Wake = fn(Option<u32>, &str, &str) -> std::io::Result<()>;

/// None: a hook of the agent's waits to be woken ([`crate::session_tell`]).
pub fn wake(agent: AgentId) -> Option<Wake> {
    match agent {
        AgentId::Codex => Some(codex::queue),
        AgentId::Claude
        | AgentId::Copilot
        | AgentId::Opencode
        | AgentId::Qwen
        | AgentId::Antigravity
        | AgentId::Unknown => None,
    }
}

/// The hooks' settings file (Claude Code's) and the terminal's id.
#[derive(Debug, Clone, Copy)]
pub struct Hooks<'a> {
    pub settings: &'a Path,
    pub pty_id: &'a str,
    /// Only with the hooks, which tell the session what happened.
    pub resume: Option<GoOn<'a>>,
}

/// The session the agent goes on in. When it cannot (it says so and exits), a new one starts.
#[derive(Debug, Clone, Copy)]
pub struct GoOn<'a> {
    pub session: &'a str,
    /// The file the hooks make when a session has begun.
    pub began: &'a Path,
    /// The first prompt of the new one.
    pub otherwise: Option<&'a str>,
}

/// An agent older than the oldest that has the hooks Kodare needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outdated {
    pub version: String,
    pub needed: String,
}

impl Outdated {
    /// An unknown version counts as new enough.
    pub fn before(oldest: &str, version: Option<String>) -> Option<Self> {
        let parts =
            |v: &str| -> Vec<u32> { v.split('.').map(|p| p.parse().unwrap_or(0)).collect() };
        version
            .filter(|v| parts(v) < parts(oldest))
            .map(|version| Outdated {
                version,
                needed: oldest.to_owned(),
            })
    }
}

/// The login shell with the agent first; a notice to show; and whether it is started with Kodare's hooks. `trusted`: the
/// project.
pub fn session_spec(
    (agent, trusted): (AgentId, bool),
    settings: &ClaudeSettings,
    start: Start,
    prompt: Option<&str>,
    hooks: Option<Hooks<'_>>,
) -> (SpawnSpec, Option<String>, bool) {
    let prompt = prompt.map(|p| one_argument(p, cfg!(windows)));
    let prompt = prompt.as_deref();
    let Some(mut program) = program(agent).filter(|_| agent != AgentId::Claude) else {
        return claude::session_spec_with_hooks(settings, start, prompt, hooks);
    };
    let untrusted = program.untrusted.filter(|_| !trusted);
    program.option = untrusted.map(|u| u.option).or(program.option);
    let hooks = hooks.filter(|h| takes_hooks(agent) && valid_pty_id(h.pty_id));
    let hooked = hooks.and_then(|hooks| match agent {
        AgentId::Codex => Some((codex::line(&program, prompt, hooks), hooks)),
        AgentId::Copilot => Some((copilot::line(&program, prompt, hooks)?, hooks)),
        AgentId::Antigravity => Some((antigravity::line(&program, prompt, hooks)?, hooks)),
        AgentId::Claude | AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => None,
    });
    let (line, hooks) = hooked.unzip();
    let line = || line.unwrap_or_else(|| launch::line(&program, &[], prompt));
    let launch = launch::launch(&program, &start.shell, line);
    let mut spec = SpawnSpec {
        agent,
        ..SpawnSpec::login_shell(start.shell, start.dir, start.cols, start.rows)
    };
    // For the whole terminal: also when the user starts it there again.
    if let Some(untrusted) = untrusted {
        spec.env.push((untrusted.variable.into(), "1".into()));
    }
    match launch {
        Launch::ShellWithNotice(notice) => (spec, Some(notice), false),
        Launch::Command(command) => {
            if let Some(hooks) = hooks {
                name_the_hooks(&mut spec, agent, hooks);
            }
            (with_first_command(spec, &command), None, hooks.is_some())
        }
    }
}

/// The variables that the hooks of an agent need whose own setting has to stay the same: [`HOOK_ENV`]. A program that is gone
/// says nothing.
fn name_the_hooks(spec: &mut SpawnSpec, agent: AgentId, hooks: Hooks<'_>) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let program = quoted(&hook_program(&exe));
    let line = format!("[ ! -x {program} ] || exec {program} hook {}", agent.word());
    spec.env.push((PTY_ID_ENV.into(), hooks.pty_id.into()));
    spec.env.push((HOOK_ENV.into(), line.into()));
}

/// Whether another one than the terminal's has `session` open; `transcript`: its file.
pub fn has_open(agent: AgentId, session: &str, transcript: &Path) -> bool {
    agent == AgentId::Claude && claude::keep::has_open(session, transcript)
}

/// `kodare-statusline hook …` / `kodare hook …`: the process entry, by the words after `hook`. None: not one of Kodare's.
pub fn hook_main(words: &[&str]) -> Option<i32> {
    let agent = match words {
        [] => AgentId::Claude,
        ["room"] => return Some(claude::room::room_main()),
        ["wait"] => return Some(claude::tell::wait_main()),
        [word] => *AgentId::ALL.iter().find(|a| a.word() == *word)?,
        _ => return None,
    };
    match agent {
        AgentId::Claude => Some(claude::hooks::hook_main()),
        AgentId::Codex => Some(codex::hook_main()),
        AgentId::Copilot => Some(copilot::hook_main()),
        AgentId::Antigravity => Some(antigravity::hook_main()),
        AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => None,
    }
}

/// Windows PowerShell gives a program's argument on without a mark at its inner `"`: what stands between them would become
/// words of its own, and options.
fn one_argument(prompt: &str, windows: bool) -> String {
    if windows {
        prompt.replace('"', "'")
    } else {
        prompt.to_owned()
    }
}

/// Its account's figures, as it last told them. None: it has not, or never does ([`Abilities::usage`]).
pub fn usage(agent: AgentId, runtime: Option<&Path>) -> Option<UsageSnapshot> {
    match agent {
        AgentId::Claude => read_snapshot(&snapshot_path(runtime)?),
        AgentId::Codex => codex::usage::read(runtime),
        AgentId::Copilot
        | AgentId::Opencode
        | AgentId::Qwen
        | AgentId::Antigravity
        | AgentId::Unknown => None,
    }
}
