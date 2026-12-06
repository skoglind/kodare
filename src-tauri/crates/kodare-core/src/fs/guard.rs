//! The path guard (REQ-SEC-01, REQ-SEC-02, architecture "Filesystem security model").
//!
//! `root` is always the canonical root the registry recorded when the project was opened. A path is accepted only if
//! its canonical form (all `..` and symbolic links resolved, as the kernel would) is the root or lies beneath it.
//! Paths that leave the root lexically (`..`, `a/../../x`) or are absolute are rejected with `OutsideRoot` before
//! anything is touched, also when they do not exist.
//!
//! The guard names the place; the operation then reaches it through [`super::beneath`] (J16, D-146): opened relative
//! to a descriptor of the root with `openat2(RESOLVE_BENEATH)` or the equivalent component walk, so a directory
//! swapped for a link between the check and the use cannot carry the operation out of the root (it fails with
//! `OutsideRoot` instead, [`beneath_error`]).

use crate::platform::sys;
use std::ffi::{OsStr, OsString};
use std::fs::Metadata;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::aiws::resolve::State as AiwsState;
use crate::aiws::AiwsStatus;
use crate::error::{AppError, AppResult};

/// Which root a path from the frontend is relative to (D-114, T-M5-02): the project's, or its AI workspace when that
/// lies outside the project. An AI workspace inside the root is a folder of the project and is addressed as such
/// (no second address for the same file).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RootKind {
    #[default]
    Project,
    AiWorkspace,
    /// Kodare's own prompts folder, `<config>/prompts/` (TASK-000076): the user's copy of the initialization prompt
    /// opens there as a document. Only that folder: it is the guard's root, so nothing else of the config folder can
    /// be addressed.
    Prompts,
}

impl RootKind {
    pub fn is_project(&self) -> bool {
        *self == RootKind::Project
    }
}

/// A file addressed with its root (`FileRef` in `src/ipc/types.ts`, T-M5-06): the wire path is relative to `root`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRef {
    pub root: RootKind,
    pub path: String,
}

/// What an operation does under its root: an AI workspace that is `notWritable` can be read, not changed (T-M5-02).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
}

/// The canonical root every path of an operation is checked against (REQ-SEC-01, D-114): `project_root` (canonical,
/// from the registry) for [`RootKind::Project`]; for [`RootKind::AiWorkspace`], the AI workspace `aiws` names (T-M5-01's
/// resolution, made now), see [`aiws_root`]. `aiws` is called only for the AI workspace.
pub fn select_root(
    project_root: &Path,
    kind: RootKind,
    access: Access,
    aiws: impl FnOnce() -> AiwsStatus,
) -> AppResult<PathBuf> {
    match kind {
        RootKind::Project => Ok(project_root.to_owned()),
        RootKind::AiWorkspace => aiws_root(project_root, &aiws(), access),
        RootKind::Prompts => prompts_root(crate::paths::config_dir().as_deref()),
    }
}

/// The canonical `<config_dir>/prompts/` (TASK-000076): a real folder (not a link), which "Customize" creates. Refused
/// while it does not exist or without a config folder.
pub fn prompts_root(config_dir: Option<&Path>) -> AppResult<PathBuf> {
    let Some(config) = config_dir else {
        return Err(AppError::Unavailable(
            "Kodare has no config folder (HOME or XDG_CONFIG_HOME is not set)".into(),
        ));
    };
    let dir = config.join("prompts");
    match std::fs::symlink_metadata(&dir) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => {
            return Err(AppError::NotADirectory(dir.display().to_string()));
        }
        Err(_) => {
            return Err(AppError::NotFound(format!(
                "{} (Customize the initialization prompt creates it)",
                dir.display()
            )))
        }
    }
    crate::platform::os::canonicalize(&dir).map_err(|e| AppError::io_at(&dir, e))
}

/// The canonical root of an AI workspace outside the project at `project_root` with status `status` (T-M5-02). Usable
/// only in state `ok`, or `notWritable` for reading; every other state is refused with the state as the reason, so an
/// unconfirmed path is never read, listed or written (D-112, D-125). An AI workspace inside the project, or one that
/// leads into it or contains it, is refused too: its files are the project's and are addressed only as such.
pub fn aiws_root(project_root: &Path, status: &AiwsStatus, access: Access) -> AppResult<PathBuf> {
    let unusable = |why: &str| {
        Err(AppError::Unavailable(format!(
            "the AI workspace {} {why}",
            status.path
        )))
    };
    match status.state {
        AiwsState::Ok => {}
        AiwsState::NotWritable if access == Access::Read => {}
        AiwsState::NotWritable => {
            return Err(AppError::NotWritable(format!(
                "the AI workspace {} is read-only",
                status.path
            )))
        }
        AiwsState::Missing => return unusable("does not exist"),
        AiwsState::NotADirectory => return unusable("is not a folder"),
        AiwsState::Inaccessible => return unusable("cannot be opened (no permission)"),
        AiwsState::Unconfirmed => {
            return unusable("is outside the project and has not been confirmed yet")
        }
        AiwsState::Refused => {
            return unusable(&format!(
                "cannot be used: {}",
                status
                    .caution
                    .as_deref()
                    .unwrap_or("Kodare does not use it as an AI workspace")
            ))
        }
    }
    if status.inside_root {
        return Err(AppError::Invalid(format!(
            "the AI workspace {} is a folder of the project; it is opened as one",
            status.path
        )));
    }
    let canonical = crate::platform::os::canonicalize(&status.abs).map_err(|e| match e.kind() {
        ErrorKind::NotFound => {
            AppError::Unavailable(format!("the AI workspace {} does not exist", status.path))
        }
        _ => AppError::io_at(&status.abs, e),
    })?;
    // The path must still lead where the confirmation was checked (D-112): a link swapped since the status was
    // resolved would otherwise make an unconfirmed folder the root.
    if canonical != status.canonical {
        return unusable("changed while it was opened; try again");
    }
    if canonical.starts_with(project_root) || project_root.starts_with(&canonical) {
        return Err(AppError::Invalid(format!(
            "the AI workspace {} leads into or contains the project folder; it cannot be opened as a separate root",
            status.path
        )));
    }
    Ok(canonical)
}

/// The canonical path `rel` names inside `root`. `NotFound` if it does not exist (and does not leave the root),
/// `OutsideRoot` if it is absolute or resolves outside, `Invalid` for a symbolic link loop.
pub fn resolve_in_root(root: &Path, rel: &Path) -> AppResult<PathBuf> {
    check_lexically_inside(rel)?;
    let joined = root.join(rel);
    match crate::platform::os::canonicalize(&joined) {
        Ok(canonical) => inside(root, canonical, rel),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            // Missing, but a dangling link may still lead out (a later create or write through it would land
            // outside): follow the deepest existing part, links included.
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

/// The path a new entry `name` in directory `parent` (relative) would have, for create and rename targets: `parent`
/// must be an existing directory inside the root and `name` a single valid file name (AC-M3-03). Whether `name`
/// already exists is the caller's concern (it must create exclusively).
pub fn resolve_new(root: &Path, parent: &Path, name: &str) -> AppResult<PathBuf> {
    validate_name(name)?;
    let dir = resolve_in_root(root, parent)?;
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(shown(parent)));
    }
    Ok(dir.join(name))
}

/// An existing entry addressed as itself (not through a link at its last component), for rename, move, copy and
/// trash (AC-M3-04, AC-M3-28): its directory is resolved by the guard, the last component is not followed.
#[derive(Debug)]
pub struct Entry {
    /// The relative path without `.` components.
    pub rel: PathBuf,
    /// `rel`'s parent (relative, as the frontend knows it, links kept).
    pub rel_parent: PathBuf,
    /// The canonical directory holding the entry (inside the root).
    pub parent: PathBuf,
    pub name: OsString,
    /// `parent/name` — a link here is the link itself.
    pub path: PathBuf,
    /// `lstat` of `path`.
    pub meta: Metadata,
}

/// The existing entry `rel` itself. The root cannot be addressed this way (`Invalid`), nor a path with `..`: what
/// `..` after a link means differs between a lexical and the kernel's reading, and the frontend only sends listed
/// paths (F-T-M3-01-01).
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

/// Refuses changing the project's own `.kodare` folder, what lies directly in it, or anything in its `prompts/` (its
/// identity and saved state, ADR-0002): none of it can be renamed, moved or trashed from the Explorer (D-042). In the
/// Kodare layout the AI workspace's folders live in `.kodare/` (TASK-000078), so what lies two or more levels below it
/// (`.kodare/tasks/TASK-000001.md`, `.kodare/workspace/notes/`) is the user's to manage (TASK-000084); Kodare's
/// records and the layout's top folders themselves stay. Under an AI workspace root, its own `.kodare/` (the owner
/// marker, T-M5-03) is refused the same way (T-M5-02). Compared on canonical locations and by device + inode, so a
/// link like `self -> .` or `.KODARE` on a case-insensitive file system does not get around it (F-M3-S-04,
/// F-T-M3-06-03).
pub fn refuse_kodare_dir(root: &Path, entry: &Entry) -> AppResult<()> {
    let kodare = KodareDir::of(root);
    let refused = kodare.is_either(&entry.path)
        || matches!(
            kodare.place(root, &entry.parent),
            Place::Records | Place::Prompts
        );
    if refused {
        return Err(AppError::Invalid(
            // Not "the project's": under an AI workspace root it is that folder's (F-M5-05).
            "the .kodare folder, what lies directly in it and its prompts/ (Kodare's own data) cannot be renamed, \
             moved or trashed"
                .into(),
        ));
    }
    Ok(())
}

/// Refuses moving, copying or dropping an entry into the canonical directory `dest_dir` (inside `root`) when it would
/// land directly in `.kodare/` or in its `prompts/` (TASK-000084), the places [`refuse_kodare_dir`] keeps; the AI
/// workspace's folders below `.kodare/` accept entries.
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

/// Kodare's prompts folder in `.kodare/` (TASK-000076): Kodare's own, like its records.
const PROMPTS_DIR: &str = "prompts";

/// Where a canonical directory lies relative to a root's `.kodare/` (TASK-000084).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    /// Not in `.kodare/`.
    Outside,
    /// `.kodare/` itself: its entries are Kodare's records and the layout's top folders.
    Records,
    /// `.kodare/prompts/` or below it.
    Prompts,
    /// Another folder of `.kodare/`, or below one: the AI workspace's.
    Workspace,
}

/// A root's `.kodare/` and its `prompts/`, with their `lstat` for the device + inode comparison (F-M3-S-04).
struct KodareDir {
    kodare: (PathBuf, Option<(u64, u64)>),
    prompts: (PathBuf, Option<(u64, u64)>),
}

impl KodareDir {
    fn of(root: &Path) -> Self {
        let kodare = root.join(crate::project::registry::KODARE_DIR);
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

    /// Whether `p` (not followed) is the folder `which` names: by path, or by device + inode, so `.KODARE` on a
    /// case-insensitive file system or a bind mount is the same folder.
    fn same(which: &(PathBuf, Option<(u64, u64)>), p: &Path) -> bool {
        if p == which.0 {
            return true;
        }
        which.1.is_some() && which.1 == crate::platform::os::identity(p)
    }

    /// Whether `p` is `.kodare/` or its `prompts/`, under any name.
    fn is_either(&self, p: &Path) -> bool {
        Self::same(&self.kodare, p) || Self::same(&self.prompts, p)
    }

    /// Where the canonical directory `dir` lies. Walked from `dir` up: `prompts/` under any name on the way makes it
    /// `Prompts`; the nearest `.kodare/` decides between its records (`dir` is that folder) and its other folders.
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

/// A single file name: not empty, `.` or `..`, and without `/` or NUL (AC-M3-03).
pub fn validate_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(AppError::InvalidName(name.to_owned()));
    }
    Ok(())
}

/// Links followed while placing a missing path (the kernel's own limit is 40).
const MAX_LINK_HOPS: u32 = 40;

/// Whether missing `path` (absolute) would be created outside `root`: its deepest existing part decides — a directory
/// by its canonical location, a dangling link by where its target would be.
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

/// Rejects absolute paths and paths whose `..` climb above their start, without touching the disk.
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

/// An error of an open beneath the root ([`super::beneath`]) for `rel`: a resolution that left the root (a link
/// swapped in after the guard's check) is `OutsideRoot`, a link loop `Invalid`, a missing path `NotFound`.
pub fn beneath_error(rel: &Path, e: std::io::Error) -> AppError {
    if super::beneath::is_escape(&e) {
        AppError::OutsideRoot(shown(rel))
    } else if e.kind() == ErrorKind::NotFound {
        AppError::NotFound(shown(rel))
    } else {
        resolve_error(rel, e)
    }
}

/// How a relative path appears in messages.
pub fn shown(rel: &Path) -> String {
    let s = rel.to_string_lossy();
    if s.is_empty() {
        ".".into()
    } else {
        s.into_owned()
    }
}

#[cfg(test)]
mod prompts_root_tests {
    use super::*;

    #[test]
    fn only_kodares_own_prompts_folder_and_only_when_it_is_a_folder() {
        // TASK-000076.
        let tmp = tempfile::tempdir().unwrap();
        let config = crate::platform::os::canonicalize(tmp.path()).unwrap();
        assert!(matches!(prompts_root(None), Err(AppError::Unavailable(_))));
        assert!(matches!(
            prompts_root(Some(&config)),
            Err(AppError::NotFound(_))
        ));
        crate::platform::os::symlink("/etc", config.join("prompts")).unwrap();
        assert!(prompts_root(Some(&config)).is_err(), "a link is refused");
        std::fs::remove_file(config.join("prompts")).unwrap();
        std::fs::create_dir(config.join("prompts")).unwrap();
        assert_eq!(prompts_root(Some(&config)).unwrap(), config.join("prompts"));
        // Its paths go through the guard under that root: nothing above it.
        let root = prompts_root(Some(&config)).unwrap();
        assert!(resolve_in_root(&root, Path::new("../settings.json")).is_err());
    }
}

#[cfg(test)]
mod kodare_dir_tests {
    use super::*;

    /// An entry whose directory is `parent` as given (not canonicalized): another name for a folder, as `.KODARE` on
    /// a case-insensitive file system or a bind mount would be, here spelled with `..`.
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
        // TASK-000084 (D-042, F-M3-S-04): the same folder under another name is judged by device + inode.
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
        assert_ne!(alias, root.join(".kodare"));
        assert_eq!(kodare.place(&root, &root.join("sub")), Place::Outside);
        assert_eq!(kodare.place(&root, &root.join(".kodare")), Place::Records);
        assert_eq!(kodare.place(&root, &alias), Place::Records);
        assert_eq!(kodare.place(&root, &alias.join("tasks")), Place::Workspace);
        assert_eq!(kodare.place(&root, &alias.join("prompts")), Place::Prompts);
        assert_eq!(
            kodare.place(&root, &root.join("sub/../.kodare/tasks/../prompts")),
            Place::Prompts
        );
        assert!(kodare.is_either(&alias) && kodare.is_either(&alias.join("prompts")));

        let check = |parent: &Path, name: &str| refuse_kodare_dir(&root, &entry_in(parent, name));
        assert!(check(&alias.join("tasks"), "a.md").is_ok());
        assert!(check(&root.join(".kodare/tasks"), "a.md").is_ok());
        assert!(check(&root.join("sub/.."), ".kodare").is_err());
        assert!(check(&alias, "project.json").is_err());
        assert!(check(&alias, "tasks").is_err());
        assert!(check(&alias, "prompts").is_err());
        assert!(check(&alias.join("prompts"), "p.md").is_err());
        assert!(check(&root.join("sub/../.kodare/tasks/../prompts"), "p.md").is_err());

        assert!(refuse_kodare_target(&root, &root.join("sub")).is_ok());
        assert!(refuse_kodare_target(&root, &alias.join("tasks")).is_ok());
        assert!(refuse_kodare_target(&root, &alias).is_err());
        assert!(refuse_kodare_target(&root, &alias.join("prompts")).is_err());
    }
}
