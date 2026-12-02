//! Output for a terminal (`kodare-decision`'s rules, SEC-17): task text is untrusted, so no control character reaches
//! the terminal raw; problems as `file:line:col: code: path: message`; the exit codes.

use kodare_core::decisions::validate::Problem;

/// 0: done, nothing wrong.
pub const OK: u8 = 0;
/// 1: problems found (invalid files, an invalid draft) or the command refused (a status rule, WIP 1, the gate, …).
pub const PROBLEMS: u8 = 1;
/// 2: a usage error (unknown command or option, a missing argument, no tasks folder found).
pub const USAGE: u8 = 2;

/// `text` with every control character but newline and tab — C0, DEL, C1 (8-bit CSI U+009B, OSC U+009D, …) — as an
/// escape (`\u{9b}`).
pub fn printable(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_control() && c != '\n' && c != '\t' {
            out.extend(c.escape_default());
        } else {
            out.push(c);
        }
    }
    out
}

/// Pretty JSON with DEL and C1 controls (which serde_json leaves raw inside strings) as `\u00XX` escapes.
pub fn json_text(value: &serde_json::Value) -> String {
    let json = serde_json::to_string_pretty(value).unwrap_or_default();
    let mut out = String::with_capacity(json.len());
    for c in json.chars() {
        if c.is_control() && c != '\n' {
            out.push_str(&format!("\\u{:04x}", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    out
}

/// Prints `kodare-task: <why>` on stderr and answers [`PROBLEMS`].
pub fn refuse(why: &str) -> u8 {
    eprintln!("kodare-task: {}", printable(why));
    PROBLEMS
}

/// One problem of `file`: `file:line:col: code: path: message`.
pub fn problem_line(file: &str, p: &Problem) -> String {
    let mut out = file.to_owned();
    if let (Some(line), Some(column)) = (p.line, p.column) {
        out.push_str(&format!(":{line}:{column}"));
    }
    out.push_str(&format!(": {}: ", p.code.as_str()));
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
    fn controls_are_escaped() {
        assert_eq!(
            printable("a\u{1b}[31mb\u{9b}c\td\n"),
            "a\\u{1b}[31mb\\u{9b}c\td\n"
        );
        let v = serde_json::json!({ "t": "a\u{9b}b\u{7f}" });
        let text = json_text(&v);
        assert!(text.contains("a\\u009bb\\u007f"), "{text}");
        assert!(!text.chars().any(|c| c == '\u{9b}' || c == '\u{7f}'));
    }
}
