//! What the usage rules put in force (`usage_control`) gives Claude Code to do: the model and effort of the main session,
//! which no hook can change, and the work that goes on after a reset or once the computer has room, told once.

use std::collections::{BTreeMap, HashMap};

use kodare_core::agent::AgentId;
use kodare_core::usage_rules::{AfterReset, Choices, InForce, Quota};

use crate::usage_control::HeldView;
use crate::usage_model::{Kind, Switch};

const RESUME_LINE: &str = "Kodare: the usage is back, the quota that stopped the work has been reset. Go on from where it \
    stopped: read the worklog's \"Current state\" and continue with the task in progress.";
/// After the computer was short of memory or processor.
const ROOM_LINE: &str = "Kodare: the limits for the computer's memory and processor are lifted, and new agents can start. \
    Go on with the work that waited for it; if none did, there is nothing to do.";

pub fn go_on_line(held: Option<&HeldView>) -> &'static str {
    if held.is_some_and(|h| h.computer) {
        ROOM_LINE
    } else {
        RESUME_LINE
    }
}

/// Typed as a command: only while it is idle.
pub fn switch_line(switch: &Switch) -> String {
    let kind = match switch.kind {
        Kind::Model => "model",
        Kind::Effort => "effort",
    };
    format!("/{kind} {}", switch.to)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoOn {
    /// By itself, with [`go_on_line`].
    Tell,
    AskTheUser,
}

/// One project's.
#[derive(Default)]
pub struct Resume {
    /// Until it is no longer held.
    asked: bool,
}

impl Resume {
    /// After a [`Switch`] that was typed, not before the next look: the work goes on with the right model.
    pub fn look(&mut self, held: Option<&HeldView>) -> Option<GoOn> {
        let Some(held) = held.filter(|h| h.due) else {
            self.asked = false;
            return None;
        };
        match held.action {
            AfterReset::Resume => Some(GoOn::Tell),
            AfterReset::Ask => {
                (!std::mem::replace(&mut self.asked, true)).then_some(GoOn::AskTheUser)
            }
            AfterReset::Nothing => None,
        }
    }
}

/// "5 h 70 %: agents on sonnet, medium".
fn runs_text(in_force: &InForce) -> String {
    let mut lines: Vec<(String, Vec<&str>)> = Vec::new();
    for (who, Choices { model, effort }) in [("agents", &in_force.agents), ("main", &in_force.main)]
    {
        for choice in [model, effort].into_iter().flatten() {
            let quota = match choice.quota {
                Quota::FiveHour => "5 h",
                Quota::SevenDay => "7 d",
            };
            let line = format!("{quota} {} %: {who} on", choice.from);
            match lines.iter_mut().find(|(l, _)| *l == line) {
                Some((_, values)) => values.push(&choice.value),
                None => lines.push((line, vec![&choice.value])),
            }
        }
    }
    let lines = lines.iter();
    let lines: Vec<String> = lines
        .map(|(line, values)| format!("{line} {}", values.join(", ")))
        .collect();
    lines.join("; ")
}

/// Every project with the same agent is at the same level, so the user is told once of a new one.
#[derive(Default)]
pub struct Levels {
    by_project: BTreeMap<String, (AgentId, String)>,
    said: HashMap<AgentId, String>,
}

impl Levels {
    /// What to tell the user. What was in force when a project was first seen with the agent is no news.
    pub fn look(&mut self, project: &str, agent: AgentId, in_force: &InForce) -> Option<String> {
        let text = runs_text(in_force);
        let now = (agent, text.clone());
        let before = self.by_project.insert(project.to_owned(), now);
        let before = before.filter(|(of, _)| *of == agent);
        if before.is_none_or(|(_, b)| b == text) || self.said.get(&agent) == Some(&text) {
            return None;
        }
        self.said.insert(agent, text.clone());
        Some(if text.is_empty() {
            "Usage rules: back to your own model and effort".into()
        } else {
            format!("Usage {text}")
        })
    }

    pub fn close(&mut self, project: &str) {
        self.by_project.remove(project);
    }
}
