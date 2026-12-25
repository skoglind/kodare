//! One answer for every consumer of the AI workspace, which asks [`super::context`] instead of
//! resolving a path of its own: its status, where its files are addressed, and how a line for
//! Claude Code may name it. Reads only.

use std::path::{Path, PathBuf};

use super::aiws_root;
use super::resolve::State;
use super::AiwsStatus;
use crate::fs::guard::{resolve_in_root, Access, FileRef, RootKind};
use crate::fs::relpath;

/// `rel` under the guard root `root` (canonical), reported as `kind`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    pub kind: RootKind,
    pub root: PathBuf,
    /// Empty when `root` is the AI workspace itself.
    pub rel: PathBuf,
}

impl Base {
    /// `root`: the project's, canonical.
    pub fn project(root: &Path, rel: impl Into<PathBuf>) -> Self {
        Self {
            kind: RootKind::Project,
            root: root.to_owned(),
            rel: rel.into(),
        }
    }

    /// `canonical`: outside the project.
    pub fn outside(canonical: &Path) -> Self {
        Self {
            kind: RootKind::AiWorkspace,
            root: canonical.to_owned(),
            rel: PathBuf::new(),
        }
    }

    pub fn file_ref(&self, rel: &Path) -> FileRef {
        FileRef {
            root: self.kind,
            path: relpath::encode(&self.rel.join(rel)),
        }
    }

    /// Only a regular file, through the path guard.
    pub fn file(&self, rel: &Path) -> Option<FileRef> {
        let path = self.rel.join(rel);
        resolve_in_root(&self.root, &path)
            .ok()?
            .is_file()
            .then(|| self.file_ref(rel))
    }
}

#[derive(Debug, Clone)]
pub struct Context {
    pub status: AiwsStatus,
    /// None when it cannot be read: any state but `ok` and `notWritable`, or an outside folder that
    /// leads into or contains the project.
    pub base: Option<Base>,
}

impl Context {
    pub fn of(root: &Path, status: AiwsStatus) -> Self {
        let base = base_of(root, &status);
        Self { status, base }
    }

    /// Its path relative to the project root when inside, else its absolute path. None unless every
    /// component is a plain name ([`super::resolve::plain_path`]): a line for Claude Code must hold
    /// nothing a repository chose freely.
    pub fn named(&self) -> Option<String> {
        let named = if self.status.inside_root {
            self.status.wire_path.clone()?
        } else {
            self.status.path.clone()
        };
        // The Kodare layout's `.kodare` is Kodare's own name, not one a repository chose.
        let layout = self.status.inside_root && named == super::resolve::KODARE_LAYOUT_VALUE;
        (layout || super::resolve::plain_path(&named)).then_some(named)
    }

    /// Its wire path inside the project, else its absolute path.
    pub fn shown(&self) -> String {
        self.status
            .wire_path
            .clone()
            .unwrap_or_else(|| self.status.path.clone())
    }
}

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
