//! The open projects, and `project.json` as one opens.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

use super::state::{ProjectFile, ProjectState};
use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, read_json_file, save_versioned, Source};

use kodare_core::project::held;
pub use kodare_core::project::registry::*;

#[derive(Debug, Clone)]
struct Project {
    root: PathBuf,
    project_id: uuid::Uuid,
    /// False when `.kodare/` cannot be used; state is then kept in memory only.
    persistent: bool,
    /// Of a folder in which nothing is written ([`held`]); it is written once the user trusts it.
    waiting: Option<ProjectState>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    /// The session id all later IPC calls use.
    pub id: String,
    pub root: String,
    pub name: String,
    pub project_id: uuid::Uuid,
    pub persistent: bool,
    /// The page knows by the id.
    #[serde(skip)]
    pub already_open: bool,
    pub state: ProjectState,
    pub notices: Vec<String>,
}

#[derive(Default)]
pub struct Registry {
    projects: Mutex<HashMap<String, Project>>,
}

impl Registry {
    /// `path` must be absolute. File I/O happens without holding the registry lock, so the check
    /// for an open project is repeated before inserting.
    pub fn open(&self, path: &Path) -> AppResult<OpenResult> {
        self.open_with(path, |_, _| true)
    }

    /// As [`Self::open`], but nothing is written in the folder unless `may_write` says so of its UUID
    /// and canonical root: it is held until [`Self::let_go`].
    pub fn open_with(
        &self,
        path: &Path,
        may_write: impl FnOnce(&uuid::Uuid, &Path) -> bool,
    ) -> AppResult<OpenResult> {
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
            return Ok(self.with_stored_state(found, &root));
        }
        let seen = look_at_project(&root);
        let (file, persistent, notices, waiting) = if may_write(&seen.project_id, &root) {
            let (file, persistent, notices) = load_project(&root);
            (file, persistent, notices, None)
        } else {
            let state = seen.state.clone();
            (seen, true, Vec::new(), Some(state))
        };

        let mut projects = lock(&self.projects);
        if let Some(found) = find_in(&projects, &root, &root_str, &name) {
            drop(projects);
            return Ok(self.with_stored_state(found, &root)); // opened by someone else while we were loading
        }
        if waiting.is_some() {
            held::hold(&root);
        }
        let id = uuid::Uuid::new_v4().to_string();
        projects.insert(
            id.clone(),
            Project {
                root,
                project_id: file.project_id,
                persistent,
                waiting,
            },
        );
        Ok(OpenResult {
            id,
            root: root_str,
            name,
            project_id: file.project_id,
            persistent,
            already_open: false,
            state: file.state,
            notices,
        })
    }

    /// Version and identity stay the backend's. `.kodare/` is recreated if it was deleted, refused
    /// if it was replaced by a link.
    pub fn save(&self, id: &str, state: ProjectState) -> AppResult<()> {
        let p = {
            let mut projects = lock(&self.projects);
            let p = projects.get_mut(id).ok_or(AppError::UnknownProject)?;
            if p.waiting.is_some() {
                p.waiting = Some(state);
                return Ok(());
            }
            p.clone()
        };
        if !p.persistent {
            return Err(AppError::NotWritable(format!(
                "project state for {} cannot be saved",
                p.root.display()
            )));
        }
        kodare_core::project::layout::prepare(&p.root)?;
        let file = ProjectFile {
            project_id: p.project_id,
            state,
            ..ProjectFile::default()
        };
        save_versioned(&p.root.join(KODARE_DIR).join(PROJECT_FILE), &file)
    }

    /// The user trusts the folder: its `.kodare/` is made as at any first open, with the identity and
    /// the state the project has. Returns what went wrong; nothing happens to one that is not held.
    pub fn let_go(&self, id: &str) -> AppResult<Vec<String>> {
        let Some((root, project_id, mut state)) = self.waiting(id)? else {
            return Ok(Vec::new());
        };
        held::let_go(&root);
        let file = |state: &ProjectState| ProjectFile {
            project_id,
            state: state.clone(),
            ..ProjectFile::default()
        };
        let (_, persistent, mut notices) = load_project_as(&root, Some(file(&state)));
        // What is saved meanwhile goes on waiting, or the older state would be written over it.
        while let Some(newer) = self.let_go_with(id, &state, persistent)? {
            let path = root.join(KODARE_DIR).join(PROJECT_FILE);
            if let Err(e) = save_versioned(&path, &file(&newer)) {
                notices.push(e.to_string());
            }
            state = newer;
        }
        Ok(notices)
    }

    /// Of a project that is held: its root, identity and state.
    fn waiting(&self, id: &str) -> AppResult<Option<(PathBuf, uuid::Uuid, ProjectState)>> {
        let projects = lock(&self.projects);
        let p = projects.get(id).ok_or(AppError::UnknownProject)?;
        let state = p.waiting.clone();
        Ok(state.map(|state| (p.root.clone(), p.project_id, state)))
    }

    /// Ends the wait when `written` is still the state that waits, or it could not be written; else the newer one.
    fn let_go_with(
        &self,
        id: &str,
        written: &ProjectState,
        persistent: bool,
    ) -> AppResult<Option<ProjectState>> {
        let mut projects = lock(&self.projects);
        let p = projects.get_mut(id).ok_or(AppError::UnknownProject)?;
        p.persistent = persistent;
        let newer = p.waiting.as_ref().filter(|w| persistent && *w != written);
        if let Some(newer) = newer {
            return Ok(Some(newer.clone()));
        }
        p.waiting = None;
        Ok(None)
    }

    pub fn close(&self, id: &str) -> AppResult<()> {
        let closed = lock(&self.projects)
            .remove(id)
            .ok_or(AppError::UnknownProject)?;
        held::let_go(&closed.root);
        Ok(())
    }

    /// Session ids and canonical roots.
    pub fn roots(&self) -> Vec<(String, PathBuf)> {
        lock(&self.projects)
            .iter()
            .map(|(id, p)| (id.clone(), p.root.clone()))
            .collect()
    }

    pub fn root(&self, id: &str) -> AppResult<PathBuf> {
        Ok(self.get(id)?.root)
    }

    /// The UUID in `.kodare/project.json`.
    pub fn project_id(&self, id: &str) -> AppResult<uuid::Uuid> {
        Ok(self.get(id)?.project_id)
    }

    /// What an open project's AI workspace is resolved from.
    pub fn at(&self, id: &str) -> AppResult<crate::aiws::At<'static>> {
        let project = self.get(id)?;
        Ok(crate::aiws::At::here(project.root, project.project_id))
    }

    fn get(&self, id: &str) -> AppResult<Project> {
        lock(&self.projects)
            .get(id)
            .cloned()
            .ok_or(AppError::UnknownProject)
    }

    /// As `project.json` holds it now, read without writing: a reloaded page takes the project over
    /// with its session id and this state.
    fn with_stored_state(&self, mut found: OpenResult, root: &Path) -> OpenResult {
        if let Some(state) = self.get(&found.id).ok().and_then(|p| p.waiting) {
            found.state = state;
            return found;
        }
        let path = root.join(KODARE_DIR).join(PROJECT_FILE);
        if fs::symlink_metadata(root.join(KODARE_DIR)).is_ok_and(|m| m.is_dir()) {
            found.state = load_app_state::<ProjectFile>(&path, Source::Project)
                .value
                .state;
        }
        found
    }

    fn find_open(&self, root: &Path, root_str: &str, name: &str) -> Option<OpenResult> {
        find_in(&lock(&self.projects), root, root_str, name)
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
            state: ProjectState::default(),
            notices: vec![],
        })
}

/// Writes, moves and creates nothing. Without a usable file: a new identity.
fn look_at_project(root: &Path) -> ProjectFile {
    let real = fs::symlink_metadata(root.join(KODARE_DIR)).is_ok_and(|m| m.is_dir());
    let mut file = real
        .then(|| read_json_file(&root.join(KODARE_DIR).join(PROJECT_FILE), Source::Project).ok())
        .flatten()
        .and_then(|bytes| serde_json::from_slice::<ProjectFile>(&bytes).ok())
        .unwrap_or_default();
    if let Some(id) = kodare_core::project::lookup(root) {
        file.project_id = id;
    }
    file
}

/// Existing state is read even when `.kodare/` is not writable, unless it is not a real folder.
fn load_project(root: &Path) -> (ProjectFile, bool, Vec<String>) {
    load_project_as(root, None)
}

/// `known`: what the project has been open with, instead of what its file says.
fn load_project_as(root: &Path, known: Option<ProjectFile>) -> (ProjectFile, bool, Vec<String>) {
    let mut notices = Vec::new();
    let dir = root.join(KODARE_DIR);
    let mut problem = kodare_core::project::layout::prepare(root)
        .err()
        .map(|e| e.to_string());
    let mut file = ProjectFile::default();
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        let path = dir.join(PROJECT_FILE);
        let loaded = load_app_state::<ProjectFile>(&path, Source::Project);
        notices.extend(loaded.notice);
        file = loaded.value;
        // Keep the identity of a file that was rejected (corrupt, or from a newer version) when it
        // is recoverable.
        if let Some(id) = loaded
            .salvage
            .as_ref()
            .and_then(|v| v.get("projectId"))
            .and_then(|v| v.as_str())
            .and_then(|s| uuid::Uuid::parse_str(s).ok())
        {
            file.project_id = id;
        }
        if let Some(known) = known {
            file = known;
        }
        if !loaded.writable && problem.is_none() {
            // It could not be moved aside, or a newer Kodare wrote it: either way it stays.
            problem = Some("the existing project.json is kept as it is".into());
        }
        if problem.is_none() {
            // On every open, so a new or recovered identity is on disk from the first one.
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
mod tests {
    use super::*;

    #[test]
    fn a_state_saved_while_the_folder_is_let_go_is_the_one_that_is_kept() {
        let t = tempfile::tempdir().unwrap();
        let registry = Registry::default();
        let id = registry.open_with(t.path(), |_, _| false).unwrap().id;
        let state = |n: u32| ProjectState {
            view: Some(n.into()),
            ..ProjectState::default()
        };
        registry.save(&id, state(1)).unwrap();
        // It was read, and is being written, when the next one comes.
        let (_, _, written) = registry.waiting(&id).unwrap().unwrap();
        registry.save(&id, state(2)).unwrap();
        let newer = registry.let_go_with(&id, &written, true).unwrap();
        assert_eq!(newer, Some(state(2)));
        assert_eq!(registry.let_go_with(&id, &state(2), true).unwrap(), None);
        assert_eq!(registry.waiting(&id).unwrap(), None);
    }
}
