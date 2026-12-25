//! The usage rules in Claude Code's hook: counts the agents of one Claude terminal, refuses new agents and tasks, and
//! tells each session once per change what is in force. An allowed `Agent` call is a reservation until its
//! `SubagentStart`, so calls of one message, whose hooks run at the same time, cannot pass the limit together. What is
//! counted, and what the app has decided: [`crate::usage_rules_hook`].

use std::path::Path;

use kodare_core::usage_rules::{Limits, Unset, NORMAL};
use serde_json::{json, Value};

use super::hook_event::{HookEvent, Name, WORKFLOW};
use crate::claude_hooks::{live_file, word, AGENTS, GATE, LIMITS};
use crate::private_file::Wait;
use crate::pty::claude_input::rules::{KODARE, NO_WORK};
use crate::usage_rules_hook::{change_agents, read_limits, starts_task, Agents, MAIN};

/// As close as [`Agents::acted`] is.
const ACTED_MS: i64 = 60_000;
/// Programs that only show something, and the words after one that does more besides.
const SHOWS: [(&str, &[&str]); 20] = [
    ("cat", &[]),
    ("cd", &[]),
    ("date", &[]),
    ("echo", &[]),
    ("file", &[]),
    ("grep", &[]),
    ("head", &[]),
    ("jq", &[]),
    ("ls", &[]),
    ("pwd", &[]),
    ("rg", &[]),
    ("sed", &["-n"]),
    ("sleep", &[]),
    ("stat", &[]),
    ("tail", &[]),
    ("true", &[]),
    ("wc", &[]),
    ("git", &["status", "log", "diff", "show", "branch"]),
    ("kodare-task", &["list", "next", "show", "--help"]),
    ("kodare-decision", &["list", "show", "wait", "--help"]),
];

/// Whether something was done: an answer that only looked around is no work. `looks`: the tools that do no more; `input`: the
/// tool's, when it is the shell.
pub(crate) fn is_work(tool: &str, looks: &[&str], input: Option<&Value>) -> bool {
    let command = input.and_then(|i| i.get("command")).and_then(Value::as_str);
    let Some(command) = command else {
        return !looks.contains(&tool);
    };
    // It writes no file, and its `&` would end the command.
    let command = command.replace("2>&1", "");
    kodare_core::heavy::simple_commands(&command)
        .iter()
        .any(|words| {
            let Some((program, rest)) = words.split_first() else {
                return false;
            };
            let shows = SHOWS.iter().find(|(name, _)| name == program);
            !shows.is_some_and(|(_, first)| {
                first.is_empty() || rest.first().is_some_and(|w| first.contains(&w.as_str()))
            }) || words
                .iter()
                .any(|w| w.contains('>') && !w.ends_with("/dev/null") && w != "2>")
        })
}

/// The lines Kodare types begin so.
fn is_kodares(prompt: &str) -> bool {
    prompt.starts_with(KODARE) || asks_no_work(prompt)
}

fn asks_no_work(line: &str) -> bool {
    NO_WORK.iter().any(|l| line.starts_with(l))
}

/// A refusal, or what the session is told ([`context`]); None: nothing. `messages`: what Kodare tells the session
/// with this event besides ([`super::tell`]).
pub fn answer(
    event: &HookEvent,
    runtime_dir: Option<&Path>,
    id: &str,
    messages: &[String],
    now: i64,
) -> Option<Value> {
    if event.too_large {
        return None;
    }
    let limits_file = live_file(runtime_dir, id, LIMITS)?;
    let agents_file = live_file(runtime_dir, id, AGENTS)?;
    let limits = read_limits(&limits_file);
    if event.name == Name::PreModelSwitch {
        return allow_switch(event, limits?.switch_to?);
    }
    let gate = live_file(runtime_dir, id, GATE)
        .map(|f| crate::typing_gate::read_gate(&f))
        .unwrap_or_default();
    change_agents(&agents_file, Wait::Hook, |agents| {
        let cut = gate.interrupted >= agents.prompted;
        step(event, limits.as_ref(), agents, cut, messages, now)
    })
    .ok()
    .flatten()
}

pub fn refuses(answer: &Value) -> bool {
    answer["hookSpecificOutput"]["permissionDecision"] == "deny"
}

pub fn context(answer: &Value) -> Option<&str> {
    answer["hookSpecificOutput"]["additionalContext"].as_str()
}

pub(crate) fn deny(reason: String) -> Option<Value> {
    Some(json!({ "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
}

/// Only the switch Kodare types; any other is Claude Code's to ask about.
fn allow_switch(event: &HookEvent, to: String) -> Option<Value> {
    // No name: the default model.
    let asked = event.requested_model.as_deref().unwrap_or("default");
    let typed = event.source.as_deref() == Some("command");
    (typed && asked == to).then(|| {
        json!({ "hookSpecificOutput": {
            "hookEventName": "PreModelSwitch",
            "permissionDecision": "allow",
            "permissionDecisionReason": "Kodare's usage rules, set by the user",
        }})
    })
}

/// None when nothing changes; a cheaper model the call names is kept. Nothing is said about permission, so the call is
/// asked about as it would be without this.
fn with_runs(input: &Value, limits: &Limits) -> Option<Value> {
    let mut new = input.as_object()?.clone();
    let asked = input.get("model").and_then(Value::as_str);
    let cheaper = asked.is_some_and(|m| limits.agents.is_dearer_than(m));
    for (key, value) in [
        ("model", &limits.agents.model),
        ("effort", &limits.agents.effort),
    ] {
        if key == "model" && cheaper {
            continue;
        }
        if let Some(value) = value {
            new.insert(key.into(), value.as_str().into());
        }
    }
    (Some(&new) != input.as_object()).then(
        || json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "updatedInput": new } }),
    )
}

/// One event over the count and what was told. `cut`: the turn may have ended without an event.
fn step(
    event: &HookEvent,
    limits: Option<&Limits>,
    agents: &mut Agents,
    cut: bool,
    messages: &[String],
    now: i64,
) -> Option<Value> {
    let name = event.name;
    let agent = word(event.agent_id.as_deref(), 100);
    let tool = event.tool_name.as_deref();
    let call = word(event.tool_use_id.as_deref(), 100);
    // By its id, not by `SessionStart`: that hook may end after the first prompt's.
    let session = word(event.session_id.as_deref(), 100);
    if session.is_some() && session != agents.session {
        *agents = Agents {
            session,
            ..Agents::default()
        };
    }
    let work = messages.iter().any(|m| !asks_no_work(m));
    match name {
        Name::SessionStart => {
            // A compaction's summary may have lost what was said.
            if event.source.as_deref() == Some("compact") {
                agents.told.remove(MAIN);
            }
            return None;
        }
        Name::SubagentStart => {
            if let Some(id) = agent {
                // An ended agent resumed with `SendMessage` starts again under its old id, before its first tool
                // event (Claude Code 2.1.355).
                agents.stopped.remove(&id);
                agents.running.insert(id, now);
                // The oldest reservation is taken as this agent's: only their number counts.
                let oldest = agents.reserved.iter().min_by_key(|(_, at)| **at);
                if let Some(call) = oldest.map(|(call, _)| call.clone()) {
                    agents.reserved.remove(&call);
                }
            }
            return None;
        }
        // An agent that ends in an API error has `StopFailure` with its id, and no `SubagentStop`.
        Name::SubagentStop | Name::StopFailure if name == Name::SubagentStop || agent.is_some() => {
            if let Some(id) = agent {
                agents.running.remove(&id);
                agents.told.remove(&id);
                agents.stopped.insert(id, now);
            }
            return None;
        }
        Name::Stop | Name::StopFailure if agent.is_none() => {
            agents.reserved.clear();
            agents.stopped.clear();
            agents.ended = true;
            if let Some(tasks) = &event.background_tasks {
                let of = |kind: &'static str| {
                    tasks
                        .iter()
                        .filter(move |t| t.kind.as_deref() == Some(kind))
                };
                let ids: Vec<String> = of("subagent")
                    .filter_map(|t| word(t.id.as_deref(), 100))
                    .collect();
                // A workflow is listed whole, without its agents: one counted may be its.
                if of(WORKFLOW).next().is_none() {
                    agents.running.retain(|id, _| ids.contains(id));
                }
                for id in ids {
                    agents.running.entry(id).or_insert(now);
                }
                let running = &agents.running;
                agents
                    .told
                    .retain(|who, _| who == MAIN || running.contains_key(who));
            }
            return None;
        }
        // Some agents' own agents have one too, with their id.
        Name::UserPromptSubmit if agent.is_none() => {
            // After an interrupt, what the turn had reserved or running is gone; an agent that does run is counted
            // again at its next tool. Without one, the prompt was queued in a turn that goes on.
            let ended = std::mem::take(&mut agents.ended);
            if !ended && cut {
                agents.reserved.clear();
                agents.running.clear();
            }
            agents.prompted = now;
            let prompt = event.prompt.as_deref().unwrap_or_default();
            // An ended agent's notice is no new request: what waited still does.
            agents.held_back &= prompt.starts_with("<task-notification>");
            // The notice that woke the session asks for what comes with it.
            let woken = super::tell::is_wake(prompt);
            if !prompt.starts_with("<task-notification>") && !is_kodares(prompt) {
                agents.user = now;
            }
            if work || !(woken || asks_no_work(prompt)) {
                agents.worked();
            } else if ended && !(woken && messages.is_empty()) {
                agents.resting = true;
            }
        }
        Name::PostToolUse | Name::PostToolUseFailure | Name::PermissionDenied => {
            if let Some(call) = &call {
                agents.reserved.remove(call);
            }
            let answered = name == Name::PostToolUse && tool == Some(event.words.question);
            if work || (answered && agent.is_none()) {
                agents.worked();
            }
            if answered {
                agents.user = now;
            }
            // From an agent that does not say which tool: its turn goes on, or it began one by itself.
            let goes_on = name == Name::PostToolUse && tool.is_none() && agent.is_none();
            agents.ended &= !goes_on;
            // Seldom written: a turn's many tools need not wait for each other.
            // What Kodare had it save is no work of its own.
            let own = !agents.resting && now - agents.acted >= ACTED_MS;
            let does = |tool: &str| {
                let input = event.tool_input.as_ref().filter(|_| tool == "Bash");
                is_work(tool, event.words.looks, input)
            };
            if own && tool.map_or(goes_on, does) {
                agents.acted = now;
            }
        }
        Name::PreToolUse => {}
        _ => return None,
    }
    // An agent at work whose start was missed is counted; one that ended has nothing more to hear.
    if let Some(id) = &agent {
        if agents.stopped.contains_key(id) {
            return None;
        }
        agents.running.entry(id.clone()).or_insert(now);
    }
    let limits = limits?;
    agents.held_back &= limits.computer.is_some();
    if name == Name::PreToolUse {
        let tool = tool?;
        if event.words.agents.contains(&tool) {
            let workflow = tool == event.words.workflow;
            if let Some(why) = limits.agent_refusal(agents.count(), workflow, now) {
                agents.held_back = limits.computer.is_some();
                return deny(why);
            }
            let input = event.tool_input.as_ref();
            let fork = input.and_then(|i| i.get("subagent_type")) == Some(&"fork".into());
            let unset = match (workflow, fork) {
                (true, _) => Some(Unset::Workflow),
                (_, true) => Some(Unset::Fork),
                _ => None,
            };
            if let Some(why) = unset.and_then(|u| limits.unset_refusal(u)) {
                return deny(why);
            }
            // A workflow's agents are counted as they start.
            if !workflow {
                agents.reserved.insert(call?, now);
            }
            if unset.is_none() {
                return with_runs(input?, limits);
            }
        } else if event.words.shells.contains(&tool) {
            let why = limits.task_refusal(now)?;
            let command = event
                .tool_input
                .as_ref()
                .and_then(|i| i.get("command"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if starts_task(command) {
                return deny(why);
            }
        }
        return None;
    }
    // What is said reaches the model beside a prompt or a tool's result only.
    if !matches!(
        name,
        Name::UserPromptSubmit | Name::PostToolUse | Name::PostToolUseFailure
    ) {
        return None;
    }
    let text = match &agent {
        Some(id) => match limits.agent_text(now) {
            Some(text) if !agents.told.contains_key(id) => {
                agents.told.insert(id.clone(), limits.revision());
                text
            }
            Some(_) => return None,
            None => {
                agents.told.remove(id);
                return None;
            }
        },
        None => {
            let revision = limits.revision();
            let told = agents.told.get(MAIN);
            if told == Some(&revision) || (told.is_none() && revision == NORMAL) {
                return None;
            }
            if revision == NORMAL {
                agents.told.remove(MAIN);
            } else {
                agents.told.insert(MAIN.into(), revision);
            }
            limits.main_text(now)
        }
    };
    Some(
        json!({ "hookSpecificOutput": { "hookEventName": name.as_str(), "additionalContext": text } }),
    )
}
