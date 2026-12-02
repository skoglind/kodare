//! Confirmed AI workspace paths (D-112, T-M5-01): `$XDG_CONFIG_HOME/kodare/aiws-trust.json`, Kodare's own file,
//! lists the canonical paths the user confirmed, each for one project: its UUID **and** its canonical root (RV-05,
//! T-SAFE-08 — a repository carrying another project's UUID in its `.kodare/project.json` does not inherit that
//! project's confirmations; a project that moved confirms again once). A project's `.kodare/settings.json` is
//! untrusted (ADR-0002): a path it names outside the root is used only once confirmed here, and a confirmation holds
//! for that project at that root and that path only. A project the user trusts (D-135, [`crate::project_trust`])
//! needs no confirmation here; confirmations recorded here keep counting for an untrusted project.
//!
//! Versioned app state ([`crate::persist`]): written atomically; an unusable file is moved aside and nothing counts
//! as confirmed. Version 1 (keyed by the UUID alone, without the root) cannot be migrated — the root its entries were
//! confirmed at is not known — so it is treated as unusable: moved aside, every outside path asks once again.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned_private, Source, Versioned};

pub const TRUST_FILE: &str = "aiws-trust.json";
pub const TRUST_VERSION: u32 = 2;

/// One confirmation: this canonical path for the project with this UUID at this canonical root.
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

/// Whether the user confirmed `canonical` for the project `project` at canonical `root` (false without a config
/// directory or a usable file).
pub fn is_confirmed(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    canonical: &Path,
) -> bool {
    let (Some(dir), Some(want)) = (config_dir, entry(project, root, canonical)) else {
        return false;
    };
    load_app_state::<TrustFile>(&trust_path(dir), Source::Config)
        .value
        .confirmed
        .contains(&want)
}

/// Records that the user confirmed `canonical` for the project `project` at canonical `root` (idempotent). The config
/// directory is created when missing.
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
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    crate::paths::create_private_dir(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    let file = trust_path(config_dir);
    let loaded = load_app_state::<TrustFile>(&file, Source::Config);
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    let mut trust = loaded.value;
    if trust.confirmed.contains(&want) {
        return Ok(());
    }
    trust.confirmed.push(want);
    save_versioned_private(&file, &trust)
}
