//! One answer for every consumer of the AI workspace (REQ-AIW-04, T-M5-06): the worklog, the resume line, the close
//! step, the Activity and the Changelog ask [`super::context`] instead of resolving a path of their own. It carries
//! the resolver's status, where the AI workspace's files are addressed ([`Base`]: under the project's root when it is
//! a folder of the project, D-114, else under its own canonical root, T-M5-02) and how it may be named in a line for
//! Claude Code ([`Context::named`], D-122). Tauri-free; reads only.

use std::path::{Path, PathBuf};

use super::resolve::State;
use super::AiwsStatus;
use crate::fs::guard::{aiws_root, resolve_in_root, Access, FileRef, RootKind};
use crate::fs::relpath;

/// Where the AI workspace's files are addressed: `rel` under the guard root `root` (canonical), reported as `kind`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    pub kind: RootKind,
    /// The project's canonical root ([`RootKind::Project`]) or the AI workspace's own ([`RootKind::AiWorkspace`]).
    pub root: PathBuf,
    /// The AI workspace under `root`: its path in the project, or empty.
    pub rel: PathBuf,
}

impl Base {
    /// An AI workspace that is the folder `rel` of the project at `root` (canonical).
    pub fn project(root: &Path, rel: impl Into<PathBuf>) -> Self {
        Self {
            kind: RootKind::Project,
            root: root.to_owned(),
            rel: rel.into(),
        }
    }

    /// An AI workspace outside the project, at `canonical`.
    pub fn outside(canonical: &Path) -> Self {
        Self {
            kind: RootKind::AiWorkspace,
            root: canonical.to_owned(),
            rel: PathBuf::new(),
        }
    }

    /// The wire reference of `<aiws>/<rel>`.
    pub fn file_ref(&self, rel: &Path) -> FileRef {
        FileRef {
            root: self.kind,
            path: relpath::encode(&self.rel.join(rel)),
        }
    }

    /// `<aiws>/<rel>` when it is a regular file under the base's root (through the path guard).
    pub fn file(&self, rel: &Path) -> Option<FileRef> {
        let path = self.rel.join(rel);
        resolve_in_root(&self.root, &path)
            .ok()?
            .is_file()
            .then(|| self.file_ref(rel))
    }
}

/// The project's AI workspace for its consumers.
#[derive(Debug, Clone)]
pub struct Context {
    pub status: AiwsStatus,
    /// Where its files are read; None when it cannot be read (any state but `ok` and `notWritable`, or an outside
    /// folder that leads into or contains the project).
    pub base: Option<Base>,
}

impl Context {
    /// The AI workspace of the project at `root` (canonical) described by `status`.
    pub fn of(root: &Path, status: AiwsStatus) -> Self {
        let base = base_of(root, &status);
        Self { status, base }
    }

    /// The AI workspace as a line for Claude Code names it (D-122, D-136): its path relative to the project root
    /// when it is inside, else its absolute path — only when every component is a plain name
    /// ([`super::resolve::plain_path`]), or it is the Kodare layout's `.kodare`; None otherwise (no line names it).
    pub fn named(&self) -> Option<String> {
        let named = if self.status.inside_root {
            self.status.wire_path.clone()?
        } else {
            self.status.path.clone()
        };
        // The Kodare layout's `.kodare` is a fixed name of Kodare's, not one a repository chose (TASK-000078).
        let layout = self.status.inside_root && named == super::resolve::KODARE_LAYOUT_VALUE;
        (layout || super::resolve::plain_path(&named)).then_some(named)
    }

    /// The text shown for the AI workspace: its wire path inside the project, else its absolute path.
    pub fn shown(&self) -> String {
        self.status
            .wire_path
            .clone()
            .unwrap_or_else(|| self.status.path.clone())
    }
}

/// Where the AI workspace `status` describes is read for the project at `root`, if it can be.
fn base_of(root: &Path, status: &AiwsStatus) -> Option<Base> {
    if !matches!(status.state, State::Ok | State::NotWritable) {
        return None;
    }
    if !status.inside_root {
        return aiws_root(root, status, Access::Read)
            .ok()
            .map(|c| Base::outside(&c));
    }
    let rel = status.abs.strip_prefix(root).ok()?;
    Some(Base::project(root, rel))
}
