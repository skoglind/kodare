//! One "Trust this project" decision per project (D-135, T-TRUST-01). A project's files are untrusted (ADR-0002);
//! the user may trust a project once, in Kodare's own UI, and then:
//!
//! - its HTML pages run on open and their links open in the browser without a question (the frontend asks
//!   `project_trust_status`; the page CSP and the frame isolation in the app's `page` are the same in both states);
//! - the Jira site its `.kodare/settings.json` names is used without its own confirmation (the app's `jira_site`);
//! - an AI workspace its settings name outside the root, or behind a link, is used without its own confirmation
//!   ([`crate::aiws`]).
//!
//! The decisions live in Kodare's own `$XDG_CONFIG_HOME/kodare/project-trust.json`, keyed like the AI-workspace
//! confirmations: the project's UUID **and** its canonical root. A project that moved (another root), or a repository
//! that carries another project's UUID, is untrusted. Nothing in a project can write this file: only
//! `project_trust_set`, called on the user's click (the notice or Settings › Project), grants or revokes.
//!
//! The confirmations recorded before (`jira-trust.json`, `aiws-trust.json`) keep counting for their own items; they
//! never make a project trusted (that would run its pages without a question).
//!
//! Versioned app state ([`crate::persist`]): written atomically; an unusable file is moved aside and no project counts
//! as trusted.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned_private, Source, Versioned};

pub const TRUST_FILE: &str = "project-trust.json";
pub const TRUST_VERSION: u32 = 1;

/// One trusted project: the project with this UUID at this canonical root.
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

/// What `project_trust_status` and `project_trust_set` answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTrust {
    /// The user trusts this project at this root.
    pub trusted: bool,
    /// The canonical root the decision is bound to.
    pub root: String,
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

/// Whether the user trusts the project `project` at canonical `root` (false without a config directory or a usable
/// file).
pub fn is_trusted(config_dir: Option<&Path>, project: &uuid::Uuid, root: &Path) -> bool {
    let (Some(dir), Some(want)) = (config_dir, entry(project, root)) else {
        return false;
    };
    load_app_state::<TrustFile>(&trust_path(dir), Source::Config)
        .value
        .projects
        .contains(&want)
}

/// Records the user's decision for the project `project` at canonical `root`: trusted or not (idempotent). The config
/// directory is created when missing; revoking without a file writes nothing.
pub fn set(config_dir: &Path, project: &uuid::Uuid, root: &Path, trusted: bool) -> AppResult<()> {
    let want = entry(project, root)
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let file = trust_path(config_dir);
    if !trusted && !file.exists() {
        return Ok(());
    }
    crate::paths::create_private_dir(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    let loaded = load_app_state::<TrustFile>(&file, Source::Config);
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    let mut store = loaded.value;
    let had = store.projects.contains(&want);
    if had == trusted {
        return Ok(());
    }
    if trusted {
        store.projects.push(want);
    } else {
        store.projects.retain(|p| p != &want);
    }
    save_versioned_private(&file, &store)
}

/// The decision for the project at canonical `root` whose UUID is `project`.
pub fn status_at(config_dir: Option<&Path>, project: &uuid::Uuid, root: &Path) -> ProjectTrust {
    ProjectTrust {
        trusted: is_trusted(config_dir, project, root),
        root: root.to_string_lossy().into_owned(),
    }
}

/// Sets the decision and answers the state after it.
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

    fn uuid(n: u128) -> uuid::Uuid {
        uuid::Uuid::from_u128(n)
    }

    #[test]
    fn trust_is_bound_to_the_uuid_and_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("kodare");
        let root = Path::new("/home/u/proj");
        assert!(!is_trusted(Some(&cfg), &uuid(1), root));
        set(&cfg, &uuid(1), root, true).unwrap();
        assert!(is_trusted(Some(&cfg), &uuid(1), root));
        // Moved: another root is untrusted.
        assert!(!is_trusted(
            Some(&cfg),
            &uuid(1),
            Path::new("/home/u/moved")
        ));
        // Another project's UUID at the same root (or the UUID copied into another repository) is untrusted.
        assert!(!is_trusted(Some(&cfg), &uuid(2), root));
        assert!(!is_trusted(None, &uuid(1), root));
    }

    #[test]
    fn revoke_removes_only_that_project_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        let (a, b) = (Path::new("/p/a"), Path::new("/p/b"));
        set(&cfg, &uuid(1), a, true).unwrap();
        set(&cfg, &uuid(1), a, true).unwrap();
        set(&cfg, &uuid(2), b, true).unwrap();
        let file: TrustFile =
            serde_json::from_slice(&std::fs::read(trust_path(&cfg)).unwrap()).unwrap();
        assert_eq!(file.projects.len(), 2);
        set(&cfg, &uuid(1), a, false).unwrap();
        set(&cfg, &uuid(1), a, false).unwrap();
        assert!(!is_trusted(Some(&cfg), &uuid(1), a));
        assert!(is_trusted(Some(&cfg), &uuid(2), b));
    }

    #[test]
    fn revoking_without_a_file_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("missing");
        set(&cfg, &uuid(1), Path::new("/p"), false).unwrap();
        assert!(!cfg.exists());
    }

    #[test]
    fn the_file_is_written_atomically_as_versioned_json() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        set(&cfg, &uuid(7), Path::new("/p/x"), true).unwrap();
        // No temporary file is left beside it.
        let names: Vec<String> = std::fs::read_dir(&cfg)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![TRUST_FILE.to_owned()]);
        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(trust_path(&cfg)).unwrap()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "version": 1,
                "projects": [{ "projectId": uuid(7).to_string(), "root": "/p/x" }]
            })
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_new_config_folder_is_0700_and_the_file_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("kodare");
        set(&cfg, &uuid(7), Path::new("/p/x"), true).unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&cfg), 0o700, "SEC-09");
        assert_eq!(mode(&trust_path(&cfg)), 0o600, "SEC-09");
    }

    #[test]
    fn an_unusable_file_trusts_nothing_and_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        std::fs::write(trust_path(&cfg), "{ not json").unwrap();
        assert!(!is_trusted(Some(&cfg), &uuid(1), Path::new("/p")));
        set(&cfg, &uuid(1), Path::new("/p"), true).unwrap();
        assert!(is_trusted(Some(&cfg), &uuid(1), Path::new("/p")));
        let kept = std::fs::read_dir(&cfg).unwrap().count();
        assert_eq!(kept, 2, "the unusable file is kept aside");
    }

    #[test]
    fn set_at_answers_the_state_after_it() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        let root = Path::new("/p/r");
        let on = set_at(Some(&cfg), &uuid(3), root, true).unwrap();
        assert_eq!(
            on,
            ProjectTrust {
                trusted: true,
                root: "/p/r".into()
            }
        );
        assert!(!set_at(Some(&cfg), &uuid(3), root, false).unwrap().trusted);
        assert!(set_at(None, &uuid(3), root, true).is_err());
    }
}
