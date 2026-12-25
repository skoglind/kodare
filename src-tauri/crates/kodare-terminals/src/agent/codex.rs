//! Codex with Kodare's hooks, which tell it what Kodare has to say in a turn, and which session it is in. What it does it
//! says itself in the terminal ([`super::said`]).
//!
//! - The hooks are the session's own, on its command line: Kodare writes none of the user's files. Codex asks the user once
//!   whether to trust them and remembers the answer for each event by the command's text and its time limit. So both are the
//!   same in every Kodare, wherever it is installed: the text names a variable that Kodare sets in the terminal. A change here
//!   makes Codex ask every user again.
//! - Without that yes the hooks are silent, and Kodare can tell Codex nothing ([`crate::agent::hears`]).
//! - An idle one is woken with `codex queue` ([`queue`]). Nothing is typed to it: what is typed while it asks is a yes.
//! - Its messages have the fields of Claude Code's, so that agent's hook reads them, with [`WORDS`]. An error or a limit has no
//!   event, and one of an agent's own has that agent's id.
//! - What it says of the account's limits: [`usage`].

use std::ffi::OsString;
use std::io::{self, Read};
use std::path::Path;
use std::time::Duration;

pub mod usage;

#[cfg(target_os = "linux")]
use kodare_core::platform;
use kodare_core::process::{self, Spec};

use super::claude::hooks::hook_run;
use super::claude::words::Words;
use super::launch::{self, Program};
use super::running::above;
use super::Hooks;
use super::{cli, AgentId};
use crate::claude_hooks::PTY_ID_ENV;
use crate::session_keep::is_session;

/// The first it was tried with.
pub const OLDEST: &str = "0.180.0";

/// For the shell that Codex runs a hook with: fish, zsh and sh read it alike.
const COMMAND: &str = r#"/bin/sh -c "$KODARE_HOOK""#;
/// The events and their time limits in seconds. For two Codex allows no more than three.
const EVENTS: [(&str, u32); 9] = [
    ("SessionStart", 10),
    ("UserPromptSubmit", 10),
    ("PreToolUse", 10),
    ("PostToolUse", 10),
    ("SubagentStart", 10),
    ("SubagentStop", 10),
    ("Stop", 10),
    ("Interrupt", 3),
    ("SessionEnd", 3),
];
const QUEUE_WITHIN: Duration = Duration::from_secs(10);

pub const WORDS: Words = Words {
    shells: &["Bash"],
    agents: &["spawn_agent"],
    // It has none.
    workflow: "",
    asks: &["request_user_input"],
    question: "request_user_input",
    may_ask: "mcp__",
    looks: &["request_user_input"],
    // It has an end only when the user ends it: a signal or a closed terminal brings none.
    goes_on: &[],
    ends_alike: false,
};

/// What it is started with, for the hooks.
pub fn hook_args() -> Vec<String> {
    let hook = |(event, seconds): (&str, u32)| {
        let one = format!("{{type=\"command\",command='{COMMAND}',timeout={seconds}}}");
        ["-c".into(), format!("hooks.{event}=[{{hooks=[{one}]}}]")]
    };
    EVENTS.into_iter().flat_map(hook).collect()
}

/// The shell's line for one with Kodare's hooks, in the session to go on in when there is one ([`super::claude::GoOn`]).
pub fn line(program: &Program, prompt: Option<&str>, hooks: Hooks<'_>) -> String {
    let mut args = hook_args();
    let Some(go_on) = hooks.resume else {
        return launch::line(program, &args, prompt);
    };
    let otherwise = launch::line(program, &args, go_on.otherwise);
    args.extend(["resume".into(), go_on.session.into()]);
    args.extend(prompt.map(str::to_owned));
    let resumed = launch::line(program, &args, None);
    let began = launch::quote(&go_on.began.to_string_lossy());
    format!("{resumed} || test -e {began} || {otherwise}")
}

/// `kodare-statusline hook codex` / `kodare hook codex`: the process entry.
pub fn hook_main() -> i32 {
    let runtime = crate::platform::runtime_dir();
    let pty = std::env::var(PTY_ID_ENV).ok();
    let mut input = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut input);
    if pty.is_some() {
        usage::note(&input, runtime.as_deref());
    }
    hook_run(
        &WORDS,
        &*input,
        runtime.as_deref(),
        pty.as_deref(),
        above(AgentId::Codex),
        kodare_core::time::now_ms(),
        &mut std::io::stdout().lock(),
    )
}

/// Gives the idle session a line as its next prompt; what the user has begun to write stays. `pid`: the Codex it is open in.
pub fn queue(pid: Option<u32>, session: &str, line: &str) -> io::Result<()> {
    if !is_session(session) {
        return Err(io::Error::other("not a session"));
    }
    let its = |name: &str| pid.and_then(|pid| variable(pid, name));
    let path = its("PATH").unwrap_or_else(cli::login_path);
    let program = process::find_file_in(&path, &["codex"])
        .ok_or_else(|| io::Error::other("codex was not found"))?;
    let home = crate::xdg::home();
    let cwd = home.as_deref().unwrap_or(Path::new("/"));
    let args = ["queue", "--thread", session, "--message", line];
    // The sessions are there.
    let sessions = its("CODEX_HOME");
    let mut env = vec![("PATH", path.as_os_str())];
    env.extend(sessions.as_ref().map(|dir| ("CODEX_HOME", dir.as_os_str())));
    let done = process::run(&Spec {
        env,
        ..Spec::new(
            &program,
            args.map(AsRef::as_ref).to_vec(),
            cwd,
            QUEUE_WITHIN,
            64 * 1024,
        )
    });
    match done {
        Ok(out) if out.success() => Ok(()),
        Ok(out) => Err(io::Error::other(out.stderr_line())),
        Err(e) => Err(io::Error::other(e.to_string())),
    }
}

/// As the shell gave it to that process. Elsewhere than on Linux it cannot be asked for: then the user's own shell and
/// Codex's usual folder have to do.
#[cfg(target_os = "linux")]
fn variable(pid: u32, name: &str) -> Option<OsString> {
    let all = platform::process::environ(pid)?;
    all.into_iter().find(|(k, _)| k == name).map(|(_, v)| v)
}

#[cfg(not(target_os = "linux"))]
fn variable(_: u32, _: &str) -> Option<OsString> {
    None
}

#[cfg(test)]
mod tests {
    /// Another text or time limit makes Codex ask every user again. The check of a new version starts it with the same.
    #[test]
    fn the_hooks_are_the_ones_the_user_has_trusted() {
        let trusted = include_str!("../../../../../tests/codex-compat/hooks.json");
        let trusted: Vec<String> = serde_json::from_str(trusted).unwrap();
        assert_eq!(super::hook_args(), trusted);
    }
}
