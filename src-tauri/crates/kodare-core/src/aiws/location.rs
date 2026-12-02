//! The AI workspace location in use and the one before it (T-M5-04, REQ-AIW-06, AC-M5-05, D-119):
//! `$XDG_CONFIG_HOME/kodare/aiws-locations.json`, Kodare's own file next to the confirmations ([`super::trust`]), maps
//! a project UUID to the location last seen in use and, after the setting changed, the previous one. A path change is
//! configuration only: nothing is moved, copied, created or deleted — the previous folder stays as it is and is
//! shown (with a bounded count of its entries) until the user dismisses it.
//!
//! A change is noticed wherever the full status is asked for ([`super::status_at`]: `aiws_status`, which the frontend
//! calls when the project opens and on every settings reload, and the commands that return a status), so a hand edit
//! of either settings file behaves like a change in Settings. A new root (the project moved) is not a change of the
//! setting: the record follows the project (AC-M5-07 is the owner marker's).
//!
//! The previous location is looked at as the current one is (D-112, D-125): an outside path that is not confirmed is
//! `unconfirmed` and not listed; one that is, or contains, the project folder is not listed either.
//!
//! Versioned app state ([`crate::persist`]): written atomically; an unusable file is moved aside and nothing is
//! remembered.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::resolve::{status_for, State, ValueSource};
use super::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned_private, Source, Versioned};

pub const LOCATIONS_FILE: &str = "aiws-locations.json";
pub const LOCATIONS_VERSION: u32 = 1;
/// The most top-level entries counted in a previous location; that many means "at least".
pub const MAX_ENTRIES: u32 = 1000;

/// One AI workspace location as it was in use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    /// Absolute and normalized ([`AiwsStatus::path`]).
    pub path: String,
    /// The value that named it, and where it came from: what decides whether it needs a confirmation (D-112).
    pub configured: String,
    pub source: ValueSource,
}

/// One project's record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// The project's canonical root when the record was written.
    pub root: String,
    pub current: Location,
    #[serde(default)]
    pub previous: Option<Location>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationsFile {
    pub version: u32,
    #[serde(default)]
    pub projects: BTreeMap<uuid::Uuid, Record>,
}

impl Default for LocationsFile {
    fn default() -> Self {
        Self {
            version: LOCATIONS_VERSION,
            projects: BTreeMap::new(),
        }
    }
}

impl Versioned for LocationsFile {
    const VERSION: u32 = LOCATIONS_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// The previous location as shown (`aiws_status`'s `previous`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Previous {
    /// Absolute and normalized; passed back to `aiws_dismiss_previous`.
    pub path: String,
    /// Its state now (REQ-AIW-04); `unconfirmed` for an outside path not confirmed for this project.
    pub state: State,
    /// Its top-level entries (Kodare's own `.kodare` not counted), at most [`MAX_ENTRIES`]; None when it is not
    /// listed (any state but `ok` and `notWritable`, or a folder that is or contains the project's).
    pub entries: Option<u32>,
}

/// One read-modify-write at a time.
static WRITE: Mutex<()> = Mutex::new(());

pub fn locations_path(config_dir: &Path) -> PathBuf {
    config_dir.join(LOCATIONS_FILE)
}

fn location_of(status: &AiwsStatus) -> Location {
    Location {
        path: status.path.clone(),
        configured: status.configured.clone(),
        source: status.source,
    }
}

/// The status of `location` for the project `project_id` at `root` (canonical), checked as the current one is.
fn status_of(
    location: &Location,
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
) -> AiwsStatus {
    status_for(
        root,
        location.configured.clone(),
        location.source,
        PathBuf::from(&location.path),
        super::resolve::home().as_deref(),
        |canonical| super::trust::is_confirmed(config_dir, project_id, root, canonical),
    )
}

/// The top-level entries of `dir` but `.kodare`, counted up to [`MAX_ENTRIES`].
fn count_entries(dir: &Path) -> Option<u32> {
    let entries = std::fs::read_dir(dir).ok()?;
    let count = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_name() != crate::project::registry::KODARE_DIR)
        .take(MAX_ENTRIES as usize)
        .count();
    u32::try_from(count).ok()
}

fn previous_of(
    location: &Location,
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
) -> Previous {
    let status = status_of(location, root, project_id, config_dir);
    let listed = matches!(status.state, State::Ok | State::NotWritable)
        && !root.starts_with(&status.canonical);
    Previous {
        path: status.path,
        state: status.state,
        entries: if listed {
            count_entries(&status.canonical)
        } else {
            None
        },
    }
}

/// Notes the location `now` resolves to for the project `project_id` at `root` (canonical) and returns the previous
/// one to show, if any. The first time, the location is recorded. When it differs from the recorded one (the setting
/// changed), the recorded one becomes the previous location — unless nothing is there (`missing`: nothing to show;
/// an earlier previous location is kept then). A previous location equal to the new one goes. Best effort: without a
/// config directory or a writable file nothing is remembered.
pub fn observe(
    config_dir: Option<&Path>,
    project_id: &uuid::Uuid,
    root: &Path,
    now: &AiwsStatus,
) -> Option<Previous> {
    let dir = config_dir?;
    let root_str = root.to_str()?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let file = locations_path(dir);
    let loaded = load_app_state::<LocationsFile>(&file, Source::Config);
    let mut locations = loaded.value;
    let current = location_of(now);
    let record = locations.projects.get(project_id).cloned();
    let updated = match &record {
        None => Some(Record {
            root: root_str.to_owned(),
            current,
            previous: None,
        }),
        Some(r) if r.root != root_str => Some(Record {
            root: root_str.to_owned(),
            current,
            previous: r.previous.clone(),
        }),
        Some(r) if r.current.path == current.path => None,
        Some(r) => {
            let old = status_of(&r.current, root, project_id, config_dir);
            let previous = if old.state == State::Missing {
                r.previous.clone()
            } else {
                Some(r.current.clone())
            };
            Some(Record {
                root: root_str.to_owned(),
                previous: previous.filter(|p| p.path != current.path),
                current,
            })
        }
    };
    let record = match updated {
        Some(new) => {
            if loaded.writable && crate::paths::create_private_dir(dir).is_ok() {
                locations.projects.insert(*project_id, new.clone());
                let _ = save_versioned_private(&file, &locations);
            }
            new
        }
        None => record?,
    };
    record
        .previous
        .map(|p| previous_of(&p, root, project_id, config_dir))
}

/// Forgets the previous location of `project_id` when it is `path` (the user dismissed it); nothing happens when the
/// previous location is another one or there is none.
pub fn dismiss(config_dir: &Path, project_id: &uuid::Uuid, path: &str) -> AppResult<()> {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let file = locations_path(config_dir);
    let loaded = load_app_state::<LocationsFile>(&file, Source::Config);
    let mut locations = loaded.value;
    let Some(record) = locations.projects.get_mut(project_id) else {
        return Ok(());
    };
    if record.previous.as_ref().is_none_or(|p| p.path != path) {
        return Ok(());
    }
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    record.previous = None;
    save_versioned_private(&file, &locations)
}
