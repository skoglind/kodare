//! The AI workspace's owner marker (REQ-AIW-07, ADR-0007, T-M5-03): `<aiws>/.kodare/owner.json` =
//! `{ version, projectId, projectRoot }` records which project uses the folder, `<aiws>/.kodare/.gitignore` = `*`
//! keeps both out of Git. Nothing else in the AI workspace is touched.
//!
//! - Read on every resolution ([`inspect`], `aiws_status`'s `owner`), bounded and untrusted: an unusable record
//!   (`.kodare` a link or a file, invalid JSON, a wrong version or type, a huge file) is [`Owner::Unreadable`] and is
//!   never rewritten silently; [`take_ownership`] (explicit, the user's) rewrites only `owner.json`.
//! - Written (D-117) at Kodare's first write into the AI workspace (the worklog's creation; later Create and
//!   Initialize structure, T-M5-04/05) and at project open, when the folder exists, is writable and is confirmed
//!   (state `ok`) and has no record ([`ensure`]). An unconfirmed or unusable AI workspace is not looked at (D-112,
//!   D-125), nor one that is, or contains, the project folder (D-127 (1)).
//! - Same project UUID, other root: the project moved (or was copied); the record's root is updated and the open
//!   notice names both roots (AC-M5-07). Another UUID: the folder is shared with another project; a warning names it
//!   and its record stays as it is (AC-M5-06); the write gate ([`super::lock`], H9) then keeps Kodare from writing
//!   there for this project. A project whose `.kodare/project.json` was deleted or unreadable has a new UUID and sees
//!   its own old record (same root, other id; ADR-0007): the notice says so, and the gate lets it write (one folder
//!   holds one project).
//! - `<aiws>/.kodare/` is prepared like the project's (`project::registry::prepare_kodare_dir`): created exclusively,
//!   refused when it is a link or not a folder; an existing `.gitignore` is never changed. `owner.json` is written
//!   atomically ([`crate::persist`]).

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::resolve::State;
use super::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::persist::{read_bounded, save_versioned, Source, Versioned};
use crate::project::registry::{prepare_records_dir, records_dir};

pub const OWNER_FILE: &str = "owner.json";
pub const OWNER_VERSION: u32 = 1;
/// The largest owner record read; a real one is about 150 bytes.
pub const MAX_OWNER_BYTES: u64 = 16 * 1024;
/// The longest `projectRoot` taken, in bytes (`PATH_MAX`).
const MAX_ROOT_BYTES: usize = 4096;

/// `<aiws>/.kodare/owner.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerRecord {
    pub version: u32,
    pub project_id: uuid::Uuid,
    /// The owning project's canonical root when the record was last written.
    pub project_root: String,
}

impl Versioned for OwnerRecord {
    const VERSION: u32 = OWNER_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// Whose the AI workspace is, by its owner record (`aiws_status`'s `owner`, T-M5-03).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Owner {
    /// No record (yet).
    #[serde(rename = "none")]
    Unowned,
    /// This project, at this root.
    #[serde(rename = "self")]
    Own,
    /// This project (same UUID) at another root: it moved or was copied. [`ensure`] updates the record.
    #[serde(rename_all = "camelCase")]
    Moved { previous_root: String },
    /// Another project (UUID) uses the folder: shared (AC-M5-06).
    #[serde(rename_all = "camelCase")]
    Other {
        project_id: uuid::Uuid,
        project_root: String,
        /// The other project's display name (its root's last name).
        name: String,
    },
    /// The record cannot be used; it is left as it is until the user takes ownership.
    Unreadable { reason: String },
}

/// What [`ensure`] found and did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    /// None: the AI workspace was not looked at (not confirmed, not usable, or the project folder itself).
    pub owner: Option<Owner>,
    /// `owner.json` was written (a new record, or a moved project's new root).
    pub written: bool,
}

/// One read-modify-write of a record at a time.
static WRITE: Mutex<()> = Mutex::new(());

/// `<dir>/.kodare/owner.json` (`<dir>/owner.json` for the Kodare layout's `.kodare/`, TASK-000078).
pub fn owner_path(dir: &Path) -> PathBuf {
    records_dir(dir).join(OWNER_FILE)
}

/// The folder whose record is looked at: the AI workspace's canonical path, when its state allows looking (`ok`,
/// `notWritable`) and it neither is nor contains the project folder at `root` (canonical).
fn looked_at<'a>(status: &'a AiwsStatus, root: &Path) -> Option<&'a Path> {
    let usable = matches!(status.state, State::Ok | State::NotWritable);
    (usable && !root.starts_with(&status.canonical)).then_some(status.canonical.as_path())
}

/// The record in `dir`: None when there is none, the reason when it cannot be used. Reads only (bounded, no link
/// followed at `.kodare/owner.json`); also for a folder named without a project (`kodare-decision --dir`, T-M6-03).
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
    let bytes = match read_bounded(&file, Source::Project, MAX_OWNER_BYTES) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{} could not be read: {e}", file.display())),
        Ok(bytes) => bytes,
    };
    parse(&bytes)
        .map(Some)
        .map_err(|why| format!("{} {why}", file.display()))
}

/// The record in `bytes`, checked: version first, then the fields' types, then a usable `projectRoot`.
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

/// The outcome for a usable record.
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

/// The owner of the AI workspace `status` describes, for the project `project_id` at `root` (canonical); reads only.
/// None when the folder is not looked at (see [`looked_at`]).
pub fn inspect(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> Option<Owner> {
    let dir = looked_at(status, root)?;
    let root = root.to_str()?;
    Some(found(dir, project_id, root))
}

/// The AI workspace's path must still lead where its confirmation was checked (D-112, D-127 (7)).
fn check_unchanged(status: &AiwsStatus) -> AppResult<()> {
    match crate::platform::os::canonicalize(&status.abs) {
        Ok(c) if c == status.canonical => Ok(()),
        _ => Err(AppError::Unavailable(format!(
            "the AI workspace {} changed while its owner record was written; try again",
            status.path
        ))),
    }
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

/// Writes the record where D-117 says so: the AI workspace is `ok` (exists, writable, confirmed) and has no record,
/// or has this project's record with another root (moved: the root is updated). Another project's record and an
/// unusable one are left as they are. Idempotent: a second call writes nothing.
pub fn ensure(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> AppResult<Outcome> {
    let Some(dir) = looked_at(status, root) else {
        return Ok(Outcome {
            owner: None,
            written: false,
        });
    };
    let root = root_str(root)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let owner = found(dir, project_id, root);
    let write = status.state == State::Ok && matches!(owner, Owner::Unowned | Owner::Moved { .. });
    if write {
        check_unchanged(status)?;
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

/// "Take ownership" (the user's explicit action): the AI workspace's record names this project at `root`, whatever
/// it held before (another project's, an unusable one). Only `owner.json` is rewritten (`.kodare/` and its
/// `.gitignore` are created when missing); a `.kodare` that is a link or a file is refused.
pub fn take_ownership(status: &AiwsStatus, project_id: &uuid::Uuid, root: &Path) -> AppResult<()> {
    match status.state {
        State::Ok => {}
        State::NotWritable => {
            return Err(AppError::NotWritable(format!(
                "the AI workspace {} is read-only",
                status.path
            )))
        }
        state => {
            return Err(AppError::Unavailable(format!(
                "the AI workspace {} cannot be used ({})",
                status.path,
                state_text(state)
            )))
        }
    }
    let Some(dir) = looked_at(status, root) else {
        return Err(AppError::Invalid(format!(
            "the AI workspace {} is or contains the project folder; it has no owner record",
            status.path
        )));
    };
    let root = root_str(root)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    if found(dir, project_id, root) == Owner::Own {
        return Ok(());
    }
    check_unchanged(status)?;
    write_record(dir, project_id, root)
}

pub fn state_text(state: State) -> &'static str {
    match state {
        State::Ok => "usable",
        State::Missing => "it does not exist",
        State::NotADirectory => "it is not a folder",
        State::Inaccessible => "no permission",
        State::NotWritable => "read-only",
        State::Unconfirmed => "it is outside the project and has not been confirmed yet",
        State::Refused => "Kodare does not use this folder as an AI workspace",
    }
}

/// The notice a project open shows for `outcome` (AC-M5-06, AC-M5-07); None when there is nothing to say.
pub fn notice(outcome: &Outcome, status: &AiwsStatus, root: &Path) -> Option<String> {
    let here = root.display();
    let path = &status.path;
    let record = owner_path(Path::new(path));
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
                "The AI workspace's owner record was updated."
            } else if status.state == State::NotWritable {
                "The AI workspace's owner record could not be updated (the folder is read-only)."
            } else {
                // Not written while another open project holds the AI workspace (F-M5-01).
                "The AI workspace's owner record was left unchanged: another open project holds the AI workspace \
                 (see its notice when this project writes there)."
            };
            Some(format!(
                "This project moved from {previous_root} to {here}. {resolved} {updated}"
            ))
        }
        // One folder holds one project: a record naming this folder with another id is this project's own, from
        // before its `.kodare/project.json` was recreated. Kodare keeps writing (the write gate, H9).
        Owner::Other { project_root, .. } if Path::new(project_root) == root => Some(format!(
            "The owner record of the AI workspace {path} ({}) names this project's folder with another project id: \
             this project got a new id because its .kodare/project.json was deleted or could not be read. Kodare \
             keeps using the AI workspace; take ownership of it to record the new id.",
            record.display()
        )),
        Owner::Other {
            project_root, name, ..
        } => Some(super::lock::owner_text(status, name, project_root)),
        Owner::Unreadable { reason } => Some(format!(
            "The owner record of the AI workspace {path} cannot be used: {reason}. It was left unchanged, and Kodare \
             writes nothing there and starts Claude Code without the resume line until you take ownership of the AI \
             workspace."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_a_well_formed_record() {
        let id = uuid::Uuid::new_v4();
        // An absolute folder, JSON-escaped.
        let p = if cfg!(windows) { r"C:\\p" } else { "/p" };
        let ok = format!(r#"{{ "version": 1, "projectId": "{id}", "projectRoot": "{p}" }}"#);
        assert_eq!(parse(ok.as_bytes()).unwrap().project_id, id);
        let extra = format!(
            r#"{{ "version": 1, "projectId": "{id}", "projectRoot": "{p}", "note": "kept out" }}"#
        );
        assert!(parse(extra.as_bytes()).is_ok());
        for bad in [
            "{ not json".to_owned(),
            r#"{ "projectId": "x" }"#.to_owned(),
            format!(r#"{{ "version": 2, "projectId": "{id}", "projectRoot": "{p}" }}"#),
            format!(r#"{{ "version": "1", "projectId": "{id}", "projectRoot": "{p}" }}"#),
            format!(r#"{{ "version": 1, "projectId": "not-a-uuid", "projectRoot": "{p}" }}"#),
            format!(r#"{{ "version": 1, "projectId": "{id}", "projectRoot": 7 }}"#),
            format!(r#"{{ "version": 1, "projectId": "{id}", "projectRoot": "rel/p" }}"#),
            format!(r#"{{ "version": 1, "projectId": "{id}", "projectRoot": "{p}\u001b[2J" }}"#),
            format!(r#"{{ "version": 1, "projectId": "{id}" }}"#),
            "[]".to_owned(),
        ] {
            assert!(parse(bad.as_bytes()).is_err(), "{bad}");
        }
    }

    #[test]
    fn classifies_by_id_and_root() {
        let me = uuid::Uuid::new_v4();
        let other = uuid::Uuid::new_v4();
        let rec = |id, root: &str| OwnerRecord {
            version: 1,
            project_id: id,
            project_root: root.into(),
        };
        assert_eq!(classify(rec(me, "/a/p"), &me, "/a/p"), Owner::Own);
        assert_eq!(
            classify(rec(me, "/a/p"), &me, "/b/p"),
            Owner::Moved {
                previous_root: "/a/p".into()
            }
        );
        assert_eq!(
            classify(rec(other, "/a/q"), &me, "/a/p"),
            Owner::Other {
                project_id: other,
                project_root: "/a/q".into(),
                name: "q".into()
            }
        );
    }

    #[test]
    fn serializes_the_outcomes_with_their_tags() {
        let json = |o: &Owner| serde_json::to_value(o).unwrap();
        assert_eq!(json(&Owner::Unowned), serde_json::json!({ "kind": "none" }));
        assert_eq!(json(&Owner::Own), serde_json::json!({ "kind": "self" }));
        assert_eq!(
            json(&Owner::Moved {
                previous_root: "/a".into()
            }),
            serde_json::json!({ "kind": "moved", "previousRoot": "/a" })
        );
    }
}
