//! One commit: its message and files, and one file's change in it.

use std::ffi::OsStr;
use std::path::Path;

use serde::Serialize;

use super::{
    git, not_repository, preflight, repo_path, with_git, GitError, Ready, MAX_DIFF, MAX_LOG_TEXT,
};
use crate::fs::relpath;
use crate::os_bytes;
use crate::proc::ProcError;

pub const MAX_COMMIT_FILES: usize = 500;
/// In characters.
const MAX_MESSAGE: usize = 10_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    /// Git's letter: `A`dded, `M`odified, `D`eleted, `R`enamed, `C`opied, `T`ype changed.
    pub code: String,
    /// Relative to the repository's top level, as shown.
    pub display: String,
    /// The project's wire path; None when the file is outside the project root.
    pub path: Option<String>,
    /// A rename's or copy's origin, as shown.
    pub from: Option<String>,
    /// A wire path relative to the top level: exact, also for a name that is not UTF-8.
    pub repo_path: String,
    /// A wire path as `repo_path`.
    pub repo_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CommitDetail {
    NotRepository,
    GitMissing,
    /// For example a hash from before a rewrite or a garbage collection.
    NotFound,
    Commit(Box<CommitInfo>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub hash: String,
    /// Subject included; cut at [`MAX_MESSAGE`].
    pub message: String,
    pub author: String,
    pub email: String,
    /// Author time, seconds since the epoch.
    pub time: i64,
    /// "name <address>" when not the author.
    pub committer: Option<String>,
    /// Seconds since the epoch.
    pub commit_time: i64,
    /// Full hashes: none for a root commit, several for a merge.
    pub parents: Vec<String>,
    /// Against its first parent, or against nothing for a root commit.
    pub files: Vec<CommitFile>,
    pub more: bool,
    /// `owner/name`, for "Open on GitHub".
    pub github: Option<String>,
}

/// The page may name a commit by 4 to 64 hexadecimal digits.
pub fn valid_hash(hash: &str) -> bool {
    (4..=64).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn commit(root: &Path, hash: &str) -> Result<CommitDetail, GitError> {
    with_git(CommitDetail::GitMissing, |git| {
        commit_using(git, root, hash)
    })
}

/// The full hash and the project's place in the repository, else the state to report.
enum Found {
    Commit { full: String, prefix: String },
    Not(CommitDetail),
}

/// By `rev-parse` only.
fn find_commit(program: &OsStr, root: &Path, hash: &str) -> Result<Found, GitError> {
    if !valid_hash(hash) {
        return Err(GitError("not a commit hash".into()));
    }
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(Found::Not(CommitDetail::GitMissing));
    }
    let run = |args: &[&str]| {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        git(program, root, &args)
    };
    // The project's paths are relative to the top level.
    let prefix = match run(&["rev-parse", "--show-prefix"]) {
        Err(ProcError::NotFound(_)) => return Ok(Found::Not(CommitDetail::GitMissing)),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if not_repository(&line) {
                return Ok(Found::Not(CommitDetail::NotRepository));
            }
            return Err(GitError(format!("git rev-parse failed: {line}")));
        }
        Ok(out) => String::from_utf8_lossy(&out.stdout).trim_end().to_owned(),
    };
    let found = run(&[
        "rev-parse",
        "--verify",
        "--quiet",
        &format!("{hash}^{{commit}}"),
    ])?;
    if !found.success() {
        return Ok(Found::Not(CommitDetail::NotFound));
    }
    let full = String::from_utf8_lossy(&found.stdout).trim().to_owned();
    if !valid_hash(&full) {
        return Err(GitError("Git named no commit".into()));
    }
    Ok(Found::Commit { full, prefix })
}

/// `diff-tree --name-status` only: no diff text, no external program, nothing of the work tree
/// read. `github` is left to the command.
pub fn commit_using(program: &OsStr, root: &Path, hash: &str) -> Result<CommitDetail, GitError> {
    let (full, prefix) = match find_commit(program, root, hash)? {
        Found::Commit { full, prefix } => (full, prefix),
        Found::Not(detail) => return Ok(detail),
    };
    let run = |args: &[&str]| {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        git(program, root, &args)
    };
    let out = run(&[
        "log",
        "-1",
        "--no-show-signature",
        "--no-color",
        "--format=%P%x00%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%B",
        &full,
        "--",
    ])?;
    if !out.success() {
        return Err(GitError(format!("git log failed: {}", out.stderr_line())));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.splitn(8, '\0');
    let mut next = || parts.next().unwrap_or("");
    let parents: Vec<String> = next()
        .split_whitespace()
        .filter(|p| valid_hash(p))
        .map(str::to_owned)
        .collect();
    let cut = |s: &str| s.chars().take(MAX_LOG_TEXT).collect::<String>();
    let (author, email) = (cut(next()), cut(next()));
    let time = next().trim().parse().unwrap_or(0);
    let (committer, committer_email) = (cut(next()), cut(next()));
    let commit_time = next().trim().parse().unwrap_or(0);
    let message = next().trim_end().chars().take(MAX_MESSAGE).collect();
    let committer = (committer != author || committer_email != email).then(|| {
        if committer_email.is_empty() {
            committer
        } else {
            format!("{committer} <{committer_email}>")
        }
    });
    let mut args = vec![
        "diff-tree",
        "-r",
        "-z",
        "--no-commit-id",
        "--name-status",
        "--find-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
    ];
    match parents.first() {
        Some(p) => args.push(p),
        None => args.push("--root"),
    }
    args.extend([full.as_str(), "--"]);
    let out = run(&args)?;
    if !out.success() {
        return Err(GitError(format!(
            "git diff-tree failed: {}",
            out.stderr_line()
        )));
    }
    let mut files = parse_name_status(&out.stdout, Path::new(&prefix));
    let more = files.len() > MAX_COMMIT_FILES;
    files.truncate(MAX_COMMIT_FILES);
    Ok(CommitDetail::Commit(Box::new(CommitInfo {
        hash: full,
        message,
        author,
        email,
        time,
        committer,
        commit_time,
        parents,
        files,
        more,
        github: None,
    })))
}

/// `X\0path\0`, or `R<score>\0from\0to\0` for a rename or copy (`C`). `prefix` is the project
/// root's place in the repository.
pub fn parse_name_status(out: &[u8], prefix: &Path) -> Vec<CommitFile> {
    let mut fields = out.split(|b| *b == 0).filter(|f| !f.is_empty());
    let mut files = Vec::new();
    let shown = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    let wire = |b: &[u8]| relpath::encode(&os_bytes::path(b));
    while let Some(status) = fields.next() {
        let Some(&kind) = status.first() else {
            continue;
        };
        let pair = matches!(kind, b'R' | b'C');
        let from = if pair { fields.next() } else { None };
        let Some(path) = fields.next() else {
            break;
        };
        let p = os_bytes::path(path);
        files.push(CommitFile {
            code: (kind as char).to_string(),
            display: shown(path),
            path: p.strip_prefix(prefix).ok().map(relpath::encode),
            from: from.map(shown),
            repo_path: wire(path),
            repo_from: from.map(wire),
        });
        if files.len() > MAX_COMMIT_FILES {
            break;
        }
    }
    files
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CommitDiff {
    NotRepository,
    GitMissing,
    NotFound,
    /// Against the first parent; empty when the commit did not change the file.
    Diff {
        text: String,
        /// At [`MAX_DIFF`] bytes.
        truncated: bool,
    },
}

pub fn commit_diff(
    root: &Path,
    hash: &str,
    file: &Path,
    from: Option<&Path>,
) -> Result<CommitDiff, GitError> {
    with_git(CommitDiff::GitMissing, |git| {
        commit_diff_using(git, root, hash, file, from)
    })
}

/// `file` is relative to the repository's top level. A diff of two trees reads no work-tree file,
/// so no filter runs; no external diff or textconv program either.
pub fn commit_diff_using(
    program: &OsStr,
    root: &Path,
    hash: &str,
    file: &Path,
    from: Option<&Path>,
) -> Result<CommitDiff, GitError> {
    repo_path(file)?;
    if let Some(from) = from {
        repo_path(from)?;
    }
    let full = match find_commit(program, root, hash)? {
        Found::Commit { full, .. } => full,
        Found::Not(CommitDetail::GitMissing) => return Ok(CommitDiff::GitMissing),
        Found::Not(CommitDetail::NotRepository) => return Ok(CommitDiff::NotRepository),
        Found::Not(_) => return Ok(CommitDiff::NotFound),
    };
    let run = |args: &[&OsStr]| git(program, root, args);
    let out = run(&[
        "log".as_ref(),
        "-1".as_ref(),
        "--no-show-signature".as_ref(),
        "--no-color".as_ref(),
        "--format=%P".as_ref(),
        full.as_ref(),
        "--".as_ref(),
    ])?;
    if !out.success() {
        return Err(GitError(format!("git log failed: {}", out.stderr_line())));
    }
    let parents = String::from_utf8_lossy(&out.stdout).into_owned();
    let parent = parents.split_whitespace().next().filter(|p| valid_hash(p));
    // `top`: wherever in the repository the project is.
    let spec = |p: &Path| {
        let mut s = std::ffi::OsString::from(":(top,literal)");
        s.push(p.as_os_str());
        s
    };
    let (file_spec, from_spec) = (spec(file), from.map(spec));
    let mut args: Vec<&OsStr> = [
        "diff-tree",
        "-r",
        "-p",
        "--no-commit-id",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
    ]
    .iter()
    .map(OsStr::new)
    .collect();
    args.push(OsStr::new(if from_spec.is_some() {
        "--find-renames"
    } else {
        "--no-renames"
    }));
    match parent {
        Some(p) => args.push(p.as_ref()),
        None => args.push("--root".as_ref()),
    }
    args.extend([full.as_ref(), "--".as_ref(), file_spec.as_os_str()]);
    if let Some(f) = &from_spec {
        args.push(f.as_os_str());
    }
    let out = run(&args)?;
    if !out.success() {
        return Err(GitError(format!(
            "git diff-tree failed: {}",
            out.stderr_line()
        )));
    }
    let truncated = out.stdout.len() > MAX_DIFF;
    let bytes = &out.stdout[..out.stdout.len().min(MAX_DIFF)];
    Ok(CommitDiff::Diff {
        text: String::from_utf8_lossy(bytes).into_owned(),
        truncated,
    })
}
