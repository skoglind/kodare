//! Application error type shared by all commands.
//!
//! Serialized to the frontend as `{ "kind": "...", "message": "..." }` so the UI can branch on `kind`
//! and show `message` to the user, as the reason in "Could not <action>: <reason>" (AC-M4-13). Kinds that carry a path
//! word it ("src/a.rs does not exist"); kinds that carry a sentence show it as is (T-M4-07: no "invalid data:" or
//! "I/O error:" prefixes in front of sentences).

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0} does not exist")]
    NotFound(String),
    #[error("{0} is not a folder")]
    NotADirectory(String),
    #[error("the project is no longer open")]
    UnknownProject,
    #[error("the terminal session has ended")]
    UnknownSession,
    #[error("{0}")]
    NotWritable(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Io(String),
    /// Something is temporarily unavailable (the clipboard owner does not answer, a terminal is not reading input);
    /// shown as is, without an "I/O error" prefix (F-M2-Q-05).
    #[error("{0}")]
    Unavailable(String),
    /// A path leaves the project root (`..`, absolute, a link pointing outside) (REQ-SEC-02).
    #[error("{0} is outside the project")]
    OutsideRoot(String),
    /// Not a usable file name (empty, `.`, `..`, `/` or NUL) (AC-M3-03).
    #[error("\"{0}\" is not a valid file name")]
    InvalidName(String),
    #[error("{0} already exists")]
    AlreadyExists(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("{0} is a binary file")]
    Binary(String),
    /// A file changed on disk since it was read: the write was refused and the file left as it is (AC-M9-03).
    #[error("{0}")]
    Changed(String),
    /// The backup before a save could not be made: nothing was written. The user may save once without one, after
    /// confirming (J15, D-144).
    #[error("{0}")]
    BackupFailed(String),
    /// The terminal gate refused a start (T-INV-11): Kodare does not know the folder and the project is not trusted.
    /// The user answers the gate in the main window's terminal panes (TASK-000117: the Documents window offers to go
    /// there).
    #[error("{0}")]
    Gated(String),
}

/// Every `kind` the frontend can receive; exported in the IPC contract sample so the TypeScript list must match
/// (F-M2-A-07).
pub const KINDS: &[&str] = &[
    "NotFound",
    "NotADirectory",
    "UnknownProject",
    "UnknownSession",
    "NotWritable",
    "Invalid",
    "Io",
    "Unavailable",
    "OutsideRoot",
    "InvalidName",
    "AlreadyExists",
    "TooLarge",
    "Binary",
    "Changed",
    "BackupFailed",
    "Gated",
];

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Io(e.to_string())
    }
}

impl AppError {
    /// I/O error with the path it concerns, for messages the user can act on.
    pub fn io_at(path: &std::path::Path, e: std::io::Error) -> Self {
        AppError::Io(format!("{}: {e}", path.display()))
    }

    pub fn kind(&self) -> &'static str {
        match self {
            AppError::NotFound(_) => "NotFound",
            AppError::NotADirectory(_) => "NotADirectory",
            AppError::UnknownProject => "UnknownProject",
            AppError::UnknownSession => "UnknownSession",
            AppError::NotWritable(_) => "NotWritable",
            AppError::Invalid(_) => "Invalid",
            AppError::Io(_) => "Io",
            AppError::Unavailable(_) => "Unavailable",
            AppError::OutsideRoot(_) => "OutsideRoot",
            AppError::InvalidName(_) => "InvalidName",
            AppError::AlreadyExists(_) => "AlreadyExists",
            AppError::TooLarge(_) => "TooLarge",
            AppError::Binary(_) => "Binary",
            AppError::Changed(_) => "Changed",
            AppError::BackupFailed(_) => "BackupFailed",
            AppError::Gated(_) => "Gated",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_kind_and_message() {
        let json = serde_json::to_value(AppError::NotFound("/x".into())).unwrap();
        assert_eq!(json["kind"], "NotFound");
        assert_eq!(json["message"], "/x does not exist");
    }

    #[test]
    fn every_kind_is_listed_and_unavailable_has_no_prefix() {
        let all = [
            AppError::NotFound(String::new()),
            AppError::NotADirectory(String::new()),
            AppError::UnknownProject,
            AppError::UnknownSession,
            AppError::NotWritable(String::new()),
            AppError::Invalid(String::new()),
            AppError::Io(String::new()),
            AppError::Unavailable(String::new()),
            AppError::OutsideRoot(String::new()),
            AppError::InvalidName(String::new()),
            AppError::AlreadyExists(String::new()),
            AppError::TooLarge(String::new()),
            AppError::Binary(String::new()),
            AppError::Changed(String::new()),
            AppError::BackupFailed(String::new()),
            AppError::Gated(String::new()),
        ];
        let kinds: Vec<&str> = all.iter().map(AppError::kind).collect();
        assert_eq!(kinds, KINDS);
        assert_eq!(
            AppError::Unavailable("the clipboard did not answer in time".into()).to_string(),
            "the clipboard did not answer in time"
        );
    }

    // T-M4-07: the message is the reason in "Could not <action>: <reason>": paths are worded, sentences shown as they
    // are, without "invalid data:" or "I/O error:" in front.
    #[test]
    fn messages_read_as_reasons() {
        let cases = [
            (
                AppError::NotFound("src/a.rs".into()),
                "src/a.rs does not exist",
            ),
            (
                AppError::NotADirectory("a.txt".into()),
                "a.txt is not a folder",
            ),
            (
                AppError::AlreadyExists("b.txt".into()),
                "b.txt already exists",
            ),
            (
                AppError::OutsideRoot("../x".into()),
                "../x is outside the project",
            ),
            (
                AppError::Invalid("the search needs a character".into()),
                "the search needs a character",
            ),
            (
                AppError::Io("a.txt: Permission denied".into()),
                "a.txt: Permission denied",
            ),
            (AppError::NotWritable("x: read-only".into()), "x: read-only"),
            (AppError::UnknownProject, "the project is no longer open"),
        ];
        for (error, message) in cases {
            assert_eq!(error.to_string(), message);
        }
    }
}
