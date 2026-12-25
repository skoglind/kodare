//! Copilot CLI. What it does it says itself in the terminal ([`super::said`]); hooks tell it what Kodare has to say in a turn,
//! and Kodare which session it is in.
//!
//! - The hooks come with a plugin of Kodare's for the one session (`--plugin-dir`), in Kodare's runtime folder. None of the
//!   user's files is written, and the user is not asked. It is the same for every terminal: it runs what [`HOOK_ENV`] holds.
//! - A hook before a tool refuses that tool when it is missing or fails. So Kodare registers none there, and all end well
//!   whatever happens (`|| true`).
//! - Its messages have the fields of Claude Code's, but for those that [`message`] puts right, so that agent's hook reads them,
//!   with [`WORDS`]. It understands an answer only in a form of its own ([`answer`]).
//! - No hook tells of a turn that the user stopped, nor who ended a session.
//! - Nothing wakes an idle one but typing: [`prompt`].

pub mod prompt;

use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::claude::hooks::hook_run;
use super::claude::usage_rules::context;
use super::claude::words::Words;
use super::launch::{self, Program};
use super::running::above;
use super::Hooks;
use super::{in_home, AgentId};
use crate::claude_hooks::{HOOK_ENV, HOOK_TIMEOUT_SECS, PTY_ID_ENV};
use crate::private_file::{private_dir, write_private};
use crate::session_keep::is_session;

pub const PROGRAM: Program = Program {
    name: "Copilot CLI",
    command: "copilot",
    option: None,
    prompt: Some("-i"),
    untrusted: None,
    names: &["copilot", "npm-loader.js"],
    windows_script: None,
    // VS Code's, which offers to install it: in its program folder, and in the folder its own terminals have on `PATH`.
    stand_ins: &["copilot-shim", "copilotCli"],
    installed: in_home(".local/bin/copilot", None),
    install: "npm install -g @github/copilot",
};

/// The first it was tried with.
pub const OLDEST: &str = "1.0.129";

/// In Kodare's runtime folder.
const PLUGIN: &str = "copilot-plugin";
/// None comes before a tool.
const EVENTS: [&str; 8] = [
    "SessionStart",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "SubagentStart",
    "SubagentStop",
    "SessionEnd",
];
/// The prompt that it gives itself when its work in the background is over begins so.
const WAKE: &str = "<system_notification>";
/// Its folder in the home folder, where the variable does not name another, and that of its sessions there.
const HOME: &str = ".copilot";
const HOME_ENV: &str = "COPILOT_HOME";
const SESSIONS: &str = "session-state";
const TRANSCRIPT: &str = "events.jsonl";

pub const WORDS: Words = Words {
    shells: &["Bash"],
    agents: &["Agent"],
    // It has none.
    workflow: "",
    asks: &["AskUserQuestion"],
    question: "AskUserQuestion",
    may_ask: "mcp__",
    looks: &["Read", "Grep", "Glob", "WebFetch", "AskUserQuestion"],
    goes_on: &[],
    ends_alike: true,
};

/// The plugin's `hooks.json`.
pub fn hooks() -> Value {
    let hook = json!([{
        "type": "command",
        "bash": format!(r#"/bin/sh -c "${HOOK_ENV}" || true"#),
        "timeoutSec": HOOK_TIMEOUT_SECS,
    }]);
    let hooks = EVENTS.map(|event| (event.to_owned(), hook.clone()));
    json!({ "version": 1, "hooks": Map::from_iter(hooks) })
}

/// The plugin's folder in `runtime`, Kodare's own.
fn plugin(runtime: &Path) -> std::io::Result<PathBuf> {
    let dir = runtime.join(PLUGIN);
    private_dir(&dir)?;
    let about = json!({ "name": "kodare", "version": "1.0.0", "description": "Kodare's hooks for the sessions it starts" });
    for (name, value) in [("plugin.json", about), ("hooks.json", hooks())] {
        write_private(&dir.join(name), &serde_json::to_vec_pretty(&value)?)?;
    }
    Ok(dir)
}

/// The shell's line for one with Kodare's hooks, in the session to go on in when there is one: with an id that it does not
/// know it begins a new one. None: the hooks cannot be had.
pub fn line(program: &Program, prompt: Option<&str>, hooks: Hooks<'_>) -> Option<String> {
    // `<runtime>/pty/<id>.settings.json`
    let plugin = plugin(hooks.settings.ancestors().nth(2)?)
        .inspect_err(|e| crate::diag_warn!("claude", "kodare: no plugin for Copilot CLI: {e}"))
        .ok()?;
    let mut args = vec!["--plugin-dir".into(), plugin.to_str()?.to_owned()];
    if let Some(go_on) = hooks.resume {
        args.extend(["--session-id".into(), go_on.session.into()]);
    }
    Some(launch::line(program, &args, prompt))
}

/// Whether the file is the transcript of `session`.
pub fn is_transcript(path: &Path, session: &str) -> bool {
    path.ends_with(Path::new(SESSIONS).join(session).join(TRANSCRIPT))
}

/// `kodare-statusline hook copilot` / `kodare hook copilot`: the process entry.
pub fn hook_main() -> i32 {
    let mut input = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut input);
    let home = std::env::var_os(HOME_ENV).filter(|dir| !dir.is_empty());
    let home = home
        .map(PathBuf::from)
        .or_else(|| Some(crate::xdg::home()?.join(HOME)));
    let Some(message) = message(&input, home.as_deref()) else {
        return 0;
    };
    let mut said = Vec::new();
    hook_run(
        &WORDS,
        message.to_string().as_bytes(),
        crate::platform::runtime_dir().as_deref(),
        std::env::var(PTY_ID_ENV).ok().as_deref(),
        above(AgentId::Copilot),
        kodare_core::time::now_ms(),
        &mut said,
    );
    if let Some(answer) = answer(&said) {
        println!("{answer}");
    }
    0
}

/// The message in Claude Code's words. None: it is not about the main session.
fn message(input: &[u8], home: Option<&Path>) -> Option<Value> {
    let mut all: Map<String, Value> = serde_json::from_slice(input).ok()?;
    // Some events have names of its own.
    if let Some(session) = all.remove("sessionId") {
        all.entry("session_id").or_insert(session);
    }
    if all.contains_key("agentName") {
        all.entry("hook_event_name")
            .or_insert("SubagentStart".into());
    }
    let prompt = all.get("prompt").and_then(Value::as_str);
    if prompt.is_some_and(|p| p.starts_with(WAKE)) {
        all.remove("prompt");
        all.insert("hook_event_name".into(), "PostToolUse".into());
    }
    let event = all.get("hook_event_name")?.as_str()?;
    // An agent of its own has a session of its own, with a prompt and an end.
    if all.contains_key("agent_id") && !matches!(event, "SubagentStart" | "SubagentStop") {
        return None;
    }
    // Named only at the end of a turn, which one that is killed does not come to.
    let session = all.get("session_id").and_then(Value::as_str);
    let path = home
        .zip(session.filter(|s| is_session(s)))
        .map(|(home, s)| home.join(SESSIONS).join(s).join(TRANSCRIPT));
    if let Some(path) = path.as_deref().and_then(Path::to_str) {
        all.entry("transcript_path").or_insert(path.into());
    }
    Some(Value::Object(all))
}

/// What Claude Code would be answered, as Copilot CLI reads it.
fn answer(said: &[u8]) -> Option<Value> {
    let said: Value = serde_json::from_slice(said).ok()?;
    Some(json!({ "additionalContext": context(&said)? }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "22222222-2222-4333-8444-555555555555";
    const AGENT: &str = "d887e02a-37d9-4902-80ca-ff513e63b746";

    fn read(input: Value) -> Option<Value> {
        message(input.to_string().as_bytes(), Some(Path::new("/h/.copilot")))
    }

    /// As 1.0.129 wrote them.
    #[test]
    fn its_messages_are_read_as_claude_codes_and_those_of_its_agents_sessions_are_not() {
        let sessions = Path::new("/h/.copilot").join(SESSIONS);
        let transcript = sessions.join(SESSION).join(TRANSCRIPT);
        let prompt = json!({ "hook_event_name": "UserPromptSubmit", "session_id": SESSION, "cwd": "/p", "prompt": "hi" });
        let mut want = prompt.clone();
        want["transcript_path"] = json!(transcript);
        assert_eq!(read(prompt), Some(want));
        assert!(is_transcript(&transcript, SESSION));
        assert!(!is_transcript(&transcript, AGENT));

        let elsewhere = format!("/other/session-state/{SESSION}/events.jsonl");
        let stop = json!({ "hook_event_name": "Stop", "session_id": SESSION, "transcript_path": elsewhere });
        assert_eq!(read(stop.clone()), Some(stop));

        let starts = read(
            json!({ "sessionId": SESSION, "cwd": "/p", "agentName": "explore", "agent_id": AGENT,
            "agent_type": "explore", "parent_agent_id": SESSION }),
        )
        .unwrap();
        assert_eq!(starts["hook_event_name"], "SubagentStart");
        assert_eq!(starts["session_id"], SESSION);
        for event in ["UserPromptSubmit", "Stop", "PostToolUse"] {
            let of_agent =
                json!({ "hook_event_name": event, "session_id": AGENT, "agent_id": AGENT });
            assert_eq!(read(of_agent), None, "{event}");
        }
        assert_eq!(message(b"not a message", None), None);
    }
}
