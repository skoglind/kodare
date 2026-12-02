//! Problems as text (`file:line:col: code: path: message`) and the exit codes.

use std::process::ExitCode;

use kodare_core::decisions::status::{FileReason, FileState, FileStatus};
use kodare_core::decisions::validate::Problem;

/// 0: done, nothing wrong.
pub const OK: u8 = 0;
/// 1: problems found (invalid files, an invalid draft) or the command refused (the gate, a closed decision, …).
pub const PROBLEMS: u8 = 1;
/// 2: a usage error (unknown command or option, a missing argument, no decisions folder found).
pub const USAGE: u8 = 2;
/// 3: `wait` only — the decision was still not answered when `--timeout` ran out (T-DEC-07).
pub const TIMED_OUT: u8 = 3;

pub fn exit(code: u8) -> ExitCode {
    ExitCode::from(code)
}

/// `text` for a terminal (SEC-17): every control character but newline and tab — C0, DEL, C1 (8-bit CSI U+009B,
/// OSC U+009D, …) — as an escape (`\u{9b}`), so a decision file or a folder name cannot send the terminal a sequence.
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

/// Pretty JSON for a terminal (SEC-17): serde_json leaves DEL and C1 controls raw inside strings; they are written as
/// `\u00XX` escapes (the same JSON value; every such character is inside a string).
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

/// Prints `kodare-decision: <why>` on stderr and answers [`PROBLEMS`].
pub fn refuse(why: &str) -> u8 {
    eprintln!("kodare-decision: {}", printable(why));
    PROBLEMS
}

/// One problem of `file`: `file:line:col: code: path: message` (no position when there is none, no path for the whole
/// file).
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
    out
}

/// A file's reason beside its own problems, as `code` and a sentence.
pub fn reason(r: FileReason) -> (&'static str, &'static str) {
    match r {
        FileReason::NotRegular => ("not_regular", "not a regular file"),
        FileReason::Unreadable => ("unreadable", "the file cannot be read"),
        FileReason::NoDecision => ("no_decision", "there is no decision file for its ID"),
        FileReason::DecisionInvalid => (
            "decision_invalid",
            "its decision file is invalid, so it cannot be checked",
        ),
        FileReason::DecisionIncomplete => (
            "decision_incomplete",
            "its decision file is being written; check again",
        ),
        FileReason::DuplicateId => ("duplicate_id", "another decision file claims the same ID"),
        FileReason::Archived => (
            "archived",
            "its decision is in archive/; this file has no effect on it",
        ),
    }
}

/// Whether a file counts as a problem: `invalid` or an orphan.
pub fn is_bad(f: &FileState) -> bool {
    matches!(f.status, FileStatus::Invalid | FileStatus::Orphan)
}

/// Every line for one file's problems and reasons, `shown` as its name.
pub fn file_lines(shown: &str, f: &FileState) -> Vec<String> {
    let mut out: Vec<String> = f.problems.iter().map(|p| problem_line(shown, p)).collect();
    for r in &f.reasons {
        let (code, text) = reason(*r);
        let detail = match (r, &f.detail) {
            (FileReason::Unreadable, Some(d)) => format!("{text} ({d})"),
            _ => text.to_owned(),
        };
        out.push(format!("{shown}: {code}: {detail}"));
    }
    if out.is_empty() && f.status == FileStatus::Orphan {
        out.push(format!(
            "{shown}: no_decision: there is no decision file for its ID"
        ));
    }
    if out.is_empty() {
        out.push(format!("{shown}: invalid"));
    }
    out
}
