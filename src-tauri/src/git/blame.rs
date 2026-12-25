//! `git blame`.

use std::ffi::OsStr;
use std::path::Path;

use serde::Serialize;

use super::{filter_overrides, git, guarded_file, with_git, work_tree, GitError, WorkTree};
use crate::proc;

/// Files with more lines get no blame.
pub const MAX_BLAME_LINES: usize = 100_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    /// 8 characters; empty for lines not committed yet.
    pub hash: String,
    pub author: String,
    /// Author time, seconds since the epoch.
    pub time: i64,
    pub summary: String,
    /// Differs from what HEAD has.
    pub uncommitted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileBlame {
    NotRepository,
    GitMissing,
    /// Untracked, missing, or too large.
    Unavailable,
    Blame {
        commits: Vec<BlameCommit>,
        /// Per line of the file on disk (0-based), an index into `commits`.
        lines: Vec<u32>,
    },
}

/// `rel` as it is on disk.
pub fn blame(root: &Path, rel: &Path) -> Result<FileBlame, GitError> {
    with_git(FileBlame::GitMissing, |git| blame_using(git, root, rel))
}

/// Read-only as [`super::diff_using`] is: the safe flags, no textconv, every filter driver off, the
/// path guard. Also no ignore-revs file.
pub fn blame_using(program: &OsStr, root: &Path, rel: &Path) -> Result<FileBlame, GitError> {
    let guarded = guarded_file(root, rel)?;
    if !root.join(&guarded).is_file() {
        return Ok(FileBlame::Unavailable);
    }
    match work_tree(program, root)? {
        WorkTree::GitMissing => return Ok(FileBlame::GitMissing),
        WorkTree::Outside => return Ok(FileBlame::NotRepository),
        WorkTree::Inside => {}
    }
    let git = |cwd: &Path, args: &[&OsStr]| git(program, cwd, args);
    let filters = filter_overrides(&git, root)?;
    let mut args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    args.extend(proc::args(
        &[
            "-c",
            "blame.ignoreRevsFile=",
            "blame",
            "--porcelain",
            "--no-textconv",
        ],
        &[guarded.as_os_str()],
    ));
    let out = git(root, &args)?;
    if !out.success() {
        // Untracked, or no commit yet.
        return Ok(FileBlame::Unavailable);
    }
    Ok(parse_blame(&out.stdout).unwrap_or(FileBlame::Unavailable))
}

/// None: more than [`MAX_BLAME_LINES`] lines.
pub fn parse_blame(out: &[u8]) -> Option<FileBlame> {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut index: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    let mut lines: Vec<u32> = Vec::new();
    // Of the entry being read.
    let mut current: Option<u32> = None;
    for line in out.split(|b| *b == b'\n') {
        if line.first() == Some(&b'\t') {
            // An entry ends with the file's own line.
            if let Some(c) = current {
                lines.push(c);
            }
            if lines.len() > MAX_BLAME_LINES {
                return None;
            }
            continue;
        }
        let text = String::from_utf8_lossy(line);
        let mut words = text.splitn(2, ' ');
        let first = words.next().unwrap_or("");
        let rest = words.next().unwrap_or("");
        if matches!(first.len(), 40 | 64) && first.bytes().all(|b| b.is_ascii_hexdigit()) {
            let i = *index.entry(first.to_owned()).or_insert_with(|| {
                let uncommitted = first.bytes().all(|b| b == b'0');
                commits.push(BlameCommit {
                    hash: if uncommitted {
                        String::new()
                    } else {
                        first[..8].to_owned()
                    },
                    author: String::new(),
                    time: 0,
                    summary: String::new(),
                    uncommitted,
                });
                (commits.len() - 1) as u32
            });
            current = Some(i);
            continue;
        }
        let Some(c) = current.and_then(|i| commits.get_mut(i as usize)) else {
            continue;
        };
        match first {
            "author" => c.author = rest.to_owned(),
            "author-time" => c.time = rest.trim().parse().unwrap_or(0),
            "summary" => c.summary = rest.to_owned(),
            _ => {}
        }
    }
    Some(FileBlame::Blame { commits, lines })
}
