//! `fs_list_dir` (AC-M3-06, AC-M3-02): one directory level, never recursive.
//!
//! The guard names the directory; its names are then read from a descriptor opened beneath the root
//! ([`super::beneath`], J16, D-146), and a link's target is described the same way, so a directory swapped for a link
//! meanwhile never shows names from outside the root.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

use kodare_core::platform::sys::{self, AsFd, BorrowedFd};
use serde::Serialize;

use super::beneath;
use super::exclude::Exclude;
use super::guard::{beneath_error, resolve_in_root, shown};
use super::relpath;
use crate::error::{AppError, AppResult};

/// At most this many entries are returned for one directory, the first ones in display order (D-028); `limited`
/// says more exist.
pub const MAX_DIR_ENTRIES: usize = 10_000;
/// At most this many directory entries are looked at (bounds time and memory on a pathological directory).
const MAX_SCANNED: usize = 200_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Dir,
    File,
    /// Anything else: FIFO, socket, device, or a link that does not resolve.
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    /// Display name (lossy for non-UTF-8 names).
    pub name: String,
    /// Wire path relative to the root (see `relpath`); what every other fs command takes.
    pub path: String,
    /// For a symbolic link: what it points to (`other` when it points outside the root or does not resolve).
    pub kind: EntryKind,
    pub symlink: bool,
    /// A link whose target lies outside the root: never opened or expanded (REQ-EXP-05).
    pub outside_root: bool,
    /// A link that does not resolve (missing target or a loop).
    pub broken: bool,
    /// Matches an exclude glob (itself or a directory above it).
    pub excluded: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub entries: Vec<DirEntry>,
    /// True when the directory had more than [`MAX_DIR_ENTRIES`] entries to show.
    pub limited: bool,
}

/// Lists directory `rel` of `root` (canonical). Excluded entries are left out unless `show_excluded`.
pub fn list_dir(
    root: &Path,
    rel: &Path,
    exclude: &Exclude,
    show_excluded: bool,
) -> AppResult<DirListing> {
    let dir = resolve_in_root(root, rel)?;
    // Entry paths extend the requested path, so a linked directory lists under the link's own name. A request with
    // `.` or `..` (the frontend never sends one) is based on the canonical location instead, so every entry has one
    // key and exclude globs see a plain path (F-T-M3-01-03).
    let plain = rel.components().all(|c| matches!(c, Component::Normal(_)));
    let base: PathBuf = if plain {
        rel.to_path_buf()
    } else {
        dir.strip_prefix(root)
            .unwrap_or(Path::new(""))
            .to_path_buf()
    };
    let io = |e| AppError::io_at(&PathBuf::from(shown(rel)), e);
    let root_fd = beneath::open_root(root).map_err(io)?;
    let dir_rel = dir.strip_prefix(root).unwrap_or(Path::new(""));
    let dir_fd = beneath::open_at(
        root_fd.as_fd(),
        dir_rel,
        beneath::O_PATH | sys::O_DIRECTORY,
        0,
    )
    .map_err(|e| match e.raw_os_error() {
        Some(sys::ENOTDIR) => AppError::NotADirectory(shown(rel)),
        _ => beneath_error(rel, e),
    })?;
    let listing = beneath::entries(dir_fd.as_fd(), MAX_SCANNED, &|| false).map_err(io)?;
    let mut entries = Vec::new();
    let mut limited = listing.more;
    for item in listing.entries {
        let Ok(mode) = beneath::kind_at(dir_fd.as_fd(), &item) else {
            continue;
        };
        let name = item.name;
        let entry_rel = base.join(&name);
        let (kind, symlink, outside_root, broken) = if mode == sys::S_IFLNK {
            let place = Place {
                root,
                root_fd: root_fd.as_fd(),
                dir: &dir,
                dir_fd: dir_fd.as_fd(),
            };
            let (kind, outside_root, broken) = link_target(&place, &name, &entry_rel);
            (kind, true, outside_root, broken)
        } else {
            (kind_of_mode(mode), false, false, false)
        };
        let excluded = exclude.is_excluded(&entry_rel, kind == EntryKind::Dir);
        if excluded && !show_excluded {
            continue;
        }
        entries.push((
            name.as_encoded_bytes().to_vec(),
            DirEntry {
                name: name.to_string_lossy().into_owned(),
                path: relpath::encode(&entry_rel),
                kind,
                symlink,
                outside_root,
                broken,
                excluded,
            },
        ));
    }
    // Directories first, then case-insensitively by name; equal names (case only) by their bytes, so the order is
    // stable.
    entries.sort_by(|(a_bytes, a), (b_bytes, b)| {
        (a.kind != EntryKind::Dir)
            .cmp(&(b.kind != EntryKind::Dir))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a_bytes.cmp(b_bytes))
    });
    if entries.len() > MAX_DIR_ENTRIES {
        entries.truncate(MAX_DIR_ENTRIES);
        limited = true;
    }
    Ok(DirListing {
        entries: entries.into_iter().map(|(_, e)| e).collect(),
        limited,
    })
}

/// A directory being read: the canonical root and directory, and their descriptors (opened beneath the root).
pub(crate) struct Place<'a> {
    pub root: &'a Path,
    pub root_fd: BorrowedFd<'a>,
    pub dir: &'a Path,
    pub dir_fd: BorrowedFd<'a>,
}

/// What link `name` (in the directory of `place`) points to: `(kind, outsideRoot, broken)`, decided by the guard so
/// listing and opening agree (F-T-M3-01-04). A target that leaves the root on its face (an absolute path outside, or
/// `..` above the root) is not touched at all — no automount or stale network mount is triggered by listing; its kind
/// is `other`. The link is read from the directory's descriptor and the target described through a descriptor opened
/// beneath the root (J16), so a race never describes something outside.
pub(crate) fn link_target(
    place: &Place<'_>,
    name: &OsStr,
    entry_rel: &Path,
) -> (EntryKind, bool, bool) {
    if let Ok(target) = beneath::readlink_at(place.dir_fd, name) {
        if lexically_outside(place.root, place.dir, &target) {
            return (EntryKind::Other, true, false);
        }
    }
    match resolve_in_root(place.root, entry_rel) {
        Ok(target) => {
            let rel = target.strip_prefix(place.root).unwrap_or(Path::new(""));
            match beneath::open_at(place.root_fd, rel, beneath::O_PATH, 0)
                .and_then(|fd| beneath::fstat(fd.as_fd()))
            {
                Ok(st) => (kind_of_mode(st.st_mode & sys::S_IFMT), false, false),
                Err(e) if beneath::is_escape(&e) => (EntryKind::Other, true, false),
                Err(_) => (EntryKind::Other, false, false),
            }
        }
        Err(AppError::OutsideRoot(_)) => (EntryKind::Other, true, false),
        Err(_) => (EntryKind::Other, false, true),
    }
}

/// Whether `target` (a link's text, relative to `dir`) names a place outside `root` before any link is resolved.
fn lexically_outside(root: &Path, dir: &Path, target: &Path) -> bool {
    let mut path = if target.is_absolute() {
        PathBuf::from("/")
    } else {
        dir.to_path_buf()
    };
    for c in target.components() {
        match c {
            Component::Normal(n) => path.push(n),
            Component::ParentDir => {
                path.pop();
            }
            _ => {}
        }
    }
    !path.starts_with(root)
}

/// The kind for `S_IFMT` bits.
pub(crate) fn kind_of_mode(mode: sys::mode_t) -> EntryKind {
    match mode {
        sys::S_IFDIR => EntryKind::Dir,
        sys::S_IFREG => EntryKind::File,
        _ => EntryKind::Other,
    }
}
