//! The answer writer (decision protocol §5.1 / §5.2, §12): a fixed key order, two-space block indentation, flow
//! lists for `option_ids`, LF line ends and one final newline — deterministic bytes to hash (T-M6-04). A string is
//! written plain only when every YAML reader takes it back as that same string (YAML 1.2 core schema, and YAML 1.1's
//! `yes`/`no`/`on`/`off` and number forms for older readers); otherwise double-quoted, on one line, with escapes.
//! The worked example of §9 comes out byte for byte (tests/yaml.rs).

use std::fmt::Write as _;

use super::{resolve_plain, Value};
use crate::decisions::answer::{Answer, QuestionAnswer};
use crate::decisions::model::{Closure, ClosureStatus, UsedMark};

/// The bytes of an answer file.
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
    out
}

/// The bytes of a closure file (§6), as `kodare-decision withdraw` / `supersede` write it: the §6 key order, the same
/// quoting as an answer, a multi-line `reason` double-quoted on one line with escapes.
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

/// The bytes of a used mark (§6a, T-INV-50), as `kodare-decision used` writes it: the §6a key order, the same quoting
/// as an answer.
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

/// A string as a block-context value.
pub(crate) fn scalar(s: &str) -> String {
    if plain_ok(s, false) {
        s.to_string()
    } else {
        double_quoted(s)
    }
}

/// A string as an item of a flow sequence (`[a, b]`).
pub(crate) fn flow_scalar(s: &str) -> String {
    if plain_ok(s, true) {
        s.to_string()
    } else {
        double_quoted(s)
    }
}

/// Whether `s` written plain (after `key: ` on one line, or inside `[...]` when `flow`) reads back as the string `s`
/// for YAML 1.2 and 1.1 readers. Conservative: anything doubtful is quoted.
fn plain_ok(s: &str, flow: bool) -> bool {
    let (Some(first), Some(last)) = (s.chars().next(), s.chars().last()) else {
        return false;
    };
    if "-?:,[]{}#&*!|>'\"%@`".contains(first) || first.is_whitespace() || last.is_whitespace() {
        return false;
    }
    if last == ':' || s.contains(": ") || s.contains(" #") {
        return false;
    }
    if s.chars().any(|c| {
        c.is_control()
            || matches!(c, '\u{2028}' | '\u{2029}' | '\u{FEFF}')
            || (flow && ",[]{}:#".contains(c))
    }) {
        return false;
    }
    if !matches!(resolve_plain(s), Ok(Value::Str(_))) {
        return false;
    }
    !yaml11_special(s)
}

/// Plain scalars a YAML 1.1 reader takes for something other than this string: its booleans, the merge and value
/// keys, and number forms (`1_000`, `1:20`, `0b101`, `0x…`).
fn yaml11_special(s: &str) -> bool {
    if matches!(
        s,
        "y" | "Y"
            | "yes"
            | "Yes"
            | "YES"
            | "n"
            | "N"
            | "no"
            | "No"
            | "NO"
            | "on"
            | "On"
            | "ON"
            | "off"
            | "Off"
            | "OFF"
            | "<<"
            | "="
    ) {
        return true;
    }
    let unsigned = s.strip_prefix(['-', '+']).unwrap_or(s);
    let numberish = unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && unsigned
            .chars()
            .all(|c| c.is_ascii_digit() || "_:.+-eE".contains(c));
    numberish
        || unsigned.starts_with("0b")
        || unsigned.starts_with("0x")
        || unsigned.starts_with("0o")
}

/// A YAML double-quoted scalar on one line: `\` and `"` escaped, line breaks and other controls as escapes.
fn double_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{85}' => out.push_str("\\N"),
            '\u{2028}' => out.push_str("\\L"),
            '\u{2029}' => out.push_str("\\P"),
            c if (c as u32) < 0x100 && c.is_control() => {
                let _ = write!(out, "\\x{:02X}", c as u32);
            }
            '\u{FEFF}' => out.push_str("\\uFEFF"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_are_quoted_only_when_needed() {
        for s in [
            "user",
            "DEC-000012",
            "2026-11-28T15:20:41+01:00",
            "report-{title}-{date}",
            "Clipboard only for small reports.",
            "CSV cannot hold the nested totals; I had missed that.",
            "a:b",
            "x#y",
            "say \"hi\" \\o/",
        ] {
            assert_eq!(scalar(s), s, "{s:?}");
        }
        for (s, want) in [
            ("yes", "\"yes\""),
            ("No", "\"No\""),
            ("off", "\"off\""),
            ("", "\"\""),
            ("~", "\"~\""),
            ("null", "\"null\""),
            ("true", "\"true\""),
            ("12", "\"12\""),
            ("1e5", "\"1e5\""),
            ("1_000", "\"1_000\""),
            ("1:20", "\"1:20\""),
            ("0x1F", "\"0x1F\""),
            ("0b101", "\"0b101\""),
            ("- item", "\"- item\""),
            ("key: value", "\"key: value\""),
            ("a #comment", "\"a #comment\""),
            (" lead", "\" lead\""),
            ("trail ", "\"trail \""),
            ("ends:", "\"ends:\""),
            ("&anchor", "\"&anchor\""),
            ("*alias", "\"*alias\""),
            ("!tag", "\"!tag\""),
            ("two\nlines", "\"two\\nlines\""),
            ("tab\there", "\"tab\\there\""),
            ("\"hi\" \\o/", "\"\\\"hi\\\" \\\\o/\""),
            ("bell\u{7}", "\"bell\\x07\""),
            ("nel\u{85}", "\"nel\\N\""),
            ("bom\u{FEFF}", "\"bom\\uFEFF\""),
        ] {
            assert_eq!(scalar(s), want, "{s:?}");
        }
        assert_eq!(flow_scalar("csv"), "csv");
        assert_eq!(flow_scalar("yes"), "\"yes\"");
        assert_eq!(flow_scalar("a,b"), "\"a,b\"");
        assert_eq!(flow_scalar("a:b"), "\"a:b\"");
        assert_eq!(flow_scalar("a]"), "\"a]\"");
    }
}
