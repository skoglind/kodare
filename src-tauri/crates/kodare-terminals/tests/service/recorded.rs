//! The messages of each version of the protocol, as they were sent: what an older Kodare says is still understood, and what
//! a later one adds is passed over. A recording is never changed; a new version gets a file of its own.

use kodare_terminals::service::messages::{Asked, Hello, Said, OLDEST, PROTOCOL};
use serde_json::{json, Value};

const RECORDED: &[(u32, &str)] = &[
    (2, include_str!("../recorded/protocol-2.json")),
    (3, include_str!("../recorded/protocol-3.json")),
];

fn recording(text: &str) -> (Hello, Vec<Value>, Vec<Value>) {
    let all: Value = serde_json::from_str(text).unwrap();
    let list = |name: &str| all[name].as_array().unwrap().clone();
    let hello = serde_json::from_value(all["hello"].clone()).unwrap();
    (hello, list("window"), list("service"))
}

fn asked(message: &Value) -> Asked {
    Asked::read(message.to_string().as_bytes()).unwrap_or_else(|e| panic!("{message}: {e:?}"))
}

fn said(message: &Value) -> Said {
    let said = serde_json::from_value(message.clone());
    let said = said.unwrap_or_else(|e| panic!("{message}: {e}"));
    assert_ne!(said, Said::Unknown, "{message}");
    said
}

/// Every object with something more in it. Not the agents' model and effort: a misspelt one there is refused, so adding to
/// them needs a new version.
fn later(message: &Value) -> Value {
    match message {
        Value::Object(fields) => {
            let mut more: serde_json::Map<_, _> = fields
                .iter()
                .map(|(name, value)| {
                    let strict = name == "agents" && value.get("model").is_some();
                    // A map of ids, not of names.
                    let ids = ["running", "stopped", "reserved", "told"].contains(&name.as_str());
                    let value = if strict || ids {
                        value.clone()
                    } else {
                        later(value)
                    };
                    (name.clone(), value)
                })
                .collect();
            more.insert("fromALaterVersion".into(), json!([{ "x": 1 }]));
            Value::Object(more)
        }
        Value::Array(all) => all.iter().map(later).collect(),
        other => other.clone(),
    }
}

/// An answer is one name and its content: nothing beside it.
fn later_said(message: &Value) -> Value {
    let mut more = later(message);
    if let Some(answer) = more.get_mut("answer").and_then(Value::as_object_mut) {
        answer.remove("fromALaterVersion");
    }
    more
}

#[test]
fn every_version_that_is_spoken_has_its_recording() {
    let versions: Vec<u32> = RECORDED.iter().map(|(version, _)| *version).collect();
    assert_eq!(versions, (OLDEST..=PROTOCOL).collect::<Vec<_>>());
    for (version, text) in RECORDED {
        assert_eq!(recording(text).0.protocol, *version);
    }
}

#[test]
fn what_an_older_kodare_says_is_understood() {
    for (_, text) in RECORDED {
        let (hello, window, service) = recording(text);
        assert!(Hello::ours("x").common(&hello).is_some());
        window.iter().for_each(|m| drop(asked(m)));
        service.iter().for_each(|m| drop(said(m)));
    }
}

#[test]
fn what_a_later_kodare_adds_is_passed_over() {
    for (_, text) in RECORDED {
        let (_, window, service) = recording(text);
        for m in &window {
            assert_eq!(asked(&later(m)), asked(m));
        }
        for m in &service {
            assert_eq!(said(&later_said(m)), said(m));
        }
    }
}

/// This version's: a changed message needs a new version.
#[test]
fn the_messages_are_still_those_of_this_version() {
    let (_, window, service) = recording(RECORDED.last().unwrap().1);
    for m in &window {
        assert_eq!(&serde_json::to_value(asked(m)).unwrap(), m);
    }
    for m in &service {
        assert_eq!(&serde_json::to_value(said(m)).unwrap(), m);
    }
}
