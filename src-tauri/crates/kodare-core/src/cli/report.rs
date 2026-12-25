//! What the CLIs print: the files' text is untrusted, so nothing hidden in it reaches the terminal raw, nor a Claude Code
//! that reads it unseen.

use crate::records::check::Problem;
use crate::text::marked;

/// Done, nothing wrong.
pub const OK: u8 = 0;
/// Invalid files or an invalid draft, or the command refused.
pub const PROBLEMS: u8 = 1;
/// A usage error, or no folder found.
pub const USAGE: u8 = 2;

/// Every hidden character as an escape (`\u{9b}`), with the control characters but newline and tab.
pub fn printable(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (c, hidden) in marked(text) {
        if hidden {
            out.extend(c.escape_default());
        } else {
            out.push(c);
        }
    }
    out
}

/// With the hidden characters as `\uXXXX` escapes: serde_json leaves them raw inside strings.
pub fn json_text(value: &serde_json::Value) -> String {
    let json = serde_json::to_string_pretty(value).unwrap_or_default();
    let mut out = String::with_capacity(json.len());
    for (c, hidden) in marked(&json) {
        if hidden {
            for unit in c.encode_utf16(&mut [0; 2]) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// `file:line:col: code: path: message`; without a position when there is none, without a path for
/// the whole file.
pub fn problem_line(file: &str, p: &Problem) -> String {
    let mut out = file.to_owned();
    if let (Some(line), Some(column)) = (p.line, p.column) {
        out.push_str(&format!(":{line}:{column}"));
    }
    out.push_str(&format!(": {}: ", p.code));
    if !p.path.is_empty() {
        out.push_str(&p.path);
        out.push_str(": ");
    }
    out.push_str(&p.message);
    printable(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_terminal_acts_on_or_hides_is_escaped_and_the_json_stays_the_same() {
        assert_eq!(
            printable("a\u{1b}[31mb\u{9b}c\td\n"),
            "a\\u{1b}[31mb\\u{9b}c\td\n"
        );
        assert_eq!(printable("x\u{202e}y\u{e0072}"), "x\\u{202e}y\\u{e0072}");
        let v = serde_json::json!({ "t": "a\u{9b}b\u{7f}x\u{202e}y\u{e0072}" });
        let text = json_text(&v);
        assert!(
            text.contains(r"a\u009bb\u007fx\u202ey\udb40\udc72"),
            "{text}"
        );
        assert_eq!(serde_json::from_str::<serde_json::Value>(&text).unwrap(), v);
    }
}
