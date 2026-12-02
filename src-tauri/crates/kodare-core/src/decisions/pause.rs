//! Paused proposals (decision protocol §7.3, D-165, F-M6-02): when the user steps in on a decision whose proposal is
//! counting down (any interaction with it, or Pause), the proposal is never committed automatically; it stays a
//! suggestion. The pause is remembered across restarts.
//!
//! Stored where the auto level is ([`super::auto`], D-166): in Kodare's own `$XDG_CONFIG_HOME/kodare/
//! decisions-paused.json`, keyed by the project's UUID **and** canonical root, one entry per decision ID and proposal
//! SHA-256. Not in the project's `.kodare/` (as §7.3 first said): Claude Code can write in the project, and deleting a
//! pause record there would let a paused proposal be committed. Only Kodare's UI adds a pause ([`add`]); a pause is
//! never lifted (a proposal is final, one per decision, so a new one has another hash). [`load`] never writes.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use super::model::is_decision_id;
use super::status::rfc3339_utc;
use crate::error::{AppError, AppResult};
use crate::persist::{self, Source, Versioned};

pub const PAUSE_FILE: &str = "decisions-paused.json";
pub const PAUSE_VERSION: u32 = 1;
/// At most this many pauses are kept per project; the oldest go first (a pause of a long-answered decision is moot).
pub const MAX_PER_PROJECT: usize = 1000;

/// One paused proposal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paused {
    pub decision_id: String,
    pub proposal_sha256: String,
    /// When the user paused it (RFC 3339, UTC).
    pub paused_at: String,
}

/// One project's pauses: the project with this UUID at this canonical root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseEntry {
    pub project_id: uuid::Uuid,
    pub root: String,
    #[serde(default)]
    pub paused: Vec<Paused>,
}

/// The file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseFile {
    pub version: u32,
    #[serde(default)]
    pub projects: Vec<PauseEntry>,
}

impl Default for PauseFile {
    fn default() -> Self {
        Self {
            version: PAUSE_VERSION,
            projects: Vec::new(),
        }
    }
}

impl Versioned for PauseFile {
    const VERSION: u32 = PAUSE_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// `<config_dir>/decisions-paused.json`.
pub fn pause_path(config_dir: &Path) -> PathBuf {
    config_dir.join(PAUSE_FILE)
}

fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The pauses of the project `project` at canonical `root`: none without a config directory, a usable file or an
/// entry for exactly this UUID and root. Read-only.
pub fn load(config_dir: Option<&Path>, project: &uuid::Uuid, root: &Path) -> Vec<Paused> {
    let (Some(dir), Some(root)) = (config_dir, root.to_str()) else {
        return Vec::new();
    };
    persist::read_json_file(&pause_path(dir), Source::Config)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<PauseFile>(&bytes).ok())
        .filter(|f| f.version == PAUSE_VERSION)
        .and_then(|f| {
            f.projects
                .into_iter()
                .find(|e| e.project_id == *project && e.root == root)
        })
        .map(|e| e.paused)
        .unwrap_or_default()
}

/// Whether the user paused the proposal of `decision_id` whose file hashes to `proposal_sha256`.
pub fn is_paused(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    decision_id: &str,
    proposal_sha256: &str,
) -> bool {
    load(config_dir, project, root)
        .iter()
        .any(|p| p.decision_id == decision_id && p.proposal_sha256 == proposal_sha256)
}

/// One read-modify-write at a time.
static WRITE: Mutex<()> = Mutex::new(());

/// Records that the user paused the proposal of `decision_id` hashing to `proposal_sha256` (Kodare's UI only). Adding
/// one twice keeps the first. The config directory is created when missing.
pub fn add(
    config_dir: &Path,
    project: &uuid::Uuid,
    root: &Path,
    decision_id: &str,
    proposal_sha256: &str,
    now: SystemTime,
) -> AppResult<()> {
    if !is_decision_id(decision_id) {
        return Err(AppError::Invalid(format!(
            "\"{decision_id}\" is not a decision ID (DEC-NNNNNN)"
        )));
    }
    if !is_sha256(proposal_sha256) {
        return Err(AppError::Invalid(
            "the proposal's SHA-256 must be 64 lower-case hex digits".into(),
        ));
    }
    let root = root
        .to_str()
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    crate::paths::create_private_dir(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    let file = pause_path(config_dir);
    let loaded = persist::load_app_state::<PauseFile>(&file, Source::Config);
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    let mut store = loaded.value;
    let i = match store
        .projects
        .iter()
        .position(|e| e.project_id == *project && e.root == root)
    {
        Some(i) => i,
        None => {
            store.projects.push(PauseEntry {
                project_id: *project,
                root: root.to_owned(),
                paused: Vec::new(),
            });
            store.projects.len() - 1
        }
    };
    let entry = &mut store.projects[i];
    if entry
        .paused
        .iter()
        .any(|p| p.decision_id == decision_id && p.proposal_sha256 == proposal_sha256)
    {
        return Ok(());
    }
    entry.paused.push(Paused {
        decision_id: decision_id.to_owned(),
        proposal_sha256: proposal_sha256.to_owned(),
        paused_at: rfc3339_utc(now),
    });
    let excess = entry.paused.len().saturating_sub(MAX_PER_PROJECT);
    entry.paused.drain(..excess);
    persist::save_versioned_private(&file, &store)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_is_kept_per_project_and_proposal() {
        let t = tempfile::tempdir().unwrap();
        let (id, root) = (uuid::Uuid::new_v4(), Path::new("/p"));
        let sha = "a".repeat(64);
        assert!(load(None, &id, root).is_empty());
        assert!(!is_paused(Some(t.path()), &id, root, "DEC-000001", &sha));
        add(t.path(), &id, root, "DEC-000001", &sha, SystemTime::now()).unwrap();
        add(t.path(), &id, root, "DEC-000001", &sha, SystemTime::now()).unwrap();
        assert_eq!(load(Some(t.path()), &id, root).len(), 1);
        assert!(is_paused(Some(t.path()), &id, root, "DEC-000001", &sha));
        // Another proposal, decision, root or project: not paused.
        assert!(!is_paused(
            Some(t.path()),
            &id,
            root,
            "DEC-000001",
            &"b".repeat(64)
        ));
        assert!(!is_paused(Some(t.path()), &id, root, "DEC-000002", &sha));
        assert!(!is_paused(
            Some(t.path()),
            &id,
            Path::new("/q"),
            "DEC-000001",
            &sha
        ));
        assert!(!is_paused(
            Some(t.path()),
            &uuid::Uuid::new_v4(),
            root,
            "DEC-000001",
            &sha
        ));
    }

    #[test]
    fn bad_input_and_unusable_files() {
        let t = tempfile::tempdir().unwrap();
        let (id, root) = (uuid::Uuid::new_v4(), Path::new("/p"));
        assert!(add(
            t.path(),
            &id,
            root,
            "DEC-1",
            &"a".repeat(64),
            SystemTime::now()
        )
        .is_err());
        assert!(add(t.path(), &id, root, "DEC-000001", "ABC", SystemTime::now()).is_err());
        std::fs::write(pause_path(t.path()), "not json").unwrap();
        assert!(load(Some(t.path()), &id, root).is_empty());
        // Read-only: the unusable file is neither moved nor changed.
        assert_eq!(std::fs::read(pause_path(t.path())).unwrap(), b"not json");
    }

    #[test]
    fn the_oldest_pauses_go_beyond_the_limit() {
        let t = tempfile::tempdir().unwrap();
        let (id, root) = (uuid::Uuid::new_v4(), Path::new("/p"));
        let mut file = PauseFile::default();
        file.projects.push(PauseEntry {
            project_id: id,
            root: "/p".into(),
            paused: (0..MAX_PER_PROJECT)
                .map(|i| Paused {
                    decision_id: format!("DEC-{:06}", i + 1),
                    proposal_sha256: "a".repeat(64),
                    paused_at: "2026-11-28T10:00:00Z".into(),
                })
                .collect(),
        });
        std::fs::write(pause_path(t.path()), serde_json::to_vec(&file).unwrap()).unwrap();
        add(
            t.path(),
            &id,
            root,
            "DEC-999999",
            &"b".repeat(64),
            SystemTime::now(),
        )
        .unwrap();
        let kept = load(Some(t.path()), &id, root);
        assert_eq!(kept.len(), MAX_PER_PROJECT);
        assert_eq!(kept[0].decision_id, "DEC-000002");
        assert_eq!(kept.last().unwrap().decision_id, "DEC-999999");
    }
}
