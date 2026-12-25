//! `init-status.json` beside the AI workspace's owner record: how far its initialization came.
//! Written atomically and never through a link by Kodare when it delivers the prompt, and by
//! `kodare-task init`, which only replaces a file Kodare created. Read untrusted: what cannot be
//! used is [`Read::Unknown`], never `completed`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::files::{self, Links};
use crate::project::registry::records_dir;

pub const FILE: &str = "init-status.json";
pub const VERSION: u32 = 1;
/// A real one is about 150 bytes.
pub const MAX_BYTES: u64 = 4096;
pub const MAX_NOTE: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Running,
    Waiting,
    Completed,
    Failed,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Running => "running",
            State::Waiting => "waiting",
            State::Completed => "completed",
            State::Failed => "failed",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "running" => Some(State::Running),
            "waiting" => Some(State::Waiting),
            "completed" => Some(State::Completed),
            "failed" => Some(State::Failed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Writer {
    Kodare,
    Cli,
}

/// Schema v1.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusFile {
    pub version: u32,
    pub state: State,
    pub updated_at: String,
    pub by: Writer,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// See [`read`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Read {
    /// No file: never delivered.
    None,
    Valid {
        file: StatusFile,
    },
    /// Shown with its reason.
    Unknown {
        reason: String,
    },
}

pub fn path(aiws: &Path) -> PathBuf {
    records_dir(aiws).join(FILE)
}

pub fn note_problem(note: &str) -> Option<String> {
    if note.chars().count() > MAX_NOTE {
        Some(format!("the note must be at most {MAX_NOTE} characters"))
    } else if note.chars().any(char::is_control) {
        Some("the note must be one line without control characters".into())
    } else {
        None
    }
}

/// `Err`: why it cannot be used.
pub fn parse(bytes: &[u8]) -> Result<StatusFile, String> {
    let file: StatusFile = serde_json::from_slice(bytes)
        .map_err(|e| format!("it is not a valid status file ({e})"))?;
    if file.version != VERSION {
        return Err(format!(
            "its schema version {} is not {VERSION}",
            file.version
        ));
    }
    if let Some(problem) = file.note.as_deref().and_then(note_problem) {
        return Err(problem);
    }
    if file.updated_at.len() > 64 || file.updated_at.chars().any(char::is_control) {
        return Err("its updatedAt is not a time".into());
    }
    Ok(file)
}

/// Untrusted: bounded, and the file itself is no link.
pub fn read(aiws: &Path) -> Read {
    let path = path(aiws);
    match files::read(&path, Links::Refuse, MAX_BYTES) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Read::None,
        Err(e) => Read::Unknown {
            reason: format!("{} cannot be read: {e}", path.display()),
        },
        Ok(bytes) => match parse(&bytes) {
            Ok(file) => Read::Valid { file },
            Err(reason) => Read::Unknown { reason },
        },
    }
}

/// The AI workspace's records folder must exist.
pub fn write(aiws: &Path, state: State, by: Writer, note: Option<&str>) -> AppResult<StatusFile> {
    if let Some(problem) = note.and_then(note_problem) {
        return Err(AppError::Invalid(problem));
    }
    let dir = records_dir(aiws);
    if !std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return Err(AppError::NotFound(dir.display().to_string()));
    }
    let file = StatusFile {
        version: VERSION,
        state,
        updated_at: crate::time::rfc3339_utc(std::time::SystemTime::now()),
        by,
        note: note.filter(|n| !n.is_empty()).map(str::to_owned),
    };
    let mut bytes = serde_json::to_vec_pretty(&file).map_err(|e| AppError::Io(e.to_string()))?;
    bytes.push(b'\n');
    crate::persist::atomic_write(&dir.join(FILE), &bytes)?;
    Ok(file)
}
