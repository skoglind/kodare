//! The error of every command, sent to the frontend as `{ "kind", "message" }`. The message is the
//! reason in "Could not <action>: <reason>", so sentences are shown as they are, without a prefix
//! such as "I/O error:".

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
    /// Temporarily unavailable: the clipboard owner does not answer, a terminal is not reading
    /// input.
    #[error("{0}")]
    Unavailable(String),
    /// `..`, an absolute path or a link pointing outside.
    #[error("{0} is outside the project")]
    OutsideRoot(String),
    /// Empty, `.`, `..`, or with `/` or NUL.
    #[error("\"{0}\" is not a valid file name")]
    InvalidName(String),
    #[error("{0} already exists")]
    AlreadyExists(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("{0} is a binary file")]
    Binary(String),
    /// Changed on disk since it was read; left as it is.
    #[error("{0}")]
    Changed(String),
    /// Nothing was written; the user may confirm one save without a backup.
    #[error("{0}")]
    BackupFailed(String),
    /// The terminal gate refused a start: Kodare does not know the folder and the project is not
    /// trusted.
    #[error("{0}")]
    Gated(String),
}

/// Exported in the IPC contract sample, so the TypeScript list must match.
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
    /// From what [`Serialize`] made of it, in another process. A kind that is not known here is [`AppError::Unavailable`].
    pub fn read_back(kind: &str, message: &str) -> Self {
        let text = || message.to_owned();
        // Without what the message adds.
        let inner = |before: &str, after: &str| {
            let rest = message.strip_prefix(before);
            rest.and_then(|m| m.strip_suffix(after))
                .unwrap_or(message)
                .to_owned()
        };
        match kind {
            "NotFound" => AppError::NotFound(inner("", " does not exist")),
            "NotADirectory" => AppError::NotADirectory(inner("", " is not a folder")),
            "UnknownProject" => AppError::UnknownProject,
            "UnknownSession" => AppError::UnknownSession,
            "NotWritable" => AppError::NotWritable(text()),
            "Invalid" => AppError::Invalid(text()),
            "Io" => AppError::Io(text()),
            "OutsideRoot" => AppError::OutsideRoot(inner("", " is outside the project")),
            "InvalidName" => AppError::InvalidName(inner("\"", "\" is not a valid file name")),
            "AlreadyExists" => AppError::AlreadyExists(inner("", " already exists")),
            "TooLarge" => AppError::TooLarge(text()),
            "Binary" => AppError::Binary(inner("", " is a binary file")),
            "Changed" => AppError::Changed(text()),
            "BackupFailed" => AppError::BackupFailed(text()),
            "Gated" => AppError::Gated(text()),
            _ => AppError::Unavailable(text()),
        }
    }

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
