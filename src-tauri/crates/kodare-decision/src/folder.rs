//! The decisions folder a command works on: reading its derived state ([`Ctx::derive`]), the write gate
//! ([`Ctx::gate`], T-M6-03) and the project's auto level ([`Ctx::auto`], §7.1).

use kodare_core::platform::os::Canonical;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use kodare_core::decisions::archive;
use kodare_core::decisions::auto::{self, AutoSetting};
use kodare_core::decisions::gate::{self, Writable};
use kodare_core::decisions::seen;
use kodare_core::decisions::status::{self, Inbox};

use crate::locate::{self, Inputs, Location};
use crate::provenance::Records;

/// What every command gets: the folder found by [`locate`] and what it was found from.
pub struct Ctx {
    pub location: Location,
    pub cwd: PathBuf,
    pub config_dir: Option<PathBuf>,
    pub home: Option<PathBuf>,
}

/// The project whose auto level applies, and the level.
#[derive(Debug, Clone)]
pub struct Auto {
    pub setting: AutoSetting,
    /// The project's canonical root, when one was found for this folder.
    pub project: Option<PathBuf>,
    /// Why no project was found (the level is then `off`).
    pub note: Option<String>,
}

impl Auto {
    /// `auto: normal`, or `auto: off (why)` when no project was found.
    pub fn line(&self) -> String {
        match &self.note {
            Some(n) => format!("auto: {} ({n})", self.setting.level.as_str()),
            None => format!("auto: {}", self.setting.level.as_str()),
        }
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::json!({
            "level": self.setting.level,
            "countdownSeconds": self.setting.countdown_seconds,
            "project": self.project.as_ref().map(|p| p.display().to_string()),
            "note": self.note,
        })
    }
}

/// The AI workspace (canonical) and the decisions folder's name in it, for reading beneath the AI workspace.
fn split(decisions: &Path) -> Result<(PathBuf, PathBuf), String> {
    let (Some(parent), Some(name)) = (decisions.parent(), decisions.file_name()) else {
        return Err(format!(
            "{} is not a decisions folder inside an AI workspace",
            decisions.display()
        ));
    };
    let aiws = kodare_core::platform::os::canonicalize(parent).map_err(|e| {
        format!(
            "the decisions folder {} does not exist: its AI workspace {} cannot be read ({e})",
            decisions.display(),
            parent.display()
        )
    })?;
    Ok((aiws, PathBuf::from(name)))
}

/// The folder's state at `now` read beneath `root` (the folder holding it); `rel` is its name there (or empty).
pub fn derive_at(
    root: &Path,
    rel: &Path,
    now: SystemTime,
    project: Option<&Path>,
) -> Result<Inbox, String> {
    let cache = project.map(seen::load);
    status::derive(root, rel, now, cache.as_ref()).map_err(|e| {
        let shown = root.join(rel);
        match e.raw_os_error() {
            Some(libc::ENOENT) => format!(
                "the decisions folder {} does not exist; run \"Initialize structure\" for the AI workspace in Kodare",
                shown.display()
            ),
            _ => format!("the decisions folder {} cannot be read: {e}", shown.display()),
        }
    })
}

impl Ctx {
    pub fn decisions(&self) -> &Path {
        &self.location.decisions
    }

    /// The derived state of the folder now (read-only; the first-seen cache is read when the project is known, never
    /// written).
    pub fn derive(&self) -> Result<Inbox, String> {
        self.derive_at(SystemTime::now())
    }

    pub fn derive_at(&self, now: SystemTime) -> Result<Inbox, String> {
        let (root, rel) = split(self.decisions())
            .map_err(|why| format!("{why} ({})", self.location.source.describe()))?;
        let project = self.location.project.as_ref().map(|p| p.root.as_path());
        derive_at(&root, &rel, now, project)
            .map_err(|why| format!("{why} ({})", self.location.source.describe()))
    }

    /// The folder and its archive derived together (T-INV-50: `list --archived`, `show` of an archived decision).
    pub fn derive_all(&self) -> Result<Inbox, String> {
        let (root, rel) = split(self.decisions())
            .map_err(|why| format!("{why} ({})", self.location.source.describe()))?;
        let cache = self.location.project.as_ref().map(|p| seen::load(&p.root));
        archive::derive_all(&root, &rel, SystemTime::now(), cache.as_ref()).map_err(|e| {
            format!(
                "the decisions folder {} cannot be read: {e} ({})",
                self.decisions().display(),
                self.location.source.describe()
            )
        })
    }

    /// The refusal for a decision `id` the folder does not hold: archived (read-only, T-INV-50) or missing.
    pub fn no_decision(&self, inbox: &Inbox, id: &str) -> String {
        if inbox.archived.iter().any(|a| a == id) {
            format!(
                "{id} is archived (in {}/archive/); an archived decision is read-only — to reconsider it, create \
                 a new decision with `supersedes: [{id}]`",
                self.decisions().display()
            )
        } else {
            format!("no decision {id} in {}", self.decisions().display())
        }
    }

    /// The write gate: the AI workspace's lock taken shared (or Kodare holding it for this project) and the
    /// decisions folder opened. Keep the result alive until the last file is created.
    pub fn gate(&self) -> Result<Writable, String> {
        let got = match &self.location.project {
            Some(p) => gate::gate_external(&p.status, &p.id, &p.root),
            None => gate::gate_external_folder(self.decisions()),
        };
        got.map_err(|r| r.message())
    }

    /// The auto level (§7.1) of the project this folder belongs to: the project the folder was found through, or —
    /// with `--dir` / `$KODARE_AIWS` — the project above the current folder when its AI workspace's decisions folder
    /// is this one. Otherwise `off`. Read-only.
    pub fn auto(&self) -> Auto {
        let found = match &self.location.project {
            Some(p) => Ok((p.root.clone(), p.id)),
            None => self.project_for_folder(),
        };
        match found {
            Ok((root, id)) => Auto {
                setting: auto::load(self.config_dir.as_deref(), &id, &root),
                project: Some(root),
                note: None,
            },
            Err(note) => Auto {
                setting: AutoSetting::default(),
                project: None,
                note: Some(note),
            },
        }
    }

    /// This machine's answer records for the project the auto level was read for (the same project rule, §7.1):
    /// the provenance of each answer version (T-INV-49, SEC-12). Read-only.
    pub fn records(&self, auto: &Auto) -> Records {
        Records::load(
            auto.project.as_deref(),
            auto.note.as_deref(),
            self.config_dir.as_deref(),
        )
    }

    fn project_for_folder(&self) -> Result<(PathBuf, uuid::Uuid), String> {
        let inputs = Inputs {
            dir: None,
            env_aiws: None,
            env_project: None,
            cwd: &self.cwd,
            config_dir: self.config_dir.as_deref(),
            home: self.home.as_deref(),
        };
        let above = locate::project_above_cwd(&inputs)
            .map_err(|_| "no Kodare project at or above the current folder".to_owned())?;
        let same = match (same_folder(&above.decisions), same_folder(self.decisions())) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        };
        let project = above.project.filter(|_| same).ok_or_else(|| {
            "this decisions folder is not the one of the project above the current folder"
                .to_owned()
        })?;
        Ok((project.root, project.id))
    }
}

/// A folder's identity for comparison: its canonical parent and its name (it need not exist).
fn same_folder(path: &Path) -> Option<PathBuf> {
    if let Ok(c) = kodare_core::platform::os::canonicalize(path) {
        return Some(c);
    }
    Some(path.parent()?.canonical().ok()?.join(path.file_name()?))
}
