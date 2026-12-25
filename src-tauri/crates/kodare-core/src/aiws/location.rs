//! Remembers in Kodare's config folder, by project UUID, the AI workspace location last seen in use
//! and the one before it, which is shown until the user dismisses it. A changed setting moves,
//! copies and deletes nothing. The previous location is checked like the current one: an
//! unconfirmed outside path is not listed.

use crate::sync::lock;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::resolve::{status_for, State, ValueSource};
use super::AiwsStatus;
use crate::error::AppResult;
use crate::persist::{load_app_state, save_versioned_private, update_private, Source, Versioned};

pub const LOCATIONS_FILE: &str = "aiws-locations.json";
pub const LOCATIONS_VERSION: u32 = 1;
/// That many means "at least".
pub const MAX_ENTRIES: u32 = 1000;

/// As it was in use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    /// Absolute and normalized.
    pub path: String,
    /// The value that named it: with its source it decides whether it needs a confirmation.
    pub configured: String,
    pub source: ValueSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// Canonical, when the record was written.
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Previous {
    /// Absolute and normalized; passed back to `aiws_dismiss_previous`.
    pub path: String,
    /// `unconfirmed` for an outside path not confirmed for this project.
    pub state: State,
    /// Without Kodare's own `.kodare`, at most [`MAX_ENTRIES`]. None when it is not listed: any
    /// state but `ok` and `notWritable`, or a folder that is or contains the project's.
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
        crate::xdg::home().as_deref(),
        |canonical| super::trust::is_accepted(config_dir, project_id, root, canonical),
    )
}

/// Without `.kodare`, counted up to [`MAX_ENTRIES`].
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

/// Notes the location in use and returns the previous one to show. When nothing is left at the
/// recorded one, an earlier previous location is kept. Best effort: without a config directory or a
/// writable file nothing is remembered.
pub fn observe(
    config_dir: Option<&Path>,
    project_id: &uuid::Uuid,
    root: &Path,
    now: &AiwsStatus,
) -> Option<Previous> {
    let dir = config_dir?;
    let root_str = root.to_str()?;
    let _guard = lock(&WRITE);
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
            if loaded.writable && crate::files::create_private_dir(dir).is_ok() {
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

/// Nothing happens when the previous location is another one than `path`.
pub fn dismiss(config_dir: &Path, project_id: &uuid::Uuid, path: &str) -> AppResult<()> {
    let file = locations_path(config_dir);
    update_private(
        config_dir,
        &file,
        &WRITE,
        |locations: &mut LocationsFile| {
            let Some(record) = locations.projects.get_mut(project_id) else {
                return false;
            };
            if record.previous.as_ref().is_none_or(|p| p.path != path) {
                return false;
            }
            record.previous = None;
            true
        },
    )
}
