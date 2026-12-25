//! Problems as text, and the exit codes.

pub use kodare_core::cli::report::{json_text, printable, problem_line, OK, PROBLEMS};
use kodare_core::decisions::gate::Writable;
use kodare_core::decisions::status::{FileReason, FileState, FileStatus};
use kodare_core::records::check::Problem;
use kodare_core::records::create::CreateError;

/// `wait` only: not answered when `--timeout` ran out.
pub const TIMED_OUT: u8 = 3;

/// On stderr; answers [`PROBLEMS`].
pub fn refuse(why: &str) -> u8 {
    crate::PROGRAM.refuse(why)
}

/// Exclusively through the write gate, once `validated` holds. `noun` names the record in "the
/// closure would not be valid", `meanwhile` the event in "<id> was closed meanwhile", and `done`
/// starts the line printed with the file's path.
pub fn write_record<T>(
    w: &Writable,
    name: &str,
    bytes: &str,
    validated: Result<T, Vec<Problem>>,
    (id, noun, meanwhile): (&str, &str, &str),
    done: &str,
) -> u8 {
    if let Err(problems) = validated {
        let why = format!("the {noun} would not be valid; nothing was written");
        return crate::PROGRAM.refuse_file(name, &problems, &why);
    }
    match w.create(std::ffi::OsStr::new(name), bytes.as_bytes()) {
        Ok(()) => {
            println!(
                "{done} {}",
                printable(&w.path().join(name).display().to_string())
            );
            OK
        }
        Err(CreateError::Exists(_)) => refuse(&format!(
            "{id} was {meanwhile} meanwhile ({name} exists); nothing was written"
        )),
        Err(e) => refuse(&e.to_string()),
    }
}

/// As `code` and a sentence.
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

/// `invalid` or an orphan.
pub fn is_bad(f: &FileState) -> bool {
    matches!(f.status, FileStatus::Invalid | FileStatus::Orphan)
}

/// `shown` is the file's name in them.
pub fn file_lines(shown: &str, f: &FileState) -> Vec<String> {
    let mut out: Vec<String> = f.problems.iter().map(|p| problem_line(shown, p)).collect();
    for r in &f.reasons {
        let (code, text) = reason(*r);
        let detail = match (r, &f.detail) {
            (FileReason::Unreadable, Some(d)) => format!("{text} ({d})"),
            _ => text.to_owned(),
        };
        out.push(printable(&format!("{shown}: {code}: {detail}")));
    }
    if out.is_empty() && f.status == FileStatus::Orphan {
        out.push(printable(&format!(
            "{shown}: no_decision: there is no decision file for its ID"
        )));
    }
    if out.is_empty() {
        out.push(printable(&format!("{shown}: invalid")));
    }
    out
}
