//! The initialization status file (REQ-INIT-06, AC-M8-14 / -15, J9, D-131; TASK-000073):
//! `<records>/init-status.json` beside the AI workspace's owner record — `<aiws>/.kodare/`, or the Kodare layout's
//! `.kodare/` itself ([`crate::project::registry::records_dir`]).
//!
//! - **Schema v1** ([`StatusFile`]): `{ "version": 1, "state": "running" | "waiting" | "completed" | "failed",
//!   "updatedAt": "<RFC 3339 UTC>", "by": "kodare" | "cli", "note": "…" (optional, one line, ≤ 500) }`. Unknown fields
//!   are refused.
//! - **Written only here**: by Kodare when it delivers the prompt (`running`, `by: kodare`) and by `kodare-task init`
//!   (`waiting`, `completed`, `failed`, `running`; `by: cli`), atomically, never through a link; the CLI only replaces
//!   a file Kodare created (it creates nothing outside `tasks/`).
//! - **Read untrusted** ([`read`]): missing → none; a link, a file over [`MAX_BYTES`], invalid JSON, another version,
//!   an unknown field or value → [`Read::Unknown`] — never `completed`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{read_bounded, Source};
use crate::project::registry::records_dir;

pub const FILE: &str = "init-status.json";
pub const VERSION: u32 = 1;
/// The largest status file read; a real one is about 150 bytes.
pub const MAX_BYTES: u64 = 4096;
/// The longest note.
pub const MAX_NOTE: usize = 500;

/// A state written into the file.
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

/// Who wrote the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Writer {
    Kodare,
    Cli,
}

/// The file, schema v1.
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

/// What [`read`] found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Read {
    /// No file: never delivered.
    None,
    Valid {
        file: StatusFile,
    },
    /// The file cannot be used: why (shown; the status is `unknown`).
    Unknown {
        reason: String,
    },
}

/// `init-status.json` of the AI workspace at `aiws`.
pub fn path(aiws: &Path) -> PathBuf {
    records_dir(aiws).join(FILE)
}

/// Why `note` cannot be written, if it cannot.
pub fn note_problem(note: &str) -> Option<String> {
    if note.chars().count() > MAX_NOTE {
        Some(format!("the note must be at most {MAX_NOTE} characters"))
    } else if note.chars().any(char::is_control) {
        Some("the note must be one line without control characters".into())
    } else {
        None
    }
}

/// Parses the file's bytes (schema v1); `Err` is why it cannot be used.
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

/// The status file of the AI workspace at `aiws`, read untrusted (bounded, no link followed).
pub fn read(aiws: &Path) -> Read {
    let path = path(aiws);
    match read_bounded(&path, Source::Project, MAX_BYTES) {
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

/// Writes `state` into the AI workspace at `aiws` (its records folder must exist), atomically, now.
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
        updated_at: crate::decisions::status::rfc3339_utc(std::time::SystemTime::now()),
        by,
        note: note.filter(|n| !n.is_empty()).map(str::to_owned),
    };
    let mut bytes = serde_json::to_vec_pretty(&file).map_err(|e| AppError::Io(e.to_string()))?;
    bytes.push(b'\n');
    crate::persist::atomic_write(&dir.join(FILE), &bytes)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_reads_back_and_refuses_what_is_not_the_schema() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = tmp.path().join("workspace");
        std::fs::create_dir(&aiws).unwrap();
        assert_eq!(read(&aiws), Read::None);
        // Nothing is created: the records folder must be there.
        assert!(write(&aiws, State::Running, Writer::Kodare, None).is_err());
        std::fs::create_dir(aiws.join(".kodare")).unwrap();
        let written = write(&aiws, State::Running, Writer::Kodare, Some("started")).unwrap();
        assert_eq!(read(&aiws), Read::Valid { file: written });
        assert!(write(&aiws, State::Failed, Writer::Cli, Some("a\nb")).is_err());
        for bad in [
            "{",
            r#"{"version":2,"state":"completed","updatedAt":"t","by":"cli"}"#,
            r#"{"version":1,"state":"done","updatedAt":"t","by":"cli"}"#,
            r#"{"version":1,"state":"completed","updatedAt":"t","by":"claude"}"#,
            r#"{"version":1,"state":"completed","updatedAt":"t","by":"cli","extra":1}"#,
        ] {
            std::fs::write(path(&aiws), bad).unwrap();
            assert!(matches!(read(&aiws), Read::Unknown { .. }), "{bad}");
        }
        std::fs::write(path(&aiws), "x".repeat(MAX_BYTES as usize + 1)).unwrap();
        assert!(matches!(read(&aiws), Read::Unknown { .. }));
        // The Kodare layout: in `.kodare/` itself.
        let kodare = tmp.path().join("p/.kodare");
        std::fs::create_dir_all(&kodare).unwrap();
        std::fs::write(kodare.join("project.json"), "{}").unwrap();
        write(&kodare, State::Completed, Writer::Cli, None).unwrap();
        assert!(kodare.join(FILE).is_file());
    }
}
