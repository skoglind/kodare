//! "Create folders": the standard folders and Kodare's templates in the AI workspace, which
//! must be `ok`.
//! - Every path stays beneath its canonical folder. Nothing is followed or replaced: a link, or
//!   something else in a folder's place, is reported and what belongs beneath it is skipped; a file
//!   at a template's path is compared, never written.
//! - On a failure what this run created is removed again.
//! - The caller writes the owner record.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::AiwsStatus;
use crate::aiws::aiws_root;
use crate::error::{AppError, AppResult};
use crate::fs::beneath;
use crate::fs::guard::{resolve_in_root, shown, Access, RootKind};
use crate::fs::relpath;
use crate::managed::init_prompt::{self, RenderedPrompt};
use crate::managed::templates::{self, Found, Rule, Template};
use crate::managed::update::{self, Update};

/// Why something was left alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kept {
    /// Not the template's content, or larger than any template.
    Differs,
    /// Not followed.
    Link,
    /// Something else where a template belongs.
    NotAFile,
    /// Something else where a folder belongs; nothing beneath it was created.
    NotAFolder,
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserFile {
    pub path: String,
    pub reason: Kept,
}

/// An older stamp than the bundled one; left unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewerAvailable {
    pub path: String,
    pub on_disk: u32,
    pub bundled: u32,
}

/// A rule file with an older stamp. Its bundled text is written on the user's click, only over the
/// bytes judged here (`sha256`) and only where they are not `edited`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleUpdate {
    /// A wire path under `root`.
    pub path: String,
    pub root: RootKind,
    pub on_disk: u32,
    pub bundled: u32,
    /// Not a text Kodare bundled: it may hold the user's, so Claude Code makes the update.
    pub edited: bool,
    /// Of the file as it was judged.
    pub sha256: String,
    pub content: &'static str,
}

/// The rule files that have an update; none for a file that is missing, current, newer, foreign, a
/// link or unreadable.
pub fn rule_updates(status: &AiwsStatus, root: &Path) -> AppResult<Vec<RuleUpdate>> {
    Ok(older_rules(status, root)?.map(|(_, u)| u).collect())
}

/// The instruction for Claude Code, written into the project's `.kodare/prompts/`. Refused for a
/// file that has no update now.
pub fn render_rule_update(
    status: &AiwsStatus,
    root: &Path,
    path: &str,
) -> AppResult<RenderedPrompt> {
    let (rule, found) = older_rules(status, root)?
        .find(|(_, u)| u.path == path)
        .ok_or_else(|| AppError::Changed(format!("{path} has no update now")))?;
    let (installed, new) = (found.on_disk, found.bundled);
    let file = format!(
        "{}/{}",
        init_prompt::ai_workspace(status),
        rule.template.path
    );
    update::render(
        root,
        status,
        Update {
            text: rule.text(),
            name: rule.template.name,
            what: format!("`{file}`"),
            part: "file",
            about: "Kodare wrote the file when it was missing; its text is not Kodare's alone any more.".into(),
            installed,
            follows: true,
            record: format!(
                "Kodare takes the file as updated when it finds v{new} in its first line, whatever else it holds: there, \
                 change `v{installed}.` to `v{new}.` and leave the rest of the line as it is."
            ),
        },
    )
}

fn older_rules(
    status: &AiwsStatus,
    root: &Path,
) -> AppResult<impl Iterator<Item = (&'static Rule, RuleUpdate)>> {
    let (base, kind, prefix) = base(status, root)?;
    let mut out = Vec::new();
    for rule in templates::RULES {
        let t = &rule.template;
        let Ok(Some(bytes)) = templates::read_for_compare(&base.join(t.rel())) else {
            continue;
        };
        if let Found::Older { on_disk, edited } = t.judge(&bytes) {
            let update = RuleUpdate {
                path: relpath::encode(&prefix.join(t.rel())),
                root: kind,
                on_disk,
                bundled: t.version,
                edited,
                sha256: kodare_core::hex::sha256_hex(&bytes),
                content: t.content,
            };
            out.push((rule, update));
        }
    }
    Ok(out.into_iter())
}

/// Wire paths relative to `root`: the project's when the AI workspace is inside it, else the AI
/// workspace's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitReport {
    pub root: RootKind,
    pub created_dirs: Vec<String>,
    pub created_files: Vec<String>,
    /// Also the worklog, which is the user's from its creation on.
    pub existing: Vec<String>,
    pub user_files: Vec<UserFile>,
    pub newer_available: Vec<NewerAvailable>,
}

/// The canonical folder, the root kind its paths are reported under, and its wire prefix.
fn base(status: &AiwsStatus, root: &Path) -> AppResult<(PathBuf, RootKind, PathBuf)> {
    let path = &status.path;
    status.usable(Access::Write)?;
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
    base: PathBuf,
    /// Prepended to reported paths.
    prefix: PathBuf,
    report: InitReport,
    /// Absolute, in order; true for a folder. Removed again on failure.
    created: Vec<(PathBuf, bool)>,
    /// Relative paths of kept folders: nothing beneath them is touched.
    blocked: Vec<PathBuf>,
    /// The AI workspace is the project's `.kodare/`.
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

    /// Canonical; `rel` was created or checked by this run, or is the AI workspace itself.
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
            Found::Older { on_disk, .. } => self.report.newer_available.push(NewerAvailable {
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

    /// Files first, then the folders that are still empty.
    fn roll_back(&self) {
        for (path, is_dir) in self.created.iter().rev() {
            let _ = beneath::remove(&self.base, path, *is_dir);
        }
    }
}

/// `root` is the project's, canonical.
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
