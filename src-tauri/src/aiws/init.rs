//! "Initialize structure" (T-M5-05, REQ-AIW-09, AC-M5-10): creates the standard folders and Kodare's own templates
//! ([`crate::managed::templates`], D-120) in the project's AI workspace, never overwriting anything, idempotently, and
//! reports what it created and what it left alone.
//!
//! - Only in state `ok` (D-112, D-125): a missing AI workspace is created first by `aiws_create` (T-M5-04); a
//!   read-only, unconfirmed or otherwise unusable one is refused with its state, and nothing is looked at.
//! - Every path stays inside the AI workspace: its canonical folder is the guard's root for every step (inside the
//!   project resolved through the project's guard, outside it through [`crate::fs::guard::aiws_root`], T-M5-02), and
//!   it must still be where the status found it.
//! - Nothing is followed or replaced: a folder is created with `mkdir`; a link, or anything that is not a folder, at
//!   a folder's path is reported and what belongs beneath it is skipped. A template is created exclusively
//!   (`O_CREAT | O_EXCL | O_NOFOLLOW`); something already at its path is compared, never written: identical
//!   (`existing`), an older stamp of the same template (`newerAvailable`), or the user's (`userFiles`, with why).
//! - A failure (no permission, disk full) is an error naming the first path that failed, and what this run created
//!   is removed again (files, then the folders left empty), so nothing partial is left.
//! - The owner marker is written afterwards by the caller (D-117, D-128; best effort as after Create, D-129).
//! - In the Kodare layout (the AI workspace is the project's `.kodare/`, TASK-000079) the layout's folders and their
//!   `INDEX.md` files are created instead ([`templates::set_for`]).

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::resolve::State;
use super::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::fs::beneath;
use crate::fs::guard::{aiws_root, resolve_in_root, shown, Access, RootKind};
use crate::fs::relpath;
use crate::managed::templates::{self, Found, Template};

/// Why something at a template's or a folder's path was left alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kept {
    /// A file whose content is not the template's (or larger than any template).
    Differs,
    /// A symbolic link: not followed.
    Link,
    /// Something that is not a regular file (a folder, a device, a pipe) where a template belongs.
    NotAFile,
    /// Something that is not a folder where a folder belongs; nothing beneath it was created.
    NotAFolder,
    /// A file that cannot be read (no permission).
    Unreadable,
}

/// An existing entry left unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserFile {
    pub path: String,
    pub reason: Kept,
}

/// A template on disk with an older stamp than the bundled one (left unchanged).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewerAvailable {
    pub path: String,
    pub on_disk: u32,
    pub bundled: u32,
}

/// What "Initialize structure" did (`aiws_init_structure`). Paths are wire paths relative to `root`: the project's
/// when the AI workspace is inside it (D-114), else the AI workspace's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitReport {
    pub root: RootKind,
    pub created_dirs: Vec<String>,
    pub created_files: Vec<String>,
    /// Templates already there unchanged (and the worklog, which is the user's from its creation on).
    pub existing: Vec<String>,
    pub user_files: Vec<UserFile>,
    pub newer_available: Vec<NewerAvailable>,
}

/// The canonical AI workspace folder, the root kind its paths are reported under, and its wire prefix.
fn base(status: &AiwsStatus, root: &Path) -> AppResult<(PathBuf, RootKind, PathBuf)> {
    let path = &status.path;
    match status.state {
        State::Ok => {}
        State::NotWritable => {
            return Err(AppError::NotWritable(format!(
                "the AI workspace {path} is read-only; nothing was created"
            )))
        }
        state => {
            return Err(AppError::Unavailable(format!(
                "the AI workspace {path} cannot be used ({}); nothing was created",
                super::marker::state_text(state)
            )))
        }
    }
    if !status.inside_root {
        let base = aiws_root(root, status, Access::Write)?;
        return Ok((base, RootKind::AiWorkspace, PathBuf::new()));
    }
    let rel = status
        .abs
        .strip_prefix(root)
        .map_err(|_| AppError::OutsideRoot(path.clone()))?;
    let base = resolve_in_root(root, rel)?;
    if !base.is_dir() {
        return Err(AppError::NotADirectory(path.clone()));
    }
    if base != status.canonical {
        return Err(AppError::Unavailable(format!(
            "the AI workspace {path} changed while it was initialized; look at it, then try again"
        )));
    }
    if base == root {
        return Err(AppError::Invalid(format!(
            "the AI workspace {path} is the project folder itself; it cannot be initialized"
        )));
    }
    Ok((base, RootKind::Project, rel.to_owned()))
}

struct Run {
    /// The canonical AI workspace folder: the guard's root for every step.
    base: PathBuf,
    /// Prepended to reported paths.
    prefix: PathBuf,
    report: InitReport,
    /// What this run created (absolute, in order; true for a folder), removed again on failure.
    created: Vec<(PathBuf, bool)>,
    /// Folder paths (relative) reported as kept: nothing beneath them is touched.
    blocked: Vec<PathBuf>,
    /// The Kodare layout (the AI workspace is the project's `.kodare/`, TASK-000079): its folders and INDEX.md files.
    layout: bool,
}

impl Run {
    fn wire(&self, rel: &Path) -> String {
        relpath::encode(&self.prefix.join(rel))
    }

    fn error(&self, rel: &Path, e: std::io::Error) -> AppError {
        let shown = shown(&self.prefix.join(rel));
        match e.kind() {
            ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => {
                AppError::NotWritable(format!("{shown}: {e}; nothing was left behind"))
            }
            _ => AppError::Io(format!("{shown}: {e}; nothing was left behind")),
        }
    }

    fn keep(&mut self, rel: &Path, reason: Kept) {
        let path = self.wire(rel);
        self.report.user_files.push(UserFile { path, reason });
    }

    fn blocked(&self, rel: &Path) -> bool {
        self.blocked.iter().any(|b| rel.starts_with(b))
    }

    /// The canonical folder `rel` (relative; created or checked by this run, or the AI workspace itself).
    fn folder(&self, rel: &Path) -> AppResult<PathBuf> {
        let dir = resolve_in_root(&self.base, rel)?;
        if !dir.is_dir() {
            return Err(AppError::NotADirectory(self.wire(rel)));
        }
        Ok(dir)
    }

    fn dir(&mut self, rel: &Path) -> AppResult<()> {
        if self.blocked(rel) {
            return Ok(());
        }
        let parent = self.folder(rel.parent().unwrap_or(Path::new("")))?;
        let path = parent.join(rel.file_name().unwrap_or_default());
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                match beneath::mkdir(&self.base, &path, 0o777) {
                    Ok(()) => {
                        self.created.push((path, true));
                        let wire = self.wire(rel);
                        self.report.created_dirs.push(wire);
                        return Ok(());
                    }
                    // Created meanwhile: looked at below.
                    Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                        std::fs::symlink_metadata(&path).map_err(|e| self.error(rel, e))?
                    }
                    Err(e) => return Err(self.error(rel, e)),
                }
            }
            Err(e) => return Err(self.error(rel, e)),
        };
        if meta.file_type().is_symlink() {
            self.keep(rel, Kept::Link);
            self.blocked.push(rel.to_owned());
        } else if !meta.is_dir() {
            self.keep(rel, Kept::NotAFolder);
            self.blocked.push(rel.to_owned());
        }
        Ok(())
    }

    fn file(&mut self, template: &Template) -> AppResult<()> {
        let rel = template.rel();
        let parent_rel = rel.parent().unwrap_or(Path::new(""));
        if self.blocked(parent_rel) {
            return Ok(());
        }
        let path = self
            .folder(parent_rel)?
            .join(rel.file_name().unwrap_or_default());
        if templates::create_new(&self.base, &path, template.content)
            .map_err(|e| self.error(rel, e))?
        {
            self.created.push((path, false));
            let wire = self.wire(rel);
            self.report.created_files.push(wire);
            return Ok(());
        }
        let meta = std::fs::symlink_metadata(&path).map_err(|e| self.error(rel, e))?;
        if meta.file_type().is_symlink() {
            self.keep(rel, Kept::Link);
            return Ok(());
        }
        if !meta.is_file() {
            self.keep(rel, Kept::NotAFile);
            return Ok(());
        }
        let found = match templates::read_for_compare(&path) {
            Ok(Some(bytes)) => template.judge(&bytes),
            Ok(None) => Found::UserFile,
            Err(e) if e.kind() == ErrorKind::PermissionDenied => {
                self.keep(rel, Kept::Unreadable);
                return Ok(());
            }
            // Replaced by a link or something else meanwhile.
            Err(_) => {
                self.keep(rel, Kept::NotAFile);
                return Ok(());
            }
        };
        let wire = self.wire(rel);
        match found {
            Found::Existing => self.report.existing.push(wire),
            Found::Older { on_disk } => self.report.newer_available.push(NewerAvailable {
                path: wire,
                on_disk,
                bundled: template.version,
            }),
            Found::UserFile => self.keep(rel, Kept::Differs),
        }
        Ok(())
    }

    fn all(&mut self) -> AppResult<()> {
        let (dirs, files) = templates::set_for(self.layout);
        for d in dirs {
            self.dir(Path::new(d))?;
        }
        for t in files {
            self.file(t)?;
        }
        Ok(())
    }

    /// Removes what this run created: its files, then its folders that are still empty.
    fn roll_back(&self) {
        for (path, is_dir) in self.created.iter().rev() {
            let _ = beneath::remove(&self.base, path, *is_dir);
        }
    }
}

/// "Initialize structure" in the AI workspace `status` describes, for the project at `root` (canonical): see the
/// module documentation. Writes no owner marker (the caller does).
pub fn init_structure(status: &AiwsStatus, root: &Path) -> AppResult<InitReport> {
    let (base, kind, prefix) = base(status, root)?;
    let mut run = Run {
        base,
        prefix,
        report: InitReport {
            root: kind,
            created_dirs: Vec::new(),
            created_files: Vec::new(),
            existing: Vec::new(),
            user_files: Vec::new(),
            newer_available: Vec::new(),
        },
        created: Vec::new(),
        blocked: Vec::new(),
        layout: status.inside_root && kodare_core::project::registry::is_kodare_dir(&status.abs),
    };
    match run.all() {
        Ok(()) => Ok(run.report),
        Err(e) => {
            run.roll_back();
            Err(e)
        }
    }
}
