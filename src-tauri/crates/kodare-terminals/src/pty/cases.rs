//! How the tables of cases (`*.json`) say what the agent's hooks said.

use serde_json::{json, Map, Value};

use super::hooks::ClaudeStatus;

/// A word is a state by its usual event; an object names its state, and what is not as usual.
pub fn said(of: &Value) -> Option<Map<String, Value>> {
    let more = match of {
        Value::Null => return None,
        Value::String(_) => json!({ "state": of }),
        _ => of.clone(),
    };
    let mut all = Map::new();
    if let Some(state) = more["state"].as_str() {
        let event = match state {
            "idle" => Some("Stop"),
            "busy" => Some("PreToolUse"),
            "asking" => Some("PermissionRequest"),
            "ended" => Some("SessionEnd"),
            _ => None,
        };
        all.insert("event".into(), event.into());
    }
    all.extend(more.as_object().unwrap().clone());
    Some(all)
}

pub fn status(of: &Value) -> Option<ClaudeStatus> {
    let mut all = json!({ "at": 1, "prompts": 0, "scheduled": false, "unhooked": false });
    all.as_object_mut().unwrap().extend(said(of)?);
    Some(serde_json::from_value(all).unwrap())
}
