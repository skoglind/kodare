//! The hook's side of the gate for lines Kodare types ([`crate::typing_gate`]): Claude Code waits for the `PreToolUse` hook
//! before it goes on with a call, and says in later events what became of it.

use std::path::Path;
use std::time::{Duration, Instant};

use super::hook_event::{Field, HookEvent, Name, WORKFLOW};
use super::words::Words;
use crate::claude_hooks::{live_file, word, GATE};
use crate::private_file::{change, locked, write_json, Wait};
use crate::typing_gate::{read_gate, Call, Gate, HOLD_MS};

/// Between two looks of a waiting tool call.
const GATE_RETRY: Duration = Duration::from_millis(15);

/// An identifier from the message, as it is kept.
fn id(v: Option<&String>) -> Option<String> {
    word(v.map(String::as_str), 200)
}

/// It puts a question itself, or can while it runs.
fn may_ask(words: &Words, tool: &str) -> bool {
    words.asks.contains(&tool) || tool.starts_with(words.may_ask)
}

impl Gate {
    pub(super) fn step(&mut self, event: &HookEvent, now: i64) {
        let session = id(event.session_id.as_ref());
        if session.is_some() && session != self.session {
            self.session = session;
            self.tools.clear();
        }
        let agent = id(event.agent_id.as_ref());
        let call = id(event.tool_use_id.as_ref());
        if matches!(event.name, Name::PreToolUse | Name::UserPromptSubmit) {
            // Who asks does not go on until it is answered; a "No" after which it goes on has no event.
            for c in self.tools.values_mut().filter(|c| c.agent == agent) {
                c.asked = false;
            }
        }
        match event.name {
            Name::PreToolUse => {
                let tool = id(event.tool_name.as_ref()).unwrap_or_default();
                if let Some(call) = call {
                    let asks = may_ask(event.words, &tool);
                    self.tools.insert(
                        call,
                        Call {
                            tool,
                            agent,
                            at: now,
                            asks,
                            asked: false,
                        },
                    );
                }
            }
            // It does not say which call: every one of that tool and agent may be it.
            Name::PermissionRequest => {
                let tool = id(event.tool_name.as_ref()).unwrap_or_default();
                for c in self.tools.values_mut() {
                    if c.tool == tool && c.agent == agent {
                        c.asks = true;
                        c.asked = true;
                        c.at = now;
                    }
                }
            }
            Name::PostToolUse | Name::PostToolUseFailure | Name::PermissionDenied => {
                if let Some(call) = call {
                    self.tools.remove(&call);
                }
            }
            // A turn or an agent that ended has no calls left.
            Name::Stop | Name::StopFailure | Name::SubagentStop | Name::Interrupt => {
                self.tools.retain(|_, c| c.agent != agent);
                if event.name == Name::Interrupt {
                    self.interrupted = now;
                }
                // The main session's end lists the agents still running; a workflow only as a
                // whole, without its agents, so any call may be one of theirs.
                if let (None, Some(tasks)) = (&agent, &event.background_tasks) {
                    let flow = tasks.iter().any(|t| t.kind.as_deref() == Some(WORKFLOW));
                    self.tools.retain(|_, c| {
                        flow || c.agent.is_none() || tasks.iter().any(|t| t.id == c.agent)
                    });
                }
            }
            _ => {}
        }
    }
}

/// The hook's side: keeps the calls under way of terminal `id`; a new one waits here while the app
/// holds the gate.
pub fn pass(event: &HookEvent, runtime_dir: Option<&Path>, id: &str, clock: impl Fn() -> i64) {
    if event.garbles(&[
        Field::SessionId,
        Field::AgentId,
        Field::ToolName,
        Field::ToolUseId,
        Field::BackgroundTasks,
    ]) {
        return;
    }
    let Some(file) = live_file(runtime_dir, id, GATE) else {
        return;
    };
    if event.name != Name::PreToolUse {
        let read = || read_gate(&file);
        let step = |gate: &mut Gate| gate.step(event, clock());
        let _ = change(&file, Wait::Hook, read, step, |g| write_json(&file, g));
        return;
    }
    // By this process's own clock too: a system clock set back does not hold a tool longer.
    let patience = Instant::now() + Duration::from_millis(HOLD_MS.unsigned_abs());
    loop {
        let done = locked(&file, Wait::Hook, || {
            let mut gate = read_gate(&file);
            let now = clock();
            // A waiting call is under way from its first look: the app does not take the gate again
            // before it went on.
            gate.step(event, now);
            write_json(&file, &gate)?;
            Ok(now >= gate.until || Instant::now() >= patience)
        });
        if !matches!(done, Ok(false)) {
            return;
        }
        std::thread::sleep(GATE_RETRY);
    }
}
