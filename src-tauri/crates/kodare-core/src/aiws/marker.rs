//! The AI workspace's owner record, `<aiws>/.kodare/owner.json`: which project uses the folder.
//! Untrusted: an unusable record is never rewritten silently, only by [`take_ownership`], the
//! user's own action. Same UUID at another root: the project moved. Another UUID at this root: this
//! project's own record from before its `project.json` was recreated, since one folder holds one
//! project.

use crate::sync::lock;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::resolve::State;
use super::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::files::{self, Links};
use crate::fs::guard::Access;
use crate::persist::{save_versioned, Versioned};
use crate::project::registry::{prepare_records_dir, records_dir};

pub const OWNER_FILE: &str = "owner.json";
pub const OWNER_VERSION: u32 = 1;
/// A real one is about 150 bytes.
pub const MAX_OWNER_BYTES: u64 = 16 * 1024;
/// In bytes (`PATH_MAX`).
const MAX_ROOT_BYTES: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerRecord {
    pub version: u32,
    pub project_id: uuid::Uuid,
    /// Canonical, when the record was last written.
    pub project_root: String,
}

impl Versioned for OwnerRecord {
    const VERSION: u32 = OWNER_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// By its owner record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Owner {
    #[serde(rename = "none")]
    Unowned,
    /// This project, at this root.
    #[serde(rename = "self")]
    Own,
    /// This project at another root: it moved or was copied. [`ensure`] updates the record.
    Moved {
        #[serde(skip)]
        previous_root: String,
    },
    /// Another project's UUID.
    #[serde(rename_all = "camelCase")]
    Other {
        project_id: uuid::Uuid,
        project_root: String,
        /// Its root's last name.
        name: String,
    },
    /// Left as it is until the user takes ownership.
    Unreadable { reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    /// None: not looked at (not confirmed, not usable, or the project folder itself).
    pub owner: Option<Owner>,
    /// A new record, or a moved project's new root.
    pub written: bool,
}

/// One read-modify-write of a record at a time.
static WRITE: Mutex<()> = Mutex::new(());

/// In `dir` itself for the Kodare layout's `.kodare/`.
pub fn owner_path(dir: &Path) -> PathBuf {
    records_dir(dir).join(OWNER_FILE)
}

/// Only when its state allows looking (`ok`, `notWritable`) and it neither is nor contains the
/// project folder.
fn looked_at<'a>(status: &'a AiwsStatus, root: &Path) -> Option<&'a Path> {
    let usable = matches!(status.state, State::Ok | State::NotWritable);
    (usable && !root.starts_with(&status.canonical)).then_some(status.canonical.as_path())
}

/// None: there is none; `Err`: why it cannot be used. Bounded, no link followed.
pub fn read_record(dir: &Path) -> Result<Option<OwnerRecord>, String> {
    let kodare = records_dir(dir);
    match std::fs::symlink_metadata(&kodare) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{} cannot be read ({e})", kodare.display())),
        Ok(m) if m.file_type().is_symlink() => {
            return Err(format!("{} is a symbolic link", kodare.display()))
        }
        Ok(m) if !m.is_dir() => return Err(format!("{} is not a folder", kodare.display())),
        Ok(_) => {}
    }
    let file = kodare.join(OWNER_FILE);
    let bytes = match files::read(&file, Links::Refuse, MAX_OWNER_BYTES) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{} could not be read: {e}", file.display())),
        Ok(bytes) => bytes,
    };
    parse(&bytes)
        .map(Some)
        .map_err(|why| format!("{} {why}", file.display()))
}

/// The version first, then the fields' types, then a usable `projectRoot`.
fn parse(bytes: &[u8]) -> Result<OwnerRecord, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| format!("is not valid JSON ({e})"))?;
    match value.get("version").and_then(|v| v.as_u64()) {
        None => return Err("has no version".into()),
        Some(v) if v != u64::from(OWNER_VERSION) => {
            return Err(format!(
                "has unsupported version {v} (expected {OWNER_VERSION})"
            ))
        }
        Some(_) => {}
    }
    let record: OwnerRecord = serde_json::from_value(value)
        .map_err(|e| format!("does not match the expected format ({e})"))?;
    let root = &record.project_root;
    if !Path::new(root).is_absolute()
        || root.len() > MAX_ROOT_BYTES
        || root.chars().any(char::is_control)
    {
        return Err("does not name an absolute project folder".into());
    }
    Ok(record)
}

fn classify(record: OwnerRecord, project_id: &uuid::Uuid, root: &str) -> Owner {
    if record.project_id != *project_id {
        let name = Path::new(&record.project_root)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| record.project_root.clone());
        Owner::Other {
            project_id: record.project_id,
            project_root: record.project_root,
            name,
        }
    } else if record.project_root == root {
        Owner::Own
    } else {
        Owner::Moved {
            previous_root: record.project_root,
        }
    }
}

fn root_str(root: &Path) -> AppResult<&str> {
    root.to_str()
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))
}

fn found(dir: &Path, project_id: &uuid::Uuid, root: &str) -> Owner {
    match read_record(dir) {
        Err(reason) => Owner::Unreadable { reason },
        Ok(None) => Owner::Unowned,
        Ok(Some(record)) => classify(record, project_id, root),
    }
}

/// Reads only. None when the folder is not looked at (see [`looked_at`]).
pub fn inspect(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> Option<Owner> {
    let dir = looked_at(status, root)?;
    let root = root.to_str()?;
    Some(found(dir, project_id, root))
}

fn write_record(dir: &Path, project_id: &uuid::Uuid, root: &str) -> AppResult<()> {
    prepare_records_dir(dir)?;
    save_versioned(
        &owner_path(dir),
        &OwnerRecord {
            version: OWNER_VERSION,
            project_id: *project_id,
            project_root: root.to_owned(),
        },
    )
}

/// Writes the record when the AI workspace is `ok` and has none, or has this project's with another
/// root. Another project's and an unusable one are left as they are.
pub fn ensure(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> AppResult<Outcome> {
    let Some(dir) = looked_at(status, root) else {
        return Ok(Outcome {
            owner: None,
            written: false,
        });
    };
    let root = root_str(root)?;
    let _guard = lock(&WRITE);
    let owner = found(dir, project_id, root);
    let write = status.state == State::Ok && matches!(owner, Owner::Unowned | Owner::Moved { .. });
    if write {
        status.still_there()?;
        write_record(dir, project_id, root)?;
    }
    let owner = match owner {
        Owner::Unowned if write => Owner::Own,
        owner => owner,
    };
    Ok(Outcome {
        owner: Some(owner),
        written: write,
    })
}

/// The user's explicit action: the record names this project, whatever it held before. A `.kodare`
/// that is a link or a file is refused.
pub fn take_ownership(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> AppResult<()> {
    status.usable(Access::Write)?;
    let Some(dir) = looked_at(status, root) else {
        return Err(AppError::Invalid(format!(
            "the AI workspace {} is or contains the project folder; it has no owner record",
            status.path
        )));
    };
    let root = root_str(root)?;
    let _guard = lock(&WRITE);
    if found(dir, project_id, root) == Owner::Own {
        return Ok(());
    }
    status.still_there()?;
    write_record(dir, project_id, root)
}

/// None when there is nothing to say.
pub fn notice(outcome: &Outcome, status: &AiwsStatus, root: &Path) -> Option<String> {
    let here = root.display();
    let path = &status.path;
    match outcome.owner.as_ref()? {
        Owner::Unowned | Owner::Own => None,
        Owner::Moved { previous_root } => {
            let configured = Path::new(&status.configured);
            let resolved = if configured.is_absolute() || status.configured.starts_with("~/") {
                format!("Its AI workspace has an absolute path and is the same folder: {path}.")
            } else {
                format!(
                    "Its AI workspace path is relative to the project, so it now resolves from the new location: \
                     {path}."
                )
            };
            let updated = if outcome.written {
                "Kodare noted the new place there."
            } else if status.state == State::NotWritable {
                "Kodare could not note the new place there (the folder is read-only)."
            } else {
                // Not written while another open project holds the AI workspace.
                "Kodare did not note the new place there: another open project uses the AI workspace."
            };
            Some(format!(
                "This project moved from {previous_root} to {here}. {resolved} {updated}"
            ))
        }
        // This project's own record, from before its `.kodare/project.json` was recreated: Kodare
        // keeps writing.
        Owner::Other { project_root, .. } if Path::new(project_root) == root => Some(format!(
            "This project has a new id, as its .kodare/project.json was deleted or could not be read. The AI workspace \
             {path} still has the old one. Kodare goes on using it; take ownership to note the new id."
        )),
        Owner::Other {
            project_root, name, ..
        } => Some(super::lock::owner_text(status, name, project_root)),
        Owner::Unreadable { reason } => Some(format!(
            "Kodare writes nothing in the AI workspace {path}: it cannot read which project the folder belongs to \
             ({reason}). Take ownership if it is this project's."
        )),
    }
}
