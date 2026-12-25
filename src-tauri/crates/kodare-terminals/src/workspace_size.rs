//! How big the AI workspace's files are, against the limits, which are only here. Kodare measures
//! and tells Claude Code (`pty::followers::compact`), which compacts. Never the decisions and tasks:
//! they have their own archive and are never edited. Reads only, and follows no link.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::aiws::context::Base;

use kodare_core::fs::guard::resolve_in_root;

pub use crate::pty::followers::compact::{Oversize, KB};

/// `worklog/worklog.md`: older entries become one summary per month.
pub const WORKLOG_LIMIT: u64 = 64 * KB;
/// In `documentation/`, `workspace/` or `changelog/`: one subject per file.
pub const DOCUMENT_LIMIT: u64 = 32 * KB;
/// The project's: the latest versions in full, older ones a few lines per month.
pub const CHANGELOG_LIMIT: u64 = 32 * KB;
/// One line per file.
pub const INDEX_LIMIT: u64 = 3 * KB / 2;
/// One subject.
pub const MEMORY_LIMIT: u64 = KB;

/// Whose Markdown files are measured, with the limit of one file.
const FOLDERS: &[(&str, u64)] = &[
    ("documentation", DOCUMENT_LIMIT),
    ("workspace", DOCUMENT_LIMIT),
    ("changelog", DOCUMENT_LIMIT),
    ("memory", MEMORY_LIMIT),
];
/// In one pass, and the deepest folder.
const MAX_FILES: usize = 5000;
const MAX_DEPTH: usize = 8;

fn size_of(path: &Path) -> Option<u64> {
    let meta = fs::symlink_metadata(path).ok()?;
    meta.is_file().then_some(meta.len())
}

fn is_markdown(name: &OsStr) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

/// Every Markdown file under `dir` (canonical), with its path below `shown` and its size.
fn walk(dir: &Path, shown: &str, depth: usize, out: &mut Vec<(String, PathBuf, u64)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_key(fs::DirEntry::file_name);
    for e in entries {
        if out.len() >= MAX_FILES {
            return;
        }
        let Ok(kind) = e.file_type() else { continue };
        let name = e.file_name();
        let Some(name) = name.to_str() else { continue };
        let rel = format!("{shown}/{name}");
        if kind.is_dir() && depth < MAX_DEPTH {
            walk(&e.path(), &rel, depth + 1, out);
        } else if kind.is_file() && is_markdown(OsStr::new(name)) {
            if let Some(size) = size_of(&e.path()) {
                out.push((rel, e.path(), size));
            }
        }
    }
}

fn limit_of(rel: &str, folder_limit: u64) -> u64 {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    if name == "INDEX.md" {
        INDEX_LIMIT
    } else {
        folder_limit
    }
}

/// The largest overshoot first; `base`: the AI workspace.
pub fn measure(base: &Base, project: &Path, tracked: &dyn Fn(&Path) -> bool) -> Vec<Oversize> {
    let mut found: Vec<(String, PathBuf, u64, u64)> = Vec::new();
    let at = |rel: &str| resolve_in_root(&base.root, &base.rel.join(rel)).ok();
    if let Some(p) = at("worklog/worklog.md") {
        if let Some(size) = size_of(&p) {
            found.push(("worklog/worklog.md".into(), p, size, WORKLOG_LIMIT));
        }
    }
    if let Some(p) = at("INDEX.md") {
        if let Some(size) = size_of(&p) {
            found.push(("INDEX.md".into(), p, size, INDEX_LIMIT));
        }
    }
    for (folder, limit) in FOLDERS {
        let Some(dir) = at(folder).filter(|p| p.is_dir()) else {
            continue;
        };
        let mut files = Vec::new();
        walk(&dir, folder, 1, &mut files);
        for (rel, path, size) in files {
            let limit = limit_of(&rel, *limit);
            found.push((rel, path, size, limit));
        }
    }
    if let Ok(p) = resolve_in_root(project, Path::new("CHANGELOG.md")) {
        if let Some(size) = size_of(&p) {
            found.push(("CHANGELOG.md".into(), p, size, CHANGELOG_LIMIT));
        }
    }
    let mut over: Vec<Oversize> = found
        .into_iter()
        .filter(|(_, _, size, limit)| size > limit)
        .map(|(path, file, bytes, limit)| Oversize {
            in_git: tracked(&file),
            path,
            bytes,
            limit,
        })
        .collect();
    over.sort_by(|a, b| {
        (b.bytes - b.limit)
            .cmp(&(a.bytes - a.limit))
            .then(a.path.cmp(&b.path))
    });
    over
}

/// In whatever repository holds it: `git ls-files --error-unmatch` run beside the file.
fn git_tracks(file: &Path) -> bool {
    let (Some(git), Some(dir), Some(name)) = (
        kodare_core::git::find_git(),
        file.parent(),
        file.file_name(),
    ) else {
        return false;
    };
    let mut pathspec = std::ffi::OsString::from(":(literal)");
    pathspec.push(name);
    kodare_core::git::git(
        git.as_os_str(),
        dir,
        &kodare_core::process::args(&["ls-files", "--error-unmatch"], &[&pathspec]),
    )
    .is_ok_and(|o| o.success())
}

/// Empty when there is no readable AI workspace.
pub fn of_project(root: &Path, project: &uuid::Uuid) -> Vec<Oversize> {
    let ctx = kodare_core::aiws::context(root, project);
    let base = ctx.base.map(|base| measure(&base, root, &git_tracks));
    base.unwrap_or_default()
}
