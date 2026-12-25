//! Every change the file commands make goes through [`Writable`]. Its root is private, so a command
//! cannot change a file past the protection of the decisions folder or without the backup.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::drop::{import_protected, ImportResult};
use crate::aiws::AiwsStatus;
use crate::error::AppResult;
use crate::fs::backup::{self, Store};
use crate::fs::guard::{resolve_entry, resolve_in_root, Access, RootKind};
use crate::fs::write::{self, ExpectedBaseline, WriteOutcome};
use crate::fs::{ops, relpath};
use crate::platform::trash;
use kodare_core::decisions::protect::Protected;

/// A guard root that may be changed, the decisions folder protected under it, and where its backups
/// go. Paths are relative to the root; returned paths are wire paths.
pub struct Writable {
    root: PathBuf,
    protected: Protected,
    backups: Store,
}

impl Writable {
    /// `status`: the project's AI workspace now; an unusable one is refused as a root.
    pub fn of(
        project: &Path,
        kind: RootKind,
        status: &AiwsStatus,
        backups: Store,
    ) -> AppResult<Self> {
        Ok(Self {
            root: crate::aiws::select_root(project, kind, Access::Write, || status.clone())?,
            protected: Protected::of(project, kind, status),
            backups,
        })
    }

    /// `no_backup`: for the one save the user confirmed after a backup failed.
    pub fn write_file(
        &self,
        rel: &Path,
        content: &str,
        expected: Option<&ExpectedBaseline>,
        force: bool,
        no_backup: bool,
    ) -> AppResult<WriteOutcome> {
        self.protected.check_write(&self.root, rel)?;
        let backups = (!no_backup).then_some(&self.backups);
        write::write_file_backed_up(&self.root, rel, content, expected, force, backups)
    }

    pub fn create_file(&self, dir: &Path, name: &str) -> AppResult<String> {
        self.protected
            .check_new(&self.root, dir, OsStr::new(name))?;
        ops::create_file(&self.root, dir, name)
    }

    pub fn create_dir(&self, dir: &Path, name: &str) -> AppResult<String> {
        self.protected
            .check_new(&self.root, dir, OsStr::new(name))?;
        ops::create_dir(&self.root, dir, name)
    }

    /// Within its folder; the backups follow.
    pub fn rename(&self, rel: &Path, new_name: &str) -> AppResult<String> {
        self.protected.check_entry(&self.root, rel)?;
        let parent = rel.parent().unwrap_or(Path::new(""));
        self.protected
            .check_new(&self.root, parent, OsStr::new(new_name))?;
        let to = ops::rename(&self.root, rel, new_name)?;
        self.backups_follow(rel, &to);
        Ok(to)
    }

    /// Into the folder `to_dir`; the backups follow.
    pub fn move_to(&self, rel: &Path, to_dir: &Path) -> AppResult<String> {
        self.protected.check_entry(&self.root, rel)?;
        if let Some(name) = rel.file_name() {
            self.protected.check_new(&self.root, to_dir, name)?;
        }
        let to = ops::move_entry(&self.root, rel, to_dir)?;
        self.backups_follow(rel, &to);
        Ok(to)
    }

    fn backups_follow(&self, from: &Path, to: &str) {
        self.backups.follow_rename(
            &backup::project_scope(&self.root),
            from,
            &relpath::decode(to).unwrap_or_else(|_| PathBuf::from(to)),
        );
    }

    /// Into the folder `to_dir`; next to the original it gets a duplicate name.
    pub fn copy_to(&self, rel: &Path, to_dir: &Path) -> AppResult<ops::Copied> {
        if let (Some(name), Ok(entry), Ok(dest)) = (
            rel.file_name(),
            resolve_entry(&self.root, rel),
            resolve_in_root(&self.root, to_dir),
        ) {
            // A duplicate name is no protocol file's, so only the archive refuses it.
            let name = if dest == entry.parent {
                ops::duplicate_name(name, 1, false)
            } else {
                name.to_owned()
            };
            self.protected.check_new(&self.root, to_dir, &name)?;
        }
        ops::copy(&self.root, rel, to_dir)
    }

    /// Next to it, under a free name.
    pub fn duplicate(&self, rel: &Path) -> AppResult<ops::Copied> {
        self.copy_to(rel, rel.parent().unwrap_or(Path::new("")))
    }

    /// Files dropped from outside, into the folder `to_dir`.
    pub fn import(
        &self,
        to_dir: &Path,
        sources: &[PathBuf],
        progress: &mut dyn FnMut(u64, u64),
    ) -> AppResult<ImportResult> {
        import_protected(&self.root, to_dir, sources, &self.protected, progress)
    }

    /// `data_home`: `$XDG_DATA_HOME`, which holds the home trash.
    pub fn trash(&self, rel: &Path, data_home: &Path) -> AppResult<()> {
        self.protected.check_entry(&self.root, rel)?;
        trash::trash(&self.root, rel, data_home)
    }
}
