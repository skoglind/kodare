//! Antigravity CLI. What it does it says itself in the terminal ([`super::said`]); hooks tell it what Kodare has to say in a
//! turn, and Kodare which session it is in.
//!
//! - The hooks stand in a folder of Kodare's that is added to the one session's workspace (`--add-dir`), in Kodare's runtime
//!   folder. None of the user's files is written, and the user is not asked. It is the same for every terminal: it runs what
//!   [`HOOK_ENV`] holds.
//! - The agent may write in its workspace without a question, there too. So nobody may write in that folder ([`folder`]).
//! - A hook that is missing or fails is passed over.
//! - Its messages have fields of their own: [`messages`] puts them in Claude Code's words, whose hook reads them with [`WORDS`].
//!   It understands an answer only in a form of its own ([`answer`]).
//! - No hook tells of a turn that the user stopped, that it goes on in a session, or that it ends. The second is seen from the
//!   session before; of the third the line that starts it tells ([`ENDED`]).
//! - Nothing wakes an idle one but typing: [`prompt`].

pub mod prompt;

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kodare_core::platform::os::set_mode;
use serde_json::{json, Map, Value};

use super::claude::hook_event::WORKFLOW;
use super::claude::hooks::hook_run;
use super::claude::usage_rules::context;
use super::claude::words::Words;
use super::launch::{self, Program};
use super::running::above;
use super::Hooks;
use super::{in_home, AgentId};
use crate::claude_hooks::{
    live_file, read_state, StateRecord, AGENTS, BACKGROUND, HOOK_ENV, HOOK_TIMEOUT_SECS,
    PTY_ID_ENV, STATE,
};
use crate::private_file::{locked, private_dir, read_private, write_private, Wait};
use crate::usage_rules_hook::{change_agents, prompt_mark, read_agents};

pub const PROGRAM: Program = Program {
    name: "Antigravity CLI",
    command: "agy",
    // Its shared server would answer a second terminal with the first one's environment. From 1.6.0.
    option: Some("--no-server"),
    prompt: Some("-i"),
    untrusted: None,
    names: &["agy"],
    windows_script: None,
    stand_ins: &[],
    installed: in_home(".local/bin/agy", Some(r"AppData\Local\agy\bin\agy.exe")),
    install: if cfg!(windows) {
        "irm https://antigravity.google/cli/install.ps1 | iex"
    } else {
        "curl -fsSL https://antigravity.google/cli/install.sh | bash"
    },
};

/// The first it was tried with.
pub const OLDEST: &str = "1.6.4";

/// In Kodare's runtime folder.
const FOLDER: &str = "antigravity-hooks";
/// Where it looks for hooks in a folder of its workspace.
const INSIDE: &str = ".agents";
const HOOKS: &str = "hooks.json";
const MAX_FILE: u64 = 64 * 1024;
const LOCK_WAIT: Wait = Wait::AtMost(Duration::from_secs(1));
/// None is about a tool: the model's next call comes right after one. All take a plain list.
const EVENTS: [&str; 3] = ["SessionStart", "PreInvocation", "Stop"];
/// It ends with 0 when the user ends it, else not.
const ENDED: &str = r#"echo '{"hookEventName":"SessionEnd"}' | /bin/sh -c "$KODARE_HOOK""#;
/// Its own command, which it tells of as of a prompt.
const COMPACT: &str = "/compact";

/// No tool is told of.
pub const WORDS: Words = Words {
    shells: &[],
    agents: &[],
    workflow: "",
    asks: &[],
    question: "",
    may_ask: "mcp__",
    looks: &[],
    goes_on: &[],
    // A closed terminal ends it as the user does.
    ends_alike: true,
};

/// The folder's `hooks.json`.
pub fn hooks() -> Value {
    let hook = json!([{
        "type": "command",
        "command": format!(r#"/bin/sh -c "${HOOK_ENV}""#),
        "timeout": HOOK_TIMEOUT_SECS,
    }]);
    let hooks = EVENTS.map(|event| (event.to_owned(), hook.clone()));
    json!({ "kodare": Map::from_iter(hooks) })
}

/// The folder in `runtime`, Kodare's own, with the hooks in it. Neither it nor they can be written.
fn folder(runtime: &Path) -> std::io::Result<PathBuf> {
    let dir = runtime.join(FOLDER);
    let inside = dir.join(INSIDE);
    let file = inside.join(HOOKS);
    let want = serde_json::to_vec_pretty(&hooks())?;
    let close = || {
        set_mode(&file, 0o400)?;
        set_mode(&inside, 0o500)?;
        set_mode(&dir, 0o500)
    };
    locked(&dir, LOCK_WAIT, || {
        if read_private(&file, MAX_FILE).is_some_and(|has| has == want) {
            return close();
        }
        for dir in [&dir, &inside] {
            // Not there the first time.
            let _ = set_mode(dir, 0o700);
            private_dir(dir)?;
        }
        write_private(&file, &want)?;
        close()
    })?;
    Ok(dir)
}

/// The shell's line for one with Kodare's hooks, in the session to go on in when there is one: with an id that it does not
/// know it begins a new one. None: the hooks cannot be had.
pub fn line(program: &Program, prompt: Option<&str>, hooks: Hooks<'_>) -> Option<String> {
    // `<runtime>/pty/<id>.settings.json`
    let folder = folder(hooks.settings.ancestors().nth(2)?)
        .inspect_err(|e| crate::diag_warn!("claude", "kodare: no hooks for Antigravity CLI: {e}"))
        .ok()?;
    let mut args = vec!["--add-dir".into(), folder.to_str()?.to_owned()];
    if let Some(go_on) = hooks.resume {
        args.extend(["--conversation".into(), go_on.session.into()]);
    }
    let line = launch::line(program, &args, prompt);
    Some(format!("{line} && {ENDED}"))
}

/// Whether the file is the transcript of `session`.
pub fn is_transcript(path: &Path, session: &str) -> bool {
    let of = Path::new("brain").join(session);
    path.ends_with(of.join(".system_generated/logs/transcript_full.jsonl"))
}

/// `kodare-statusline hook antigravity` / `kodare hook antigravity`: the process entry.
pub fn hook_main() -> i32 {
    let mut input = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut input);
    let runtime = crate::platform::runtime_dir();
    let pty = std::env::var(PTY_ID_ENV).ok();
    let state = pty
        .as_deref()
        .and_then(|id| live_file(runtime.as_deref(), id, STATE));
    let last = state.and_then(|path| read_state(&path));
    // Its end is told by the shell, when it is gone.
    let pid = above(AgentId::Antigravity).or_else(|| last.as_ref()?.claude_pid);
    let agents = pty
        .as_deref()
        .and_then(|id| live_file(runtime.as_deref(), id, AGENTS));
    let asked = agents.as_deref().and_then(|path| read_agents(path).asked);
    let messages = messages(&input, last.as_ref(), asked.as_deref());
    let said: Vec<String> = messages
        .iter()
        .filter_map(|message| {
            let mut said = Vec::new();
            hook_run(
                &WORDS,
                message.to_string().as_bytes(),
                runtime.as_deref(),
                pty.as_deref(),
                pid,
                kodare_core::time::now_ms(),
                &mut said,
            );
            let said: Value = serde_json::from_slice(&said).ok()?;
            context(&said).map(str::to_owned)
        })
        .collect();
    if !said.is_empty() {
        println!("{}", answer(&said.join("\n")));
    }
    // After the hook, for which another session begins with nothing.
    if let Some((path, mark)) = agents.zip(messages.iter().find_map(mark)) {
        let _ = change_agents(&path, Wait::Hook, |agents| {
            agents.asked = Some(mark.clone())
        });
    }
    0
}

/// Of the prompt that the message is about.
fn mark(message: &Value) -> Option<String> {
    let text = |name: &str| message[name].as_str();
    Some(prompt_mark(text("session_id")?, text("prompt")?))
}

/// A message in Claude Code's words; `last`: what the terminal's hooks last recorded; `asked`: the mark of the last prompt.
fn messages(input: &[u8], last: Option<&StateRecord>, asked: Option<&str>) -> Vec<Value> {
    let Ok(said) = serde_json::from_slice::<Value>(input) else {
        return Vec::new();
    };
    let text = |name: &str| said[name].as_str().filter(|s| !s.is_empty());
    let known = last.and_then(|l| l.session_id.as_deref());
    let event = text("hookEventName").unwrap_or_default();
    if event == "SessionEnd" {
        let end = |session| json!({ "hook_event_name": event, "session_id": session });
        return known.map(end).into_iter().collect();
    }
    let Some(session) = text("conversationId") else {
        return Vec::new();
    };
    let is_over = said["fullyIdle"] == true;
    // An agent of its own has a session of its own, under the terminal's.
    if let Some(main) = text("rootConversationId").filter(|main| *main != session) {
        let name = match event {
            "SessionStart" => "SubagentStart",
            "Stop" if is_over => "SubagentStop",
            _ => return Vec::new(),
        };
        return vec![json!({ "hook_event_name": name, "session_id": main, "agent_id": session })];
    }
    let of = |name: &str, more: Value| {
        let mut all = json!({
            "hook_event_name": name,
            "session_id": session,
            "transcript_path": said["transcriptPath"],
            "cwd": said["cwd"],
        });
        if let (Some(all), Value::Object(more)) = (all.as_object_mut(), more) {
            all.extend(more);
        }
        all
    };
    match event {
        "SessionStart" => vec![of(event, json!({ "source": "new" }))],
        "PreInvocation" => {
            let prompt = text("lastUserInput").unwrap_or_default();
            if prompt.starts_with(COMPACT) {
                return Vec::new();
            }
            let is_known = known == Some(session);
            // What ran in the background after its last word is over, and it goes on by itself: with the last prompt again. The
            // user can have written meanwhile; the same words once more are taken for its own.
            let again = asked.is_none_or(|a| a == prompt_mark(session, prompt));
            let left = last.and_then(|l| l.detail.as_deref()) == Some(BACKGROUND);
            let woke = is_known && left && again;
            if woke || said["invocationNum"].as_u64().is_some_and(|n| n > 0) {
                return vec![of("PostToolUse", json!({}))];
            }
            let asked = of("UserPromptSubmit", json!({ "prompt": prompt }));
            let goes_on = || of("SessionStart", json!({ "source": "resume" }));
            (!is_known)
                .then(goes_on)
                .into_iter()
                .chain([asked])
                .collect()
        }
        "Stop" => match text("error") {
            Some(error) => vec![of("StopFailure", json!({ "error": error }))],
            None => {
                // How many, and what, it does not say: agents may be among it.
                let rest = json!([{ "type": WORKFLOW, "description": "work in the background" }]);
                let tasks = if is_over { json!([]) } else { rest };
                vec![of(event, json!({ "background_tasks": tasks }))]
            }
        },
        _ => Vec::new(),
    }
}

/// What Claude Code would be answered, as Antigravity CLI reads it.
fn answer(context: &str) -> Value {
    json!({ "injectSteps": [{ "systemMessage": { "systemMessage": context } }] })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude_hooks::HookState;

    const MAIN: &str = "0ae72587-e347-4376-9343-d721eb60d5dc";
    const AGENT: &str = "a259b9a4-15cc-4b0e-9f0b-0dd5a4a3f0a1";

    fn transcript() -> String {
        format!(
            "/h/.gemini/antigravity-cli/brain/{MAIN}/.system_generated/logs/transcript_full.jsonl"
        )
    }

    /// Each message's event, and what else in it says something.
    fn read(more: Value, session: &str, last: Option<&StateRecord>) -> Vec<(String, Value)> {
        let mut all = json!({ "conversationId": session, "rootConversationId": MAIN, "cwd": "/p",
            "modelName": "gemini-4-neon-high", "transcriptPath": transcript() });
        all.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        let asked = prompt_mark(MAIN, "hi");
        let messages = messages(all.to_string().as_bytes(), last, Some(&asked));
        let short = messages.into_iter().map(|mut m| {
            let rest = m.as_object_mut().unwrap();
            let event = rest.remove("hook_event_name").unwrap();
            assert_eq!(rest.remove("session_id").unwrap(), MAIN);
            if session == MAIN {
                assert_eq!(rest.remove("cwd").unwrap(), "/p");
                assert_eq!(rest.remove("transcript_path").unwrap(), transcript());
            }
            (event.as_str().unwrap().to_owned(), m)
        });
        short.collect()
    }

    fn record(session: &str, detail: Option<&str>) -> StateRecord {
        StateRecord {
            state: HookState::Idle,
            event: "Stop".into(),
            detail: detail.map(str::to_owned),
            session_id: Some(session.into()),
            background_tasks: None,
            scheduled: false,
            at: 1,
            claude_pid: None,
        }
    }

    fn one(event: &str, rest: Value) -> Vec<(String, Value)> {
        vec![(event.into(), rest)]
    }

    /// As 1.6.4 wrote them.
    #[test]
    fn its_messages_are_read_as_claude_codes() {
        let known = record(MAIN, None);
        let call = |n: u32, input: &str| json!({ "hookEventName": "PreInvocation", "invocationNum": n, "lastUserInput": input });
        let hi = || json!({ "prompt": "hi" });
        let start = json!({ "hookEventName": "SessionStart", "lastUserInput": "hi" });
        assert_eq!(
            read(start, MAIN, None),
            one("SessionStart", json!({ "source": "new" }))
        );
        assert_eq!(
            read(call(0, "hi"), MAIN, Some(&known)),
            one("UserPromptSubmit", hi())
        );
        // After a tool.
        let goes_on = one("PostToolUse", json!({}));
        assert_eq!(read(call(1, "hi"), MAIN, Some(&known)), goes_on);
        assert_eq!(read(call(0, "/compact"), MAIN, Some(&known)), []);

        // Gone on in: no hook says so.
        let mut resumed = one("SessionStart", json!({ "source": "resume" }));
        resumed.extend(one("UserPromptSubmit", hi()));
        assert_eq!(read(call(0, "hi"), MAIN, None), resumed);
        let other = record(AGENT, None);
        assert_eq!(read(call(0, "hi"), MAIN, Some(&other)), resumed);

        let stop = |error: &str, over: bool| json!({ "hookEventName": "Stop", "terminationReason": "NO_TOOL_CALL", "error": error, "fullyIdle": over });
        assert_eq!(
            read(stop("", true), MAIN, Some(&known)),
            one("Stop", json!({ "background_tasks": [] }))
        );
        let left = read(stop("", false), MAIN, Some(&known));
        let left = left[0].1["background_tasks"].as_array().unwrap();
        assert_eq!((left.len(), &left[0]["type"]), (1, &json!("workflow")));
        let left = record(MAIN, Some(BACKGROUND));
        assert_eq!(read(call(0, "hi"), MAIN, Some(&left)), goes_on);
        let user = one("UserPromptSubmit", json!({ "prompt": "and that" }));
        assert_eq!(read(call(0, "and that"), MAIN, Some(&left)), user);
        assert_eq!(
            read(stop("Error 429", true), MAIN, Some(&known)),
            one("StopFailure", json!({ "error": "Error 429" }))
        );
        assert!(messages(b"not a message", None, None).is_empty());
        assert!(is_transcript(Path::new(&transcript()), MAIN));
        assert!(!is_transcript(Path::new(&transcript()), AGENT));
    }

    /// The line that starts it says so, which knows no session.
    #[test]
    fn its_end_is_that_of_the_session_it_was_in() {
        let ended = br#"{"hookEventName":"SessionEnd"}"#;
        assert!(ENDED.contains(std::str::from_utf8(ended).unwrap()));
        let end = json!({ "hook_event_name": "SessionEnd", "session_id": MAIN });
        assert_eq!(messages(ended, Some(&record(MAIN, None)), None), [end]);
        assert!(messages(ended, None, None).is_empty());
    }
}
