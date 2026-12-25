//! The decisions folder a command works on: its state, the write gate and the project's answer
//! records.

use kodare_core::platform::os::Canonical;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use kodare_core::decisions::archive;
use kodare_core::decisions::gate::{self, Writable};
use kodare_core::decisions::seen;
use kodare_core::decisions::status::{self, Inbox};

use crate::provenance::Records;
use kodare_core::cli::locate::Location;
use kodare_core::cli::program::Surroundings;

/// What every command gets.
pub struct Ctx {
    pub location: Location,
    pub place: Surroundings,
}

/// For the answer records.
#[derive(Debug, Clone)]
pub struct Project {
    /// Canonical; None when no project was found for this folder.
    pub root: Option<PathBuf>,
    /// Why no project was found.
    pub note: Option<String>,
}

/// The AI workspace (canonical) and the decisions folder's name in it.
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

/// Beneath `root`, the folder holding it; `rel` is its name there, or empty.
pub fn derive_at(
    root: &Path,
    rel: &Path,
    now: SystemTime,
    project: Option<&Path>,
) -> Result<Inbox, String> {
    let cache = project.map(seen::load);
    status::derive(root, rel, now, cache.as_ref()).map_err(|e| {
        let shown = root.join(rel);
        match e.kind() {
            std::io::ErrorKind::NotFound => format!(
                "the decisions folder {} does not exist; choose \"Create folders\" in Kodare (Settings › Project)",
                shown.display()
            ),
            _ => format!("the decisions folder {} cannot be read: {e}", shown.display()),
        }
    })
}

impl Ctx {
    pub fn decisions(&self) -> &Path {
        &self.location.folder
    }

    /// Read-only: the first-seen cache is read when the project is known, never written.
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

    /// The folder and its archive together.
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

    /// Archived (read-only) or missing.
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

    /// Keep the result alive until the last file is created: it holds the AI workspace's lock.
    pub fn gate(&self) -> Result<Writable, String> {
        let got = match &self.location.project {
            Some(p) => gate::gate_external(&p.status, &p.id, &p.root),
            None => gate::gate_external_folder(self.decisions()),
        };
        got.map_err(|r| r.message())
    }

    /// The project the folder was found through; with `--dir` / `$KODARE_AIWS` the one above the
    /// current folder, when its decisions folder is this one.
    pub fn project(&self) -> Project {
        let found = match &self.location.project {
            Some(p) => Ok(p.root.clone()),
            None => self.project_for_folder().map(|(root, _)| root),
        };
        match found {
            Ok(root) => Project {
                root: Some(root),
                note: None,
            },
            Err(note) => Project {
                root: None,
                note: Some(note),
            },
        }
    }

    /// For the provenance of each answer version. Read-only.
    pub fn records(&self, project: &Project) -> Records {
        Records::load(
            project.root.as_deref(),
            project.note.as_deref(),
            self.place.config_dir(),
        )
    }

    fn project_for_folder(&self) -> Result<(PathBuf, uuid::Uuid), String> {
        let above = self
            .place
            .above_cwd("decisions")
            .map_err(|_| "no Kodare project at or above the current folder".to_owned())?;
        let same = match (same_folder(&above.folder), same_folder(self.decisions())) {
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

/// For comparison: its canonical parent and its name (it need not exist).
fn same_folder(path: &Path) -> Option<PathBuf> {
    if let Ok(c) = kodare_core::platform::os::canonicalize(path) {
        return Some(c);
    }
    Some(path.parent()?.canonical().ok()?.join(path.file_name()?))
}
