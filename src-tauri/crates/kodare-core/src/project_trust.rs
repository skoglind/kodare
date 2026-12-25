//! One "Trust this project" decision per project, given only by the user's click in Kodare's own
//! UI. A trusted project's pages run on open, and its Jira site and AI workspace folder are used
//! without questions of their own. Kept in Kodare's config folder and bound to the project's UUID
//! and its canonical root, so a moved project or a copied UUID is untrusted. The older per-item
//! confirmations never make a project trusted.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{peek_app_state, update_private, Source, Versioned};

pub const TRUST_FILE: &str = "project-trust.json";
pub const TRUST_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trusted {
    pub project_id: uuid::Uuid,
    pub root: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustFile {
    pub version: u32,
    #[serde(default)]
    pub projects: Vec<Trusted>,
}

impl Default for TrustFile {
    fn default() -> Self {
        Self {
            version: TRUST_VERSION,
            projects: Vec::new(),
        }
    }
}

impl Versioned for TrustFile {
    const VERSION: u32 = TRUST_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrust {
    pub trusted: bool,
    /// Canonical: what the decision is bound to.
    pub root: String,
    /// Kodare writes nothing of its own in the folder until it is trusted.
    pub held: bool,
    /// What went wrong as it was let go.
    pub notices: Vec<String>,
}

/// One read-modify-write at a time, so two decisions never lose each other.
static WRITE: Mutex<()> = Mutex::new(());

pub fn trust_path(config_dir: &Path) -> PathBuf {
    config_dir.join(TRUST_FILE)
}

fn entry(project: &uuid::Uuid, root: &Path) -> Option<Trusted> {
    Some(Trusted {
        project_id: *project,
        root: root.to_str()?.to_owned(),
    })
}

pub fn is_trusted(config_dir: Option<&Path>, project: &uuid::Uuid, root: &Path) -> bool {
    let (Some(dir), Some(want)) = (config_dir, entry(project, root)) else {
        return false;
    };
    peek_app_state::<TrustFile>(&trust_path(dir), Source::Config)
        .projects
        .contains(&want)
}

/// Revoking without a file writes nothing.
pub fn set(config_dir: &Path, project: &uuid::Uuid, root: &Path, trusted: bool) -> AppResult<()> {
    let want = entry(project, root)
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?;
    let file = trust_path(config_dir);
    if !trusted && !file.exists() {
        return Ok(());
    }
    update_private(config_dir, &file, &WRITE, |store: &mut TrustFile| {
        if store.projects.contains(&want) == trusted {
            return false;
        }
        if trusted {
            store.projects.push(want);
        } else {
            store.projects.retain(|p| p != &want);
        }
        true
    })
}

pub fn status_at(config_dir: Option<&Path>, project: &uuid::Uuid, root: &Path) -> ProjectTrust {
    ProjectTrust {
        trusted: is_trusted(config_dir, project, root),
        root: root.to_string_lossy().into_owned(),
        held: crate::project::held::is_held(root),
        notices: Vec::new(),
    }
}

pub fn set_at(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    trusted: bool,
) -> AppResult<ProjectTrust> {
    let dir = config_dir.ok_or_else(|| {
        AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set; nothing was changed".into())
    })?;
    set(dir, project, root, trusted)?;
    Ok(status_at(config_dir, project, root))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_is_given_to_one_project_in_one_folder_and_taken_back() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("kodare");
        let (a, b) = (uuid::Uuid::from_u128(1), uuid::Uuid::from_u128(2));
        let (root, other) = (Path::new("/p/a"), Path::new("/p/b"));
        let trusted = |id, root| is_trusted(Some(&config), &id, root);
        assert!(!trusted(a, root) && !is_trusted(None, &a, root));
        set(&config, &a, root, true).unwrap();
        set(&config, &b, other, true).unwrap();
        assert!(trusted(a, root) && trusted(b, other));
        // The folder moved, or the ID was copied into another repository.
        assert!(!trusted(a, other) && !trusted(b, root));
        set(&config, &a, root, false).unwrap();
        assert!(!trusted(a, root) && trusted(b, other));
    }

    #[test]
    fn a_file_that_cannot_be_read_trusts_nothing_and_is_kept_beside_the_new_one() {
        let dir = tempfile::tempdir().unwrap();
        let (id, root) = (uuid::Uuid::from_u128(1), Path::new("/p/a"));
        std::fs::write(trust_path(dir.path()), "{ half").unwrap();
        assert!(!is_trusted(Some(dir.path()), &id, root));
        set(dir.path(), &id, root, true).unwrap();
        assert!(is_trusted(Some(dir.path()), &id, root));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
