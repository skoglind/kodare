//! What Claude Code has not been told yet, the answered decisions, the tasks sent back or moved and the pictures judged
//! (`pty::followers::tell` decides which), kept in Kodare's config folder so that they are told after a restart too.

use kodare_core::files::create_private_dir;
use kodare_core::sync::lock;
use kodare_core::tasks::model::Status;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::persist::{load_to_change, save_versioned_private, Versioned};
use crate::pty::followers::drive::Handover;

/// What each project's Claude Code was asked last ([`Handover`]).
const HANDED: &str = "followed.json";

/// Per project.
const MAX_ITEMS: usize = 200;

/// Each has its own file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Decision,
    Task,
    Picture,
}

impl Kind {
    fn file(self) -> &'static str {
        match self {
            Kind::Decision => "decision-tell.json",
            Kind::Task => "task-tell.json",
            Kind::Picture => "picture-tell.json",
        }
    }
}

/// A task's status, set by the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Moved {
    pub from: Status,
    pub to: Status,
}

/// `version`: of a decision's answer or a picture's verdict; 1 for a task. `id`: a picture's is its name, in wire form.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Untold {
    pub id: String,
    pub version: u32,
    /// None for a task: it was sent back.
    #[serde(default)]
    pub moved: Option<Moved>,
}

impl Untold {
    pub fn new(id: impl Into<String>, version: u32) -> Self {
        Self {
            id: id.into(),
            version,
            moved: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Saved<T> {
    version: u32,
    /// By the project's UUID.
    projects: BTreeMap<String, T>,
}

impl<T> Default for Saved<T> {
    fn default() -> Self {
        Self {
            version: Self::VERSION,
            projects: BTreeMap::new(),
        }
    }
}

impl<T> Versioned for Saved<T> {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

trait Kept: Clone + PartialEq + Serialize + DeserializeOwned {}
impl<T: Clone + PartialEq + Serialize + DeserializeOwned> Kept for T {}

/// The config folder, for one writer at a time.
pub struct UntoldStore(Mutex<Option<PathBuf>>);

impl UntoldStore {
    pub fn new(config_dir: Option<PathBuf>) -> Self {
        Self(Mutex::new(config_dir))
    }

    /// Kodare's config folder.
    pub fn folder(&self) -> Option<PathBuf> {
        lock(&self.0).clone()
    }

    fn get<T: Kept>(&self, file: &str, project: &Uuid) -> AppResult<Option<T>> {
        let dir = lock(&self.0);
        let Some(dir) = dir.as_deref() else {
            return Ok(None);
        };
        let mut saved = load_to_change::<Saved<T>>(&dir.join(file))?;
        Ok(saved.projects.remove(&project.to_string()))
    }

    fn put<T: Kept>(&self, file: &str, project: &Uuid, of: Option<T>) -> AppResult<()> {
        let dir = lock(&self.0);
        let Some(dir) = dir.as_deref() else {
            return Ok(());
        };
        let file = dir.join(file);
        let before = load_to_change::<Saved<T>>(&file)?;
        let mut saved = before.clone();
        match of {
            Some(of) => saved.projects.insert(project.to_string(), of),
            None => saved.projects.remove(&project.to_string()),
        };
        if saved == before {
            return Ok(());
        }
        create_private_dir(dir).map_err(|e| AppError::io_at(dir, e))?;
        save_versioned_private(&file, &saved)
    }

    /// Fails when the file is there but cannot be read: what is in it must not be taken for nothing.
    pub fn read(&self, kind: Kind, project: &Uuid) -> AppResult<Vec<Untold>> {
        Ok(self.get(kind.file(), project)?.unwrap_or_default())
    }

    pub fn write(&self, kind: Kind, project: &Uuid, mut items: Vec<Untold>) -> AppResult<()> {
        items.truncate(MAX_ITEMS);
        let items = (!items.is_empty()).then_some(items);
        self.put(kind.file(), project, items)
    }

    /// One that cannot be read is as none: something may then be asked once more.
    pub fn handed(&self, project: &Uuid) -> Option<Handover> {
        self.get(HANDED, project).ok()?
    }

    pub fn hand_on(&self, project: &Uuid, all: &Handover) -> AppResult<()> {
        self.put(HANDED, project, Some(all.clone()))
    }
}
