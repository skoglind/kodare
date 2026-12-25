//! The writer of the files Kodare creates in `decisions/`: deterministic bytes to hash.

use std::fmt::Write as _;

use super::answer::{Answer, QuestionAnswer};
use super::model::{Closure, ClosureStatus, UsedMark};
use crate::records::yaml::{flow_scalar, scalar};

pub fn emit_answer(a: &Answer) -> String {
    let mut out = String::new();
    let mut field = |key: &str, value: &str| {
        let _ = writeln!(out, "{key}: {value}");
    };
    field("schema_version", &a.schema_version.to_string());
    field("decision_id", &scalar(&a.decision_id));
    field("decision_sha256", &scalar(&a.decision_sha256));
    field("answered_at", &scalar(&a.answered_at));
    field("answer_version", &a.answer_version.to_string());
    if let Some(h) = &a.replaces_sha256 {
        field("replaces_sha256", &scalar(h));
    }
    field("answered_by", a.answered_by.as_str());
    if let Some(h) = &a.proposal_sha256 {
        field("proposal_sha256", &scalar(h));
    }
    if let Some(s) = a.countdown_seconds {
        field("countdown_seconds", &s.to_string());
    }
    if a.answers.is_empty() {
        out.push_str("answers: []\n");
    } else {
        out.push_str("answers:\n");
        for qa in &a.answers {
            question_answer(&mut out, qa);
        }
    }
    if let Some(note) = &a.note {
        let _ = writeln!(out, "note: {}", scalar(note));
    }
    if let Some(said) = &a.x_said_in_chat {
        let _ = writeln!(out, "x_said_in_chat: {}", scalar(said));
    }
    out
}

/// A multi-line `reason` is double-quoted on one line with escapes.
pub fn emit_closure(c: &Closure) -> String {
    let mut out = String::new();
    let mut field = |key: &str, value: &str| {
        let _ = writeln!(out, "{key}: {value}");
    };
    field("schema_version", &c.schema_version.to_string());
    field("decision_id", &scalar(&c.decision_id));
    field("decision_sha256", &scalar(&c.decision_sha256));
    field("closed_at", &scalar(&c.closed_at));
    field(
        "status",
        match c.status {
            ClosureStatus::Withdrawn => "withdrawn",
            ClosureStatus::Superseded => "superseded",
        },
    );
    if let Some(by) = &c.superseded_by {
        field("superseded_by", &scalar(by));
    }
    if let Some(reason) = &c.reason {
        field("reason", &scalar(reason));
    }
    out
}

pub fn emit_used(u: &UsedMark) -> String {
    let mut out = String::new();
    let mut field = |key: &str, value: &str| {
        let _ = writeln!(out, "{key}: {value}");
    };
    field("schema_version", &u.schema_version.to_string());
    field("decision_id", &scalar(&u.decision_id));
    field("decision_sha256", &scalar(&u.decision_sha256));
    field("answer_sha256", &scalar(&u.answer_sha256));
    field("used_at", &scalar(&u.used_at));
    if let Some(note) = &u.note {
        field("note", &scalar(note));
    }
    out
}

fn question_answer(out: &mut String, qa: &QuestionAnswer) {
    let _ = writeln!(out, "  - question_id: {}", scalar(&qa.question_id));
    if let Some(ids) = &qa.option_ids {
        let items: Vec<String> = ids.iter().map(|id| flow_scalar(id)).collect();
        let _ = writeln!(out, "    option_ids: [{}]", items.join(", "));
    }
    for (key, value) in [
        ("other_text", &qa.other_text),
        ("text", &qa.text),
        ("comment", &qa.comment),
    ] {
        if let Some(v) = value {
            let _ = writeln!(out, "    {key}: {}", scalar(v));
        }
    }
}
