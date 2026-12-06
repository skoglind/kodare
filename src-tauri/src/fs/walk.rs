//! The recursive walk shared by `fs_list_files` (Ctrl+P) and content search (AC-M3-32, ADR-0015, D-040).
//!
//! Breadth-first, so files near the root come before deep dependency trees and are still inside the caps. The Explorer
//! filter applies (exclude globs unless `show_excluded`), and so do Git's ignore rules (`.gitignore` at every level,
//! `.git/info/exclude`, `core.excludesFile`; [`super::gitignore`], H9) unless the project's `search.includeIgnored`
//! is on (D-137). Only real directories
//! are entered: a link to a directory is not followed (its target inside the root is walked under its own path, so
//! nothing is missed or listed twice, and link loops cannot occur, F-T-M3-04-05). A link to a file inside the root is
//! reported with `link: true` (Ctrl+P lists it; search skips it, as its target is searched). Links leaving the root
//! and broken links are skipped. Within a directory, entries come in the Explorer's order.
//!
//! Every directory is read from a descriptor opened beneath the root ([`super::beneath`], J16, D-146), and a file is
//! handed to the visitor as its directory's descriptor and its name, so a directory swapped for a link while the walk
//! runs never lists names, or lets search read text, from outside the root.

use std::collections::VecDeque;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use kodare_core::platform::sys::{self, AsFd, BorrowedFd};

use super::beneath;
use super::exclude::Exclude;
use super::gitignore::GitIgnore;
use super::list::{kind_of_mode, link_target, EntryKind, Place};

/// At most this many files are listed (AC-M3-32).
pub const MAX_FILES: usize = 50_000;
/// At most this many entries of one directory are looked at, and this many entries overall, so a pathological tree
/// (millions of entries or empty directories) bounds time and memory (F-T-M3-04-02). Reaching either sets `limited`.
pub const MAX_DIR_ENTRIES: usize = 200_000;
pub const MAX_TOTAL_ENTRIES: usize = 1_000_000;

/// What the visitor wants next.
pub enum Visit {
    Continue,
    Stop,
}

/// What the walk leaves out.
#[derive(Clone, Copy)]
pub struct Filter<'a> {
    /// The Explorer's exclude globs, applied unless `show_excluded` (the global "Show excluded files").
    pub exclude: &'a Exclude,
    pub show_excluded: bool,
    /// Git-ignored files listed too (the project's `search.includeIgnored`, D-137); otherwise Git's rules apply.
    pub include_ignored: bool,
}

/// One file found by the walk.
pub struct Found<'a> {
    /// Relative to the root (as the Explorer shows it).
    pub rel: &'a Path,
    /// The file's directory, opened beneath the root, and its name there: open it with
    /// [`beneath::open_child`] (never through a link).
    pub dir: BorrowedFd<'a>,
    pub name: &'a OsStr,
    /// A link to a file inside the root.
    pub link: bool,
}

/// Walks `root` (canonical) breadth-first and calls `visit` for each file, at most `max` times. `stop` is polled for
/// cancellation. Returns true when the walk ended early because a cap was reached (`limited`).
pub fn walk(
    root: &Path,
    filter: Filter<'_>,
    max: usize,
    stop: &dyn Fn() -> bool,
    visit: &mut dyn FnMut(Found<'_>) -> Visit,
) -> bool {
    walk_within(root, Path::new(""), filter, max, stop, visit)
}

/// [`walk`], visiting only the files under `within` (relative to the root, plain names only; empty = the whole root):
/// the search scope (TASK-000102). The walk still starts at the root and enters only the folders on the way to
/// `within`, so the exclude globs and Git's ignore rules apply exactly as in a walk of the whole root: it visits that
/// walk's files under `within`, no more (an excluded or ignored folder on the way hides everything below it).
pub fn walk_within(
    root: &Path,
    within: &Path,
    filter: Filter<'_>,
    max: usize,
    stop: &dyn Fn() -> bool,
    visit: &mut dyn FnMut(Found<'_>) -> Visit,
) -> bool {
    let Filter {
        exclude,
        show_excluded,
        include_ignored,
    } = filter;
    let git = (!include_ignored).then(|| GitIgnore::for_root(root));
    let Ok(root_fd) = beneath::open_root(root) else {
        return false;
    };
    // Each queued directory (relative to the root; only real directories, never through a link) carries the rules
    // of its parent; they are completed as it is entered.
    let mut queue: VecDeque<(PathBuf, Option<GitIgnore>)> = VecDeque::from([(PathBuf::new(), git)]);
    let mut files = 0usize;
    let mut seen_entries = 0usize;
    while let Some((rel_dir, git)) = queue.pop_front() {
        if stop() {
            return false;
        }
        let dir = root.join(&rel_dir);
        let git = git.map(|g| g.enter(&dir));
        // Beneath the root and not through a link at the last step (it was a real directory when it was queued).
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
                    _ => continue, // directory links, outside or broken links
                },
                sys::S_IFDIR | sys::S_IFREG => (kind_of_mode(mode), false),
                _ => continue,
            };
            if !show_excluded && exclude.is_excluded(&rel, kind == EntryKind::Dir) {
                continue;
            }
            if git
                .as_ref()
                .is_some_and(|g| g.is_ignored(&dir.join(&item.name), kind == EntryKind::Dir))
            {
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

/// `fs_list_files`: every file under the root (wire paths), breadth-first, capped (AC-M3-32).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileList {
    pub files: Vec<String>,
    /// More files exist than were listed.
    pub limited: bool,
}

pub fn list_files(root: &Path, filter: Filter<'_>, max: usize) -> FileList {
    let mut files = Vec::new();
    let limited = walk(root, filter, max, &|| false, &mut |found| {
        files.push(super::relpath::encode(found.rel));
        Visit::Continue
    });
    FileList { files, limited }
}
