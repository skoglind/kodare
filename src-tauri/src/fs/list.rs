//! One folder level. The names are read from a descriptor opened beneath the root, and a link's
//! target is described the same way, so a folder swapped for a link never shows names from outside.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

use kodare_core::paths::KODARE_DIR;
use kodare_core::platform::sys::{self, AsFd, BorrowedFd};
use serde::Serialize;

use super::beneath;
use super::exclude::Exclude;
use super::guard::{beneath_error, resolve_in_root, shown};
use super::relpath;
use crate::error::{AppError, AppResult};

/// The first ones in display order; `limited` says more exist.
pub const MAX_DIR_ENTRIES: usize = 10_000;
/// Bounds time and memory on a pathological folder.
const MAX_SCANNED: usize = 200_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Dir,
    File,
    /// A FIFO, socket, device, or a link that does not resolve.
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    /// Lossy for a name that is not UTF-8.
    pub name: String,
    /// A wire path relative to the root (see `relpath`).
    pub path: String,
    /// For a link: what it points to; `other` when that is outside the root or does not resolve.
    pub kind: EntryKind,
    pub symlink: bool,
    /// Never opened or expanded.
    pub outside_root: bool,
    /// The target is missing, or a loop.
    pub broken: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub entries: Vec<DirEntry>,
    pub limited: bool,
}

/// `root` is canonical.
pub fn list_dir(root: &Path, rel: &Path, exclude: &Exclude) -> AppResult<DirListing> {
    let dir = resolve_in_root(root, rel)?;
    // The requested path is extended, so a linked folder lists under the link's own name. With a
    // `.` or `..` in it the canonical location is used, so every entry has one key and exclude
    // globs see a plain path.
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
        if exclude.is_excluded(&entry_rel, kind == EntryKind::Dir) {
            continue;
        }
        entries.push((
            crate::os_bytes::bytes(&name).to_vec(),
            DirEntry {
                name: name.to_string_lossy().into_owned(),
                path: relpath::encode(&entry_rel),
                kind,
                symlink,
                outside_root,
                broken,
            },
        ));
    }
    // The root's own `.kodare/` comes last, also when the list is cut off.
    let kodare = entries
        .iter()
        .position(|(_, e)| e.path == KODARE_DIR && e.kind == EntryKind::Dir)
        .map(|i| entries.swap_remove(i));
    // Equal names (case only) by their bytes, so the order is stable.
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
    entries.extend(kodare);
    Ok(DirListing {
        entries: entries.into_iter().map(|(_, e)| e).collect(),
        limited,
    })
}

pub(crate) struct Place<'a> {
    pub root: &'a Path,
    pub root_fd: BorrowedFd<'a>,
    pub dir: &'a Path,
    pub dir_fd: BorrowedFd<'a>,
}

/// `(kind, outsideRoot, broken)` of link `name`, decided by the guard so listing and opening agree.
/// A target outside the root on its face is not touched at all: listing must not trigger an
/// automount or a stale network mount.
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

/// Before any link is resolved; `target` is the link's text, relative to `dir`.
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

pub(crate) fn kind_of_mode(mode: sys::mode_t) -> EntryKind {
    match mode {
        sys::S_IFDIR => EntryKind::Dir,
        sys::S_IFREG => EntryKind::File,
        _ => EntryKind::Other,
    }
}
