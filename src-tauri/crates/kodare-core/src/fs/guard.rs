//! The path guard. `root` is the canonical root recorded when the project was opened; a path is
//! accepted only if its canonical form is the root or lies beneath it, and one that leaves it
//! lexically is refused before the disk is touched. The operation then reaches the place through
//! [`super::beneath`], relative to a descriptor of the root, so a folder swapped for a link between
//! the check and the use cannot carry it out.

use crate::platform::beneath::MAX_LINK_HOPS;
use crate::platform::sys;
use std::ffi::{OsStr, OsString};
use std::fs::Metadata;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::network::is_foreign;
use crate::aiws::resolve::normalize;
use crate::error::{AppError, AppResult};

/// Which root a path from the frontend is relative to. An AI workspace inside the project is a
/// folder of the project: no second address for the same file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RootKind {
    #[default]
    Project,
    AiWorkspace,
}

impl RootKind {
    pub fn is_project(&self) -> bool {
        *self == RootKind::Project
    }
}

/// `path` is a wire path relative to `root`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    pub root: RootKind,
    pub path: String,
}

/// An AI workspace that is `notWritable` can be read, not changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
}

/// `NotFound`: it does not exist and does not leave the root. `Invalid`: a symbolic link loop.
pub fn resolve_in_root(root: &Path, rel: &Path) -> AppResult<PathBuf> {
    check_lexically_inside(rel)?;
    let joined = root.join(rel);
    if cfg!(windows) && leads_to_a_server(root, &joined, MAX_LINK_HOPS) {
        return Err(AppError::OutsideRoot(shown(rel)));
    }
    match crate::platform::os::canonicalize(&joined) {
        Ok(canonical) => inside(root, canonical, rel),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            // A dangling link may still lead out, and a later create through it would land outside:
            // follow the deepest existing part, links included.
            if missing_leads_outside(root, &joined, MAX_LINK_HOPS)
                .map_err(|e| resolve_error(rel, e))?
            {
                return Err(AppError::OutsideRoot(shown(rel)));
            }
            Err(AppError::NotFound(shown(rel)))
        }
        Err(e) => Err(resolve_error(rel, e)),
    }
}

/// `parent` must be an existing directory inside the root. The caller must create exclusively:
/// whether `name` exists is not checked.
pub fn resolve_new(root: &Path, parent: &Path, name: &str) -> AppResult<PathBuf> {
    validate_name(name)?;
    let dir = resolve_in_root(root, parent)?;
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(shown(parent)));
    }
    Ok(dir.join(name))
}

/// An existing entry addressed as itself, for rename, move, copy and trash: its last component is
/// not followed.
#[derive(Debug)]
pub struct Entry {
    /// Without `.` components.
    pub rel: PathBuf,
    /// Relative, as the frontend knows it, links kept.
    pub rel_parent: PathBuf,
    /// Canonical, inside the root.
    pub parent: PathBuf,
    pub name: OsString,
    /// A link here is the link itself.
    pub path: PathBuf,
    /// `lstat` of `path`.
    pub meta: Metadata,
}

/// `Invalid` for the root, and for a path with `..`: what `..` after a link means differs between a
/// lexical and the kernel's reading, and the frontend only sends listed paths.
pub fn resolve_entry(root: &Path, rel: &Path) -> AppResult<Entry> {
    check_lexically_inside(rel)?;
    let mut names: Vec<&OsStr> = Vec::new();
    for c in rel.components() {
        match c {
            Component::Normal(n) => names.push(n),
            Component::CurDir => {}
            _ => {
                return Err(AppError::Invalid(format!(
                    "{}: a path with \"..\" cannot be changed",
                    shown(rel)
                )))
            }
        }
    }
    let Some(name) = names.pop() else {
        return Err(AppError::Invalid(
            "the project folder itself cannot be changed here".into(),
        ));
    };
    let rel_parent: PathBuf = names.iter().collect();
    let parent = resolve_in_root(root, &rel_parent).map_err(|e| match e {
        AppError::NotADirectory(_) => AppError::NotFound(shown(rel)),
        e => e,
    })?;
    let path = parent.join(name);
    let meta = std::fs::symlink_metadata(&path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => AppError::NotFound(shown(rel)),
        _ => resolve_error(rel, e),
    })?;
    Ok(Entry {
        rel: rel_parent.join(name),
        rel_parent,
        parent,
        name: name.to_owned(),
        path,
        meta,
    })
}

/// `.kodare` itself, what lies directly in it and its `prompts/` are Kodare's own; what lies deeper
/// is the AI workspace's in the Kodare layout, and the user's to manage. By canonical location and
/// by device + inode, so a link like `self -> .`, or `.KODARE` on a case-insensitive file system,
/// does not get around it.
pub fn refuse_kodare_dir(root: &Path, entry: &Entry) -> AppResult<()> {
    let kodare = KodareDir::of(root);
    let refused = kodare.is_either(&entry.path)
        || matches!(
            kodare.place(root, &entry.parent),
            Place::Records | Place::Prompts
        );
    if refused {
        return Err(AppError::Invalid(
            // Not "the project's": under an AI workspace root it is that folder's.
            "the .kodare folder, what lies directly in it and its prompts/ (Kodare's own data) cannot be renamed, \
             moved or trashed"
                .into(),
        ));
    }
    Ok(())
}

/// The places [`refuse_kodare_dir`] keeps, for an entry that would land there. `dest_dir`:
/// canonical, inside `root`.
pub fn refuse_kodare_target(root: &Path, dest_dir: &Path) -> AppResult<()> {
    match KodareDir::of(root).place(root, dest_dir) {
        Place::Records | Place::Prompts => Err(AppError::Invalid(
            "nothing can be moved or copied into the .kodare folder itself or its prompts/ (Kodare's own data); \
             its other folders accept files"
                .into(),
        )),
        Place::Outside | Place::Workspace => Ok(()),
    }
}

/// Kodare's own, like its records.
const PROMPTS_DIR: &str = "prompts";

/// Relative to a root's `.kodare/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    Outside,
    /// `.kodare/` itself: its entries are Kodare's records and the layout's top folders.
    Records,
    /// `.kodare/prompts/` or below it.
    Prompts,
    /// Another folder of `.kodare/`, or below one: the AI workspace's.
    Workspace,
}

/// With their `lstat`, for the device + inode comparison.
struct KodareDir {
    kodare: (PathBuf, Option<(u64, u64)>),
    prompts: (PathBuf, Option<(u64, u64)>),
}

impl KodareDir {
    fn of(root: &Path) -> Self {
        let kodare = root.join(crate::paths::KODARE_DIR);
        let prompts = kodare.join(PROMPTS_DIR);
        let lstat = |p: PathBuf| {
            let id = crate::platform::os::identity(&p);
            (p, id)
        };
        Self {
            kodare: lstat(kodare),
            prompts: lstat(prompts),
        }
    }

    /// By path, or by device + inode: `.KODARE` on a case-insensitive file system or a bind mount
    /// is the same folder.
    fn same(which: &(PathBuf, Option<(u64, u64)>), p: &Path) -> bool {
        if p == which.0 {
            return true;
        }
        which.1.is_some() && which.1 == crate::platform::os::identity(p)
    }

    fn is_either(&self, p: &Path) -> bool {
        Self::same(&self.kodare, p) || Self::same(&self.prompts, p)
    }

    /// From `dir` up: `prompts/` under any name makes it `Prompts`; else the nearest `.kodare/`
    /// decides.
    fn place(&self, root: &Path, dir: &Path) -> Place {
        let mut below = false;
        for a in dir.ancestors().take_while(|a| a.starts_with(root)) {
            if Self::same(&self.prompts, a) {
                return Place::Prompts;
            }
            if Self::same(&self.kodare, a) {
                return if below {
                    Place::Workspace
                } else {
                    Place::Records
                };
            }
            below = true;
        }
        Place::Outside
    }
}

/// Not empty, `.` or `..`, and without `/` or NUL.
pub fn validate_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(AppError::InvalidName(name.to_owned()));
    }
    Ok(())
}

/// Whether a link on the way to `path` names a server the project is not on. Each link is read, not
/// followed; one that leaves the root is not the project's to steer further.
fn leads_to_a_server(root: &Path, path: &Path, hops: u32) -> bool {
    let Ok(rel) = path.strip_prefix(root) else {
        return false;
    };
    let names: Vec<_> = rel.components().collect();
    let mut at = root.to_owned();
    for (i, name) in names.iter().enumerate() {
        let parent = at.clone();
        at.push(name);
        let Ok(target) = std::fs::read_link(&at) else {
            continue;
        };
        if is_foreign(&target, &[root]) {
            return true;
        }
        let next = names[i + 1..]
            .iter()
            .fold(parent.join(target), |p, n| p.join(n));
        return hops > 0 && leads_to_a_server(root, &normalize(&next), hops - 1);
    }
    false
}

/// Its deepest existing part decides: a directory by its canonical location, a dangling link by
/// where its target would be.
fn missing_leads_outside(root: &Path, path: &Path, hops: u32) -> std::io::Result<bool> {
    for prefix in path.ancestors() {
        let Ok(meta) = prefix.symlink_metadata() else {
            continue;
        };
        if meta.file_type().is_symlink() && crate::platform::os::canonicalize(prefix).is_err() {
            if hops == 0 {
                return Err(std::io::Error::from_raw_os_error(sys::ELOOP));
            }
            let target = std::fs::read_link(prefix)?;
            let rest = path.strip_prefix(prefix).unwrap_or(Path::new(""));
            let base = prefix.parent().unwrap_or(Path::new("/"));
            let mut next = base.join(target);
            if !rest.as_os_str().is_empty() {
                // `join("")` would add a trailing `/`, which makes `lstat` follow the link.
                next.push(rest);
            }
            return missing_leads_outside(root, &next, hops - 1);
        }
        return Ok(!crate::platform::os::canonicalize(prefix)?.starts_with(root));
    }
    Ok(true)
}

/// Without touching the disk.
fn check_lexically_inside(rel: &Path) -> AppResult<()> {
    let mut depth = 0usize;
    for c in rel.components() {
        match c {
            Component::Normal(_) => depth += 1,
            Component::CurDir => {}
            Component::ParentDir => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| AppError::OutsideRoot(shown(rel)))?;
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::OutsideRoot(shown(rel)))
            }
        }
    }
    Ok(())
}

fn inside(root: &Path, canonical: PathBuf, rel: &Path) -> AppResult<PathBuf> {
    // `starts_with` compares whole components: `/p/root2` is not inside `/p/root`.
    if canonical.starts_with(root) {
        Ok(canonical)
    } else {
        Err(AppError::OutsideRoot(shown(rel)))
    }
}

fn resolve_error(rel: &Path, e: std::io::Error) -> AppError {
    if e.raw_os_error() == Some(sys::ELOOP) {
        AppError::Invalid(format!("{}: too many levels of symbolic links", shown(rel)))
    } else if e.raw_os_error() == Some(sys::ENOTDIR) {
        AppError::NotFound(shown(rel))
    } else {
        AppError::Io(format!("{}: {e}", shown(rel)))
    }
}

/// Of an open beneath the root. `OutsideRoot`: a link was swapped in after the guard's check.
pub fn beneath_error(rel: &Path, e: std::io::Error) -> AppError {
    if super::beneath::is_escape(&e) {
        AppError::OutsideRoot(shown(rel))
    } else if e.kind() == ErrorKind::NotFound {
        AppError::NotFound(shown(rel))
    } else {
        resolve_error(rel, e)
    }
}

/// For messages.
pub fn shown(rel: &Path) -> String {
    let s = rel.to_string_lossy();
    if s.is_empty() {
        ".".into()
    } else {
        s.into_owned()
    }
}

#[cfg(test)]
mod kodare_dir_tests {
    use super::*;

    /// Another name for a folder, as `.KODARE` on a case-insensitive file system would be, here
    /// spelled with `..`.
    fn entry_in(parent: &Path, name: &str) -> Entry {
        let path = parent.join(name);
        Entry {
            rel: PathBuf::from(name),
            rel_parent: PathBuf::new(),
            parent: parent.to_owned(),
            name: name.into(),
            meta: std::fs::symlink_metadata(&path).unwrap(),
            path,
        }
    }

    #[test]
    fn two_levels_below_kodare_are_the_users_and_aliases_do_not_get_around_the_rest() {
        // The same folder under another name is judged by device + inode.
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::platform::os::canonicalize(tmp.path()).unwrap();
        for dir in [".kodare/tasks", ".kodare/prompts", "sub"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        for file in [
            ".kodare/project.json",
            ".kodare/tasks/a.md",
            ".kodare/prompts/p.md",
        ] {
            std::fs::write(root.join(file), "x").unwrap();
        }
        let kodare = KodareDir::of(&root);
        let alias = root.join("sub/../.kodare");
        let through = root.join("sub/../.kodare/tasks/../prompts");
        for (dir, place) in [
            (root.join("sub"), Place::Outside),
            (root.join(".kodare"), Place::Records),
            (alias.clone(), Place::Records),
            (alias.join("tasks"), Place::Workspace),
            (alias.join("prompts"), Place::Prompts),
            (through.clone(), Place::Prompts),
        ] {
            assert_eq!(kodare.place(&root, &dir), place, "{}", dir.display());
            let free = matches!(place, Place::Outside | Place::Workspace);
            assert_eq!(refuse_kodare_target(&root, &dir).is_ok(), free);
        }
        for (parent, name, free) in [
            (root.join(".kodare/tasks"), "a.md", true),
            (alias.join("tasks"), "a.md", true),
            (root.join("sub/.."), ".kodare", false),
            (alias.clone(), "project.json", false),
            (alias.clone(), "tasks", false),
            (through, "p.md", false),
        ] {
            let got = refuse_kodare_dir(&root, &entry_in(&parent, name));
            assert_eq!(got.is_ok(), free, "{name} in {}", parent.display());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_server_is_told_by_its_text_also_through_other_links() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("p");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        let link = |to: &str, name: &str| std::os::unix::fs::symlink(to, root.join(name)).unwrap();
        link(r"\\evil\share", "share");
        link("../share/x", "sub/on");
        link("sub", "dir");
        link("/etc", "out");
        link("loop", "loop");
        let leads = |rel: &str| leads_to_a_server(&root, &root.join(rel), MAX_LINK_HOPS);
        for rel in ["share", "share/a/b", "sub/on", "dir/on/y"] {
            assert!(leads(rel), "{rel}");
        }
        for rel in ["", "sub/a", "dir/a", "out/hosts", "loop", "none/a"] {
            assert!(!leads(rel), "{rel}");
        }
    }
}
