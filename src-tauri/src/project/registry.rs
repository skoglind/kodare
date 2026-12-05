//! Registry of open projects (REQ-PRJ-01, REQ-PRJ-04) and `.kodare/` lifecycle (REQ-PER-01..03, REQ-PER-09). The
//! names and the creation of `.kodare/` live in [`kodare_core::project::registry`] (T-DEC-01) and are re-exported
//! here; opening a project (which writes `project.json`) stays in the app.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

use super::state::{ProjectFile, ProjectState};
use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned, Source};

pub use kodare_core::project::registry::*;

#[derive(Debug, Clone)]
struct Project {
    root: PathBuf,
    project_id: uuid::Uuid,
    /// False when `.kodare/` cannot be used; state is then kept in memory only.
    persistent: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    /// Session id used by all later IPC calls for this project.
    pub id: String,
    pub root: String,
    pub name: String,
    pub project_id: uuid::Uuid,
    pub persistent: bool,
    /// True when the root was already open; `state` is then `None` and the frontend activates the existing tab.
    pub already_open: bool,
    pub state: Option<ProjectState>,
    pub notices: Vec<String>,
}

pub struct Registry {
    projects: Mutex<HashMap<String, Project>>,
    /// Kodare's config folder, whose global settings decide whether a new folder gets the Kodare layout. The app
    /// passes `paths::config_dir()`; tests pass a folder of their own (or none), never the user's (TASK-000115).
    config_dir: Option<PathBuf>,
}

impl Registry {
    pub fn new(config_dir: Option<PathBuf>) -> Self {
        Self {
            projects: Mutex::default(),
            config_dir,
        }
    }

    /// Opens (or finds) the project whose canonical root is `path`. `path` must be absolute (relative paths are
    /// resolved by the caller, e.g. the CLI, against the right working directory).
    ///
    /// File I/O happens without holding the registry lock; the dedupe check is repeated before inserting.
    pub fn open(&self, path: &Path) -> AppResult<OpenResult> {
        if !path.is_absolute() {
            return Err(AppError::Invalid(format!(
                "project path must be absolute: {}",
                path.display()
            )));
        }
        let root = canonical_dir(path)?;
        let root_str = root
            .to_str()
            .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?
            .to_owned();
        let name = display_name(&root);

        if let Some(found) = self.find_open(&root, &root_str, &name) {
            return Ok(found);
        }
        let (file, persistent, notices) = load_project(&root, self.config_dir.as_deref());

        let mut projects = self
            .projects
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(found) = find_in(&projects, &root, &root_str, &name) {
            return Ok(found); // opened concurrently while we were loading
        }
        let id = uuid::Uuid::new_v4().to_string();
        projects.insert(
            id.clone(),
            Project {
                root,
                project_id: file.project_id,
                persistent,
            },
        );
        Ok(OpenResult {
            id,
            root: root_str,
            name,
            project_id: file.project_id,
            persistent,
            already_open: false,
            state: Some(file.state),
            notices,
        })
    }

    /// Saves frontend state to `.kodare/project.json`, keeping version and project identity backend-owned.
    /// `.kodare/` is re-checked first: recreated if it was deleted, refused if it was replaced by a symlink.
    pub fn save(&self, id: &str, state: ProjectState) -> AppResult<()> {
        let p = self.get(id)?;
        if !p.persistent {
            return Err(AppError::NotWritable(format!(
                "project state for {} cannot be saved",
                p.root.display()
            )));
        }
        prepare_project_kodare_dir(&p.root)?;
        let file = ProjectFile {
            project_id: p.project_id,
            state,
            ..ProjectFile::default()
        };
        save_versioned(&p.root.join(KODARE_DIR).join(PROJECT_FILE), &file)
    }

    pub fn close(&self, id: &str) -> AppResult<()> {
        self.projects
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(id)
            .map(|_| ())
            .ok_or(AppError::UnknownProject)
    }

    /// Every open project: its session id and canonical root.
    pub fn roots(&self) -> Vec<(String, PathBuf)> {
        self.projects
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .map(|(id, p)| (id.clone(), p.root.clone()))
            .collect()
    }

    /// Canonical root of an open project.
    pub fn root(&self, id: &str) -> AppResult<PathBuf> {
        Ok(self.get(id)?.root)
    }

    /// The UUID of an open project (`.kodare/project.json`, REQ-PER-02).
    pub fn project_id(&self, id: &str) -> AppResult<uuid::Uuid> {
        Ok(self.get(id)?.project_id)
    }

    fn get(&self, id: &str) -> AppResult<Project> {
        self.projects
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or(AppError::UnknownProject)
    }

    fn find_open(&self, root: &Path, root_str: &str, name: &str) -> Option<OpenResult> {
        find_in(
            &self
                .projects
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
            root,
            root_str,
            name,
        )
    }
}

fn find_in(
    projects: &HashMap<String, Project>,
    root: &Path,
    root_str: &str,
    name: &str,
) -> Option<OpenResult> {
    projects
        .iter()
        .find(|(_, p)| p.root == root)
        .map(|(id, p)| OpenResult {
            id: id.clone(),
            root: root_str.to_owned(),
            name: name.to_owned(),
            project_id: p.project_id,
            persistent: p.persistent,
            already_open: true,
            state: None,
            notices: vec![],
        })
}

/// Loads `.kodare/project.json` and decides whether state can be persisted (AC-M1-15..17, AC-M1-25).
/// Existing state is read even when `.kodare/` is not writable, unless `.kodare` is not a real directory.
fn load_project(root: &Path, config_dir: Option<&Path>) -> (ProjectFile, bool, Vec<String>) {
    let mut notices = Vec::new();
    let dir = root.join(KODARE_DIR);
    // A folder opened for the first time gets the Kodare layout (TASK-000078, D-321): `.kodare/` is its AI
    // workspace, and nothing of Kodare's is in Git until the user shares it. Existing projects keep theirs.
    let global_default = kodare_core::settings::load(config_dir, None)
        .settings
        .ai_workspace
        .default_from_global;
    let prepared = if kodare_core::project::layout::is_new_project(root, global_default) {
        kodare_core::project::layout::prepare_new(root)
    } else {
        prepare_project_kodare_dir(root)
    };
    let mut problem = prepared.err().map(|e| e.to_string());
    let mut file = ProjectFile::default();
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        let path = dir.join(PROJECT_FILE);
        let loaded = load_app_state::<ProjectFile>(&path, Source::Project);
        notices.extend(loaded.notice);
        file = loaded.value;
        // Keep the identity of a file that was rejected (corrupt format, newer version) when it is recoverable.
        if let Some(id) = loaded
            .salvage
            .as_ref()
            .and_then(|v| v.get("projectId"))
            .and_then(|v| v.as_str())
            .and_then(|s| uuid::Uuid::parse_str(s).ok())
        {
            file.project_id = id;
        }
        if !loaded.writable && problem.is_none() {
            // It could not be moved aside, or a newer Kodare wrote it (T-INV-21, D-199): either way it stays.
            problem = Some("the existing project.json is kept as it is".into());
        }
        if problem.is_none() {
            // Written on every open so a new or recovered identity is on disk from the first open (AC-M1-25).
            if let Err(e) = save_versioned(&path, &file) {
                problem = Some(e.to_string());
            }
        }
    }
    if let Some(p) = &problem {
        notices.push(format!(
            "Project state for {} cannot be saved ({p}). Layout and tabs will not persist.",
            root.display()
        ));
    }
    (file, problem.is_none(), notices)
}

fn canonical_dir(path: &Path) -> AppResult<PathBuf> {
    let root = kodare_core::platform::os::canonicalize(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => AppError::NotFound(path.display().to_string()),
        _ => AppError::io_at(path, e),
    })?;
    if !root.is_dir() {
        return Err(AppError::NotADirectory(root.display().to_string()));
    }
    Ok(root)
}

fn display_name(root: &Path) -> String {
    root.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.display().to_string())
}

#[cfg(test)]
mod poison_tests {
    use super::*;

    #[test]
    fn a_panic_while_the_registry_is_locked_leaves_it_working() {
        // STAB-14: a command that panics holding the lock must not take every later command down with it.
        let registry = std::sync::Arc::new(Registry::new(None));
        let held = registry.clone();
        let _ = std::thread::spawn(move || {
            let _guard = held.projects.lock().unwrap();
            panic!("a bug in a command");
        })
        .join();
        assert!(registry.projects.is_poisoned());
        assert!(registry.roots().is_empty());
    }
}
