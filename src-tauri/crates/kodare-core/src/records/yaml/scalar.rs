//! A string is written plain only when every YAML reader, 1.1 ones too, takes it back as that same
//! string; otherwise double-quoted on one line.

use std::fmt::Write as _;

use super::{resolve_plain, Value};

/// As a block-context value.
pub(crate) fn scalar(s: &str) -> String {
    if plain_ok(s, false) {
        s.to_string()
    } else {
        double_quoted(s)
    }
}

/// As an item of a flow sequence (`[a, b]`).
pub(crate) fn flow_scalar(s: &str) -> String {
    if plain_ok(s, true) {
        s.to_string()
    } else {
        double_quoted(s)
    }
}

/// Whether a YAML 1.2 or 1.1 reader takes plain `s` back as that string. Conservative: anything
/// doubtful is quoted.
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

/// What a YAML 1.1 reader takes for something else: its booleans, the merge and value keys, and
/// number forms (`1_000`, `1:20`, `0b101`, `0x…`).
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

/// On one line: line breaks and other controls as escapes.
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
