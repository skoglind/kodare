//! What Kodare does by itself as a project's Claude Code reports its status. Each rule keeps its state per project and
//! says what to do, held to a table of cases beside it; `drive` does it.

pub mod compact;
pub mod drive;
pub mod here;
pub mod idle_pause;
pub mod tell;
pub mod usage;
pub mod waits;

use super::hooks::ClaudeStatus;
use crate::claude_hooks::{ClaudeState, Last};

/// Its last turn ended by itself with nothing left running or planned.
pub(crate) fn at_rest(s: &ClaudeStatus) -> bool {
    s.state == ClaudeState::Idle
        && s.last() == Some(Last::Done)
        && s.background_tasks.unwrap_or(0) == 0
        && !s.scheduled
}

/// How a line went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Given {
    Sent,
    /// Not to be given again: the text is in the prompt without its Enter, the user's to send, or the hooks may still
    /// tell it.
    Left,
    Refused,
}

impl From<&Result<(), super::claude_input::typing::NotTyped>> for Given {
    fn from(result: &Result<(), super::claude_input::typing::NotTyped>) -> Self {
        match result {
            Ok(()) => Given::Sent,
            Err(not) if not.text_typed || not.may_be_told => Given::Left,
            Err(_) => Given::Refused,
        }
    }
}

#[cfg(test)]
mod table {
    use serde_json::{Map, Value};

    use super::Given;
    use crate::pty::cases;

    /// The steps of a case, each with what those before it said and it does not. `look` and `expect` are its own. A
    /// status is told anew where it changes: a word is one that came just then.
    pub fn steps(case: &Value, first: &Value) -> Vec<Map<String, Value>> {
        let mut now = first.as_object().unwrap().clone();
        let mut all = Vec::new();
        for step in case["steps"].as_array().unwrap() {
            now.remove("look");
            now.remove("expect");
            let mut step = step.as_object().unwrap().clone();
            if let Some(told) = step.remove("status") {
                let status = cases::said(&told).map(|more| {
                    let was = now["status"].as_object().or(first["status"].as_object());
                    let mut is = was.unwrap().clone();
                    is.extend(more);
                    if told.is_string() {
                        is.insert("at".into(), step["at"].clone());
                    }
                    is
                });
                now.insert("status".into(), status.into());
            }
            now.extend(step);
            all.push(now.clone());
        }
        all
    }

    pub fn given(of: &Value) -> Given {
        match of.as_str().unwrap() {
            "typed" => Given::Sent,
            "left" => Given::Left,
            "refused" => Given::Refused,
            other => panic!("{other}"),
        }
    }

    /// Only what the step expects, and what is `usual` where it says nothing else.
    pub fn check(step: &Map<String, Value>, is: &Value, usual: &Value, name: &str) {
        let mut expected = usual.as_object().unwrap().clone();
        if let Some(more) = step.get("expect") {
            expected.extend(more.as_object().unwrap().clone());
        }
        for (key, value) in expected {
            assert_eq!(is[&key], value, "{name}: {key} at {}", step["at"]);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::at_rest;
    use crate::pty::cases::status;

    #[test]
    fn at_rest_is_the_end_of_a_turn_that_left_nothing_running_or_planned() {
        assert!(at_rest(&status(&json!("idle")).unwrap()));
        for not in [
            json!("busy"),
            json!("asking"),
            json!("ended"),
            // After an Esc.
            json!({ "state": "unknown", "event": "Stop" }),
            json!({ "state": "idle", "event": "StopFailure" }),
            json!({ "state": "idle", "event": "SessionStart" }),
            json!({ "state": "idle", "backgroundTasks": 1 }),
            json!({ "state": "idle", "scheduled": true }),
        ] {
            assert!(!at_rest(&status(&not).unwrap()), "{not}");
        }
    }
}
