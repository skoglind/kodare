//! The recursive walk of Ctrl+P and content search. Breadth-first, so files near the root come
//! before deep dependency trees and are still inside the limits. A link to a folder is not
//! followed: its target is walked under its own path, so nothing is listed twice and no loop
//! occurs. Every folder is read from a descriptor opened beneath the root, and a file is handed
//! over as that descriptor and its name, so a folder swapped for a link never gives names or text
//! from outside.

use std::collections::VecDeque;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use kodare_core::platform::sys::{self, AsFd, BorrowedFd};

use super::beneath;
use super::exclude::Exclude;
use super::gitignore::GitIgnore;
use super::list::{kind_of_mode, link_target, EntryKind, Place};

pub const MAX_FILES: usize = 50_000;
/// Per folder, and overall below: bounds time and memory on a pathological tree. Reaching either
/// sets `limited`.
pub const MAX_DIR_ENTRIES: usize = 200_000;
pub const MAX_TOTAL_ENTRIES: usize = 1_000_000;

pub enum Visit {
    Continue,
    Stop,
}

pub struct Found<'a> {
    /// Relative to the root.
    pub rel: &'a Path,
    /// The file's folder, opened beneath the root, and its name there: open it with
    /// [`beneath::open_child`], never through a link.
    pub dir: BorrowedFd<'a>,
    pub name: &'a OsStr,
    /// A link to a file inside the root: Ctrl+P lists it; search skips it, as its target is
    /// searched.
    pub link: bool,
}

/// `root` is canonical; at most `max` files. True when a limit ended the walk early.
pub fn walk(
    root: &Path,
    exclude: &Exclude,
    max: usize,
    stop: &dyn Fn() -> bool,
    visit: &mut dyn FnMut(Found<'_>) -> Visit,
) -> bool {
    walk_within(root, Path::new(""), exclude, max, stop, visit)
}

/// Only the files under `within` (relative to the root, plain names; empty: all). The walk still
/// starts at the root, so the exclude globs and the ignore rules apply exactly as in a walk of all
/// of it.
pub fn walk_within(
    root: &Path,
    within: &Path,
    exclude: &Exclude,
    max: usize,
    stop: &dyn Fn() -> bool,
    visit: &mut dyn FnMut(Found<'_>) -> Visit,
) -> bool {
    let git = GitIgnore::for_root(root);
    let Ok(root_fd) = beneath::open_root(root) else {
        return false;
    };
    // Each queued folder carries its parent's rules, completed as it is entered.
    let mut queue: VecDeque<(PathBuf, GitIgnore)> = VecDeque::from([(PathBuf::new(), git)]);
    let mut files = 0usize;
    let mut seen_entries = 0usize;
    while let Some((rel_dir, git)) = queue.pop_front() {
        if stop() {
            return false;
        }
        let dir = root.join(&rel_dir);
        let git = git.enter(&dir);
        // Not through a link at the last step: it was a real folder when it was queued.
        let Ok(dir_fd) = beneath::open_at(
            root_fd.as_fd(),
            &rel_dir,
            beneath::O_PATH | sys::O_DIRECTORY | sys::O_NOFOLLOW,
            0,
        ) else {
            continue;
        };
        let Ok(listing) = beneath::entries(dir_fd.as_fd(), MAX_DIR_ENTRIES, stop) else {
            continue;
        };
        if listing.stopped {
            return false;
        }
        if listing.more || seen_entries + listing.entries.len() > MAX_TOTAL_ENTRIES {
            return true;
        }
        seen_entries += listing.entries.len();
        let mut items: Vec<(String, beneath::Entry)> = listing
            .entries
            .into_iter()
            .map(|e| (e.name.to_string_lossy().to_lowercase(), e))
            .collect();
        items.sort_by(|(a, x), (b, y)| a.cmp(b).then_with(|| x.name.cmp(&y.name)));
        let place = Place {
            root,
            root_fd: root_fd.as_fd(),
            dir: &dir,
            dir_fd: dir_fd.as_fd(),
        };
        for (_, item) in items {
            if stop() {
                return false;
            }
            let rel = rel_dir.join(&item.name);
            // Outside the scope and not a folder on the way to it.
            let in_scope = rel.starts_with(within);
            if !in_scope && !within.starts_with(&rel) {
                continue;
            }
            let Ok(mode) = beneath::kind_at(dir_fd.as_fd(), &item) else {
                continue;
            };
            let (kind, link) = match mode {
                sys::S_IFLNK => match link_target(&place, &item.name, &rel) {
                    (EntryKind::File, false, false) => (EntryKind::File, true),
                    _ => continue, // links to folders, out of the root, or broken
                },
                sys::S_IFDIR | sys::S_IFREG => (kind_of_mode(mode), false),
                _ => continue,
            };
            if exclude.is_excluded(&rel, kind == EntryKind::Dir) {
                continue;
            }
            if git.is_ignored(&dir.join(&item.name), kind == EntryKind::Dir) {
                continue;
            }
            if kind == EntryKind::Dir {
                queue.push_back((rel, git.clone()));
                continue;
            }
            if !in_scope {
                continue; // a file where the scope's path has a folder
            }
            if files == max {
                return true;
            }
            files += 1;
            if let Visit::Stop = visit(Found {
                rel: &rel,
                dir: dir_fd.as_fd(),
                name: &item.name,
                link,
            }) {
                return false;
            }
        }
    }
    false
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileList {
    pub files: Vec<String>,
    pub limited: bool,
}

pub fn list_files(root: &Path, exclude: &Exclude, max: usize) -> FileList {
    let mut files = Vec::new();
    let limited = walk(root, exclude, max, &|| false, &mut |found| {
        files.push(super::relpath::encode(found.rel));
        Visit::Continue
    });
    FileList { files, limited }
}
