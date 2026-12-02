//! The auto level of a project (decision protocol §7.1, D-165, D-166): whether Claude Code may propose answers with
//! `kodare-decision answer`, and the countdown before Kodare commits a proposal.
//!
//! Stored outside the project, in Kodare's own `$XDG_CONFIG_HOME/kodare/decisions-auto.json`, keyed like the project
//! trust (D-135): the project's UUID **and** its canonical root. Nothing in a project or its AI workspace — which
//! Claude can write — can raise the level: a project that moved, or a repository carrying another project's UUID, is
//! at `off`. Only Kodare's UI changes it ([`set`], T-M7-04); the CLI reads it with [`load`], which never writes,
//! moves or creates anything (an unusable file counts as `off` for every project).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::model::Priority;
use super::status::{DecisionState, Status};
use crate::error::{AppError, AppResult};
use crate::persist::{self, Source, Versioned};

pub const AUTO_FILE: &str = "decisions-auto.json";
pub const AUTO_VERSION: u32 = 1;
/// The countdown when none is set (§7.1).
pub const DEFAULT_COUNTDOWN: u32 = 10;
/// The countdown's range in seconds (§7.1).
pub const COUNTDOWN_RANGE: (u32, u32) = (3, 120);

/// The level (§7.1); the file and the CLI spell it snake_case.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoLevel {
    /// No proposals; `kodare-decision answer` refuses.
    #[default]
    Off,
    /// Only decisions with `priority: normal` and without `requires_human: true`.
    Normal,
    /// Every decision without `requires_human: true`.
    AllExceptLocked,
}

impl AutoLevel {
    /// As written in the file and printed by the CLI (`auto: normal`).
    pub fn as_str(self) -> &'static str {
        match self {
            AutoLevel::Off => "off",
            AutoLevel::Normal => "normal",
            AutoLevel::AllExceptLocked => "all_except_locked",
        }
    }
}

/// One project's setting: the project with this UUID at this canonical root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoEntry {
    pub project_id: uuid::Uuid,
    pub root: String,
    pub level: AutoLevel,
    #[serde(default = "default_countdown")]
    pub countdown_seconds: u32,
}

fn default_countdown() -> u32 {
    DEFAULT_COUNTDOWN
}

/// The file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoFile {
    pub version: u32,
    #[serde(default)]
    pub projects: Vec<AutoEntry>,
}

impl Default for AutoFile {
    fn default() -> Self {
        Self {
            version: AUTO_VERSION,
            projects: Vec::new(),
        }
    }
}

impl Versioned for AutoFile {
    const VERSION: u32 = AUTO_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// A project's auto setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoSetting {
    pub level: AutoLevel,
    pub countdown_seconds: u32,
}

impl Default for AutoSetting {
    fn default() -> Self {
        Self {
            level: AutoLevel::Off,
            countdown_seconds: DEFAULT_COUNTDOWN,
        }
    }
}

/// `<config_dir>/decisions-auto.json`.
pub fn auto_path(config_dir: &Path) -> PathBuf {
    config_dir.join(AUTO_FILE)
}

/// The file, read-only: `None` when it is missing or unusable (not a regular file, over 4 MiB, not JSON, another
/// version). Never moves or changes it.
fn read(config_dir: &Path) -> Option<AutoFile> {
    let bytes = persist::read_json_file(&auto_path(config_dir), Source::Config).ok()?;
    serde_json::from_slice::<AutoFile>(&bytes)
        .ok()
        .filter(|f| f.version == AUTO_VERSION)
}

/// The setting of the project `project` at canonical `root`: `off` without a config directory, a usable file or an
/// entry for exactly this UUID and root. A countdown out of range is clamped. Read-only.
pub fn load(config_dir: Option<&Path>, project: &uuid::Uuid, root: &Path) -> AutoSetting {
    let (Some(dir), Some(root)) = (config_dir, root.to_str()) else {
        return AutoSetting::default();
    };
    read(dir)
        .and_then(|f| {
            f.projects
                .into_iter()
                .find(|e| e.project_id == *project && e.root == root)
        })
        .map(|e| AutoSetting {
            level: e.level,
            countdown_seconds: e
                .countdown_seconds
                .clamp(COUNTDOWN_RANGE.0, COUNTDOWN_RANGE.1),
        })
        .unwrap_or_default()
}

/// One read-modify-write at a time.
static WRITE: Mutex<()> = Mutex::new(());

/// Records the user's setting for the project `project` at canonical `root` (Kodare's UI only, T-M7-04). `off` with
/// the default countdown removes the entry. The config directory is created when missing.
pub fn set(
    config_dir: &Path,
    project: &uuid::Uuid,
    root: &Path,
    setting: AutoSetting,
) -> AppResult<()> {
    let root = root
        .to_str()
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?;
    if !(COUNTDOWN_RANGE.0..=COUNTDOWN_RANGE.1).contains(&setting.countdown_seconds) {
        return Err(AppError::Invalid(format!(
            "the countdown must be {}..{} seconds",
            COUNTDOWN_RANGE.0, COUNTDOWN_RANGE.1
        )));
    }
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    crate::paths::create_private_dir(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    let file = auto_path(config_dir);
    let loaded = persist::load_app_state::<AutoFile>(&file, Source::Config);
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    let mut store = loaded.value;
    store
        .projects
        .retain(|e| !(e.project_id == *project && e.root == root));
    if setting != AutoSetting::default() {
        store.projects.push(AutoEntry {
            project_id: *project,
            root: root.to_owned(),
            level: setting.level,
            countdown_seconds: setting.countdown_seconds,
        });
    }
    persist::save_versioned_private(&file, &store)
}

/// Why a proposal may not be written (the CLI) or committed (Kodare): a stable code that callers match on, never the
/// English text (T-INV-49, WB-22). Serialised camelCase (`notYet`, …) for the IPC and `--json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IneligibleReason {
    /// The project's auto level is `off`.
    Off,
    /// The decision is not pending: answered, withdrawn, superseded or invalid.
    NotPending,
    /// The decision has a proposal already (one per decision, final).
    HasProposal,
    /// `requires_human: true`.
    RequiresHuman,
    /// A blocking decision at level `normal`.
    Blocking,
    /// Commit only: the decision changed after Kodare first showed it.
    EditedAfterSeen,
    /// Commit only: the user paused the proposal (in this window or another one).
    Paused,
    /// Commit only: the proposal has not been shown for the whole countdown yet (F-M6-01).
    NotYet,
}

impl IneligibleReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::NotPending => "notPending",
            Self::HasProposal => "hasProposal",
            Self::RequiresHuman => "requiresHuman",
            Self::Blocking => "blocking",
            Self::EditedAfterSeen => "editedAfterSeen",
            Self::Paused => "paused",
            Self::NotYet => "notYet",
        }
    }
}

/// Why Claude may not propose an answer: the code and a sentence for Claude.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ineligible {
    pub reason: IneligibleReason,
    pub message: String,
}

impl Ineligible {
    pub fn new(reason: IneligibleReason, message: impl Into<String>) -> Self {
        Self {
            reason,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for Ineligible {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// Whether Claude may propose an answer to `decision` at `level` now (§7.1): Ok, or why it may not.
pub fn eligible(level: AutoLevel, decision: &DecisionState) -> Result<(), Ineligible> {
    use IneligibleReason as R;
    if level == AutoLevel::Off {
        return Err(Ineligible::new(
            R::Off,
            "auto mode is off for this project: only the user answers its decisions (the level is set in Kodare, \
             Settings › Project)",
        ));
    }
    match decision.status {
        Status::Pending => {}
        Status::Answered => {
            return Err(Ineligible::new(
                R::NotPending,
                format!("{} is already answered", decision.id),
            ))
        }
        Status::Withdrawn | Status::Superseded => {
            return Err(Ineligible::new(
                R::NotPending,
                format!(
                    "{} is closed ({})",
                    decision.id,
                    status_word(decision.status)
                ),
            ))
        }
        Status::Invalid => {
            return Err(Ineligible::new(
                R::NotPending,
                format!("{} is invalid; run kodare-decision validate", decision.id),
            ))
        }
    }
    if let Some(p) = &decision.proposal {
        return Err(Ineligible::new(
            R::HasProposal,
            format!(
                "{} has a proposal already ({}); there is one proposal per decision and it is final",
                decision.id, p.file
            ),
        ));
    }
    if decision.requires_human {
        return Err(Ineligible::new(
            R::RequiresHuman,
            format!(
                "{} has requires_human: true; only the user answers it",
                decision.id
            ),
        ));
    }
    if level == AutoLevel::Normal && decision.priority != Some(Priority::Normal) {
        return Err(Ineligible::new(
            R::Blocking,
            format!(
                "{} is a blocking decision and the auto level is normal (non-blocking decisions only)",
                decision.id
            ),
        ));
    }
    Ok(())
}

fn status_word(s: Status) -> &'static str {
    match s {
        Status::Pending => "pending",
        Status::Answered => "answered",
        Status::Superseded => "superseded",
        Status::Withdrawn => "withdrawn",
        Status::Invalid => "invalid",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_unusable_and_other_projects_are_off() {
        let t = tempfile::tempdir().unwrap();
        let (id, root) = (uuid::Uuid::new_v4(), Path::new("/p"));
        assert_eq!(load(None, &id, root), AutoSetting::default());
        assert_eq!(load(Some(t.path()), &id, root).level, AutoLevel::Off);
        std::fs::write(auto_path(t.path()), "not json").unwrap();
        assert_eq!(load(Some(t.path()), &id, root).level, AutoLevel::Off);
        // Read-only: the unusable file is neither moved nor changed.
        assert_eq!(std::fs::read(auto_path(t.path())).unwrap(), b"not json");
        std::fs::remove_file(auto_path(t.path())).unwrap();

        let on = AutoSetting {
            level: AutoLevel::Normal,
            countdown_seconds: 30,
        };
        set(t.path(), &id, root, on).unwrap();
        assert_eq!(load(Some(t.path()), &id, root), on);
        // Another root or another UUID: off.
        assert_eq!(
            load(Some(t.path()), &id, Path::new("/q")).level,
            AutoLevel::Off
        );
        assert_eq!(
            load(Some(t.path()), &uuid::Uuid::new_v4(), root).level,
            AutoLevel::Off
        );
        // Back to off removes the entry.
        set(t.path(), &id, root, AutoSetting::default()).unwrap();
        let f: AutoFile =
            serde_json::from_slice(&std::fs::read(auto_path(t.path())).unwrap()).unwrap();
        assert!(f.projects.is_empty());
    }

    #[test]
    fn the_file_format() {
        let t = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4();
        std::fs::write(
            auto_path(t.path()),
            format!(
                r#"{{"version":1,"projects":[{{"projectId":"{id}","root":"/p","level":"all_except_locked","countdownSeconds":500}}]}}"#
            ),
        )
        .unwrap();
        assert_eq!(
            load(Some(t.path()), &id, Path::new("/p")),
            AutoSetting {
                level: AutoLevel::AllExceptLocked,
                countdown_seconds: 120
            }
        );
        assert!(set(
            t.path(),
            &id,
            Path::new("/p"),
            AutoSetting {
                level: AutoLevel::Normal,
                countdown_seconds: 2
            }
        )
        .is_err());
    }
}
