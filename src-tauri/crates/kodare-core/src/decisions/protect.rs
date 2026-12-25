//! Protocol files and the archive are read-only for Kodare's own file commands, which guards
//! against the user's accidental edits; the folder stays the agent's to write. `README.md`,
//! `schema/` and other files stay editable. Canonical locations are compared, so a link does not
//! get around it.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::archive::ARCHIVE_DIR;
use super::gate::DECISIONS_DIR;
use super::model::FileName;
use crate::aiws::context::Context;
use crate::aiws::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_entry, resolve_in_root, shown, RootKind};

/// Every refusal starts with it.
pub const REFUSED: &str =
    "Decision files are written only by the agent and Kodare's decision view; they are never \
                           changed";

/// Under one guard root; nothing when the AI workspace is not under that root, cannot be read, or
/// has no `decisions/` folder.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Protected {
    /// `<aiws>/decisions` as an entry: the last component is not followed.
    entry: Option<PathBuf>,
    /// Canonical.
    folder: Option<PathBuf>,
}

impl Protected {
    pub fn none() -> Self {
        Self::default()
    }

    /// For paths under the guard root of `kind`.
    pub fn of(project_root: &Path, kind: RootKind, status: &AiwsStatus) -> Self {
        let Some(base) = Context::of(project_root, status.clone()).base else {
            return Self::none();
        };
        if base.kind != kind {
            return Self::none();
        }
        let aiws = if base.rel.as_os_str().is_empty() {
            Ok(base.root.clone())
        } else {
            resolve_in_root(&base.root, &base.rel)
        };
        let Ok(aiws) = aiws else {
            return Self::none();
        };
        Self::at(&base.root, &aiws)
    }

    /// Both canonical: the AI workspace, and the guard root.
    pub fn at(root: &Path, aiws: &Path) -> Self {
        let entry = aiws.join(DECISIONS_DIR);
        let Ok(rel) = entry.strip_prefix(root) else {
            return Self::none();
        };
        match resolve_in_root(root, rel) {
            Ok(folder) if folder.is_dir() => Self {
                entry: Some(entry),
                folder: Some(folder),
            },
            _ => Self::none(),
        }
    }

    /// Canonical.
    pub fn folder(&self) -> Option<&Path> {
        self.folder.as_deref()
    }

    /// Or anything in the archive. `dir`: canonical.
    pub fn is_protocol_in(&self, dir: &Path, name: &OsStr) -> bool {
        self.folder.as_deref() == Some(dir) && (is_protocol_name(name) || name == ARCHIVE_DIR)
            || self.in_archive(dir)
    }

    /// Or the archive folder itself. `path`: canonical.
    fn in_archive(&self, path: &Path) -> bool {
        self.folder
            .as_deref()
            .is_some_and(|f| path.starts_with(f.join(ARCHIVE_DIR)))
    }

    /// For rename, move and trash of `rel` itself, the folder included. What cannot be resolved is
    /// left to the operation's own errors.
    pub fn check_entry(&self, root: &Path, rel: &Path) -> AppResult<()> {
        if self.folder.is_none() {
            return Ok(());
        }
        let Ok(entry) = resolve_entry(root, rel) else {
            return Ok(());
        };
        if self.is_protocol_in(&entry.parent, &entry.name) {
            return Err(refused_existing(rel));
        }
        if self.entry.as_deref() == Some(entry.path.as_path())
            || self.folder.as_deref() == Some(entry.path.as_path())
            || self.in_archive(&entry.path)
            || self.in_archive(&entry.parent)
        {
            return Err(AppError::NotWritable(format!(
                "{} holds the decisions and their answers; it cannot be renamed, moved or trashed from Kodare. \
                 {REFUSED}.",
                shown(rel)
            )));
        }
        Ok(())
    }

    /// For writing the file `rel`: an existing protocol file, also through a link, or a new one in
    /// the folder.
    pub fn check_write(&self, root: &Path, rel: &Path) -> AppResult<()> {
        if self.folder.is_none() {
            return Ok(());
        }
        if let Ok(path) = resolve_in_root(root, rel) {
            return match (path.parent(), path.file_name()) {
                (Some(dir), Some(name)) if self.is_protocol_in(dir, name) => {
                    Err(refused_existing(rel))
                }
                _ => Ok(()),
            };
        }
        let (Some(parent), Some(name)) = (rel.parent(), rel.file_name()) else {
            return Ok(());
        };
        self.check_new(root, parent, name)
    }

    /// For a new file or folder, and the target of a rename, move, copy or drop.
    pub fn check_new(&self, root: &Path, dir: &Path, name: &OsStr) -> AppResult<()> {
        if self.folder.is_none() {
            return Ok(());
        }
        match resolve_in_root(root, dir) {
            Ok(canonical) if self.is_protocol_in(&canonical, name) => {
                Err(refused_new(&dir.join(name)))
            }
            _ => Ok(()),
        }
    }
}

/// Look-alikes and other names are not.
pub fn is_protocol_name(name: &OsStr) -> bool {
    name.to_str()
        .is_some_and(|n| matches!(FileName::parse(n), FileName::Protocol { .. }))
}

pub fn refused_existing(rel: &Path) -> AppError {
    AppError::NotWritable(format!(
        "{REFUSED} ({}). Answer or correct the decision in its decision view; the agent withdraws or supersedes it.",
        shown(rel)
    ))
}

fn refused_new(rel: &Path) -> AppError {
    AppError::NotWritable(format!(
        "{REFUSED}: Kodare's file commands do not create {}. Answer a decision in its decision view.",
        shown(rel)
    ))
}
