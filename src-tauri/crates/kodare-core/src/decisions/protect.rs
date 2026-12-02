//! Protocol files are read-only for Kodare's own file commands (T-M6-08, F-M6-03, D-180, D-184): editor save, Save
//! As, the untitled save, and the Explorer's new file / folder, rename, move, copy, duplicate, drop and trash never
//! change, replace, remove or create a `DEC-NNNNNN.*.yaml` protocol file ([`FileName::Protocol`]) in the AI
//! workspace's `decisions/` folder, and never rename, move or trash that folder. Those files are written only by
//! Claude Code (`kodare-decision` or by hand, as the README says) and by Kodare's decision view, each one created
//! exclusively and never changed (§2). `README.md`, `schema/` and any other file in the folder stay editable.
//!
//! The archive (`decisions/archive/`, §6a, T-INV-50) is Kodare's own: nothing in it — the folder itself, a year,
//! a decision's folder or a file — is changed, created, renamed, moved or trashed by these commands; only Kodare's
//! archive pass moves decisions into it.
//!
//! [`Protected`] names the folder for one guard root: the project's root when the AI workspace is a folder of the
//! project, else the AI workspace's own root (D-114). The checks compare canonical locations, so a link to the folder
//! or to a file in it does not get around them. They guard against the user's own accidental edits through Kodare
//! (REQ-DEC-07); the folder stays the agent's to write.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::archive::ARCHIVE_DIR;
use super::gate::DECISIONS_DIR;
use super::model::FileName;
use crate::aiws::context::Context;
use crate::aiws::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_entry, resolve_in_root, shown, RootKind};

/// The sentence every refusal starts with (F-M6-03).
pub const REFUSED: &str =
    "Decision files are written only by Claude Code and Kodare's decision view; they are never \
                           changed";

/// The decisions folder protected under one guard root; nothing when the AI workspace is not under that root, cannot
/// be read, or has no `decisions/` folder.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Protected {
    /// `<aiws>/decisions` as an entry (the AI workspace canonical, the last component not followed).
    entry: Option<PathBuf>,
    /// The folder's canonical location.
    folder: Option<PathBuf>,
}

impl Protected {
    /// Nothing protected.
    pub fn none() -> Self {
        Self::default()
    }

    /// The decisions folder of the project at `project_root` (canonical) whose AI workspace is `status`, for paths
    /// under the guard root of `kind`.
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

    /// The decisions folder of the AI workspace at `aiws` (canonical) under the guard root `root` (canonical).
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

    /// The protected folder (canonical), if any.
    pub fn folder(&self) -> Option<&Path> {
        self.folder.as_deref()
    }

    /// Whether `name` in the canonical folder `dir` is a protocol file of the protected folder, or anything in its
    /// archive.
    pub fn is_protocol_in(&self, dir: &Path, name: &OsStr) -> bool {
        self.folder.as_deref() == Some(dir) && (is_protocol_name(name) || name == ARCHIVE_DIR)
            || self.in_archive(dir)
    }

    /// Whether the canonical `path` is the archive folder or inside it.
    fn in_archive(&self, path: &Path) -> bool {
        self.folder
            .as_deref()
            .is_some_and(|f| path.starts_with(f.join(ARCHIVE_DIR)))
    }

    /// Refuses changing the existing entry `rel` of `root` itself (rename, move, trash): a protocol file of the
    /// folder, or the folder. Anything that cannot be resolved is left to the operation's own errors.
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

    /// Refuses writing the file `rel` of `root` (save, Save As, the untitled save, a restored backup): an existing
    /// protocol file (also through a link) or a new one in the folder.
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

    /// Refuses creating the entry `name` in the folder `dir` of `root` (new file or folder, the target of a rename,
    /// move, copy or drop) when it would be a protocol file of the folder.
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

/// A protocol file name (§2): `DEC-NNNNNN.decision.yaml`, `.answer.yaml`, `.answer.<n>.yaml`, `.closed.yaml`,
/// `.proposed.yaml`. Look-alikes (`bad_file_name`) and other names are not.
pub fn is_protocol_name(name: &OsStr) -> bool {
    name.to_str()
        .is_some_and(|n| matches!(FileName::parse(n), FileName::Protocol { .. }))
}

/// The refusal for an existing protocol file.
pub fn refused_existing(rel: &Path) -> AppError {
    AppError::NotWritable(format!(
        "{REFUSED} ({}). Answer or correct the decision in its decision view; Claude withdraws or supersedes it.",
        shown(rel)
    ))
}

/// The refusal for a new protocol file.
fn refused_new(rel: &Path) -> AppError {
    AppError::NotWritable(format!(
        "{REFUSED}: Kodare's file commands do not create {}. Answer a decision in its decision view.",
        shown(rel)
    ))
}
