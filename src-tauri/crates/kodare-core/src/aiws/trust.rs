//! The canonical AI workspace paths the user confirmed, in Kodare's config folder, each for one
//! project: its UUID and its canonical root, so a repository that carries another project's UUID
//! inherits nothing. Version 1 had no root and cannot be migrated: it is moved aside, and every
//! outside path asks again.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{peek_app_state, update_private, Source, Versioned};

pub const TRUST_FILE: &str = "aiws-trust.json";
pub const TRUST_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmed {
    pub project_id: uuid::Uuid,
    pub root: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustFile {
    pub version: u32,
    #[serde(default)]
    pub confirmed: Vec<Confirmed>,
}

impl Default for TrustFile {
    fn default() -> Self {
        Self {
            version: TRUST_VERSION,
            confirmed: Vec::new(),
        }
    }
}

impl Versioned for TrustFile {
    const VERSION: u32 = TRUST_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// One read-modify-write at a time, so two confirmations never lose each other.
static WRITE: Mutex<()> = Mutex::new(());

pub fn trust_path(config_dir: &Path) -> PathBuf {
    config_dir.join(TRUST_FILE)
}

fn entry(project: &uuid::Uuid, root: &Path, canonical: &Path) -> Option<Confirmed> {
    Some(Confirmed {
        project_id: *project,
        root: root.to_str()?.to_owned(),
        path: canonical.to_str()?.to_owned(),
    })
}

/// `canonical` and `root`: canonical paths. False without a config directory or a usable file.
pub fn is_confirmed(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    canonical: &Path,
) -> bool {
    let (Some(dir), Some(want)) = (config_dir, entry(project, root, canonical)) else {
        return false;
    };
    peek_app_state::<TrustFile>(&trust_path(dir), Source::Config)
        .confirmed
        .contains(&want)
}

/// The folder is confirmed, or the project is trusted.
pub fn is_accepted(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    canonical: &Path,
) -> bool {
    is_confirmed(config_dir, project, root, canonical)
        || crate::project_trust::is_trusted(config_dir, project, root)
}

/// Creates the config directory when missing.
pub fn confirm(
    config_dir: &Path,
    project: &uuid::Uuid,
    root: &Path,
    canonical: &Path,
) -> AppResult<()> {
    let want = entry(project, root, canonical).ok_or_else(|| {
        AppError::Invalid(format!(
            "{} or {} is not a UTF-8 path",
            root.display(),
            canonical.display()
        ))
    })?;
    update_private(
        config_dir,
        &trust_path(config_dir),
        &WRITE,
        |trust: &mut TrustFile| {
            if trust.confirmed.contains(&want) {
                return false;
            }
            trust.confirmed.push(want);
            true
        },
    )
}
