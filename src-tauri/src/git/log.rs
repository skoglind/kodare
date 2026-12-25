//! Commits in a list: a path's history, unpushed commits and stashes.

use std::ffi::OsStr;
use std::path::Path;

use serde::Serialize;

use super::{git, guarded_entry, not_repository, preflight, with_git, GitError, Ready};
use crate::proc::{self, ProcError};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    /// Committer time, seconds since the epoch.
    pub time: i64,
}

/// Of the unpushed commits and of the stash entries.
pub const MAX_LISTED: usize = 50;

/// The newest `n` commits of `revision` (the arguments before `--`), and whether there are more.
/// `subject`: `%s`, or `%gs` for a reflog entry's own.
pub(super) fn listed_commits(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
    revision: &[&str],
    subject: &str,
    n: usize,
) -> Option<(Vec<Commit>, bool)> {
    let count = format!("--max-count={}", n + 1);
    let format = format!("--format=%h%x1f%ct%x1f%an%x1f{subject}");
    let mut args: Vec<&OsStr> = [
        "log",
        count.as_str(),
        "--no-show-signature",
        "--no-color",
        "-z",
        format.as_str(),
    ]
    .into_iter()
    .map(OsStr::new)
    .collect();
    args.extend(revision.iter().map(OsStr::new));
    args.push("--".as_ref());
    let out = git(root, &args).ok().filter(proc::Output::success)?;
    let mut commits = parse_log(&out.stdout);
    let more = commits.len() > n;
    commits.truncate(n);
    Some((commits, more))
}

pub(super) fn last_commit(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
) -> Result<Option<Commit>, GitError> {
    let out = git(
        root,
        &[
            "log".as_ref(),
            "-1".as_ref(),
            "--no-show-signature".as_ref(),
            "--no-color".as_ref(),
            "--format=%h%x00%s%x00%an%x00%ct".as_ref(),
            "HEAD".as_ref(),
            "--".as_ref(),
        ],
    )?;
    if !out.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.trim_end_matches('\n').split('\0');
    let (Some(hash), Some(subject), Some(author), Some(time)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Ok(None);
    };
    Ok(Some(Commit {
        hash: hash.to_owned(),
        subject: subject.to_owned(),
        author: author.to_owned(),
        time: time.trim().parse().unwrap_or(0),
    }))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum GitLog {
    Commits { commits: Vec<Commit>, more: bool },
    NotRepository,
    GitMissing,
}

/// Characters kept of a subject or author.
pub(super) const MAX_LOG_TEXT: usize = 300;

/// `git log -z --format=%h%x1f%ct%x1f%an%x1f%s`; a record that does not fit is skipped.
pub fn parse_log(out: &[u8]) -> Vec<Commit> {
    let cut = |s: &str| s.chars().take(MAX_LOG_TEXT).collect::<String>();
    out.split(|b| *b == 0)
        .filter(|r| !r.is_empty())
        .filter_map(|r| {
            let text = String::from_utf8_lossy(r);
            let mut parts = text.trim_start_matches('\n').splitn(4, '\x1f');
            let hash = parts.next()?.to_owned();
            let time = parts.next()?.trim().parse().ok()?;
            let author = cut(parts.next()?);
            let subject = cut(parts.next()?);
            (!hash.is_empty()).then_some(Commit {
                hash,
                subject,
                author,
                time,
            })
        })
        .collect()
}

/// Of one file or folder.
pub const MAX_HISTORY: usize = 500;

pub fn history(root: &Path, rel: &Path) -> Result<GitLog, GitError> {
    with_git(GitLog::GitMissing, |git| history_using(git, root, rel))
}

/// `rel`: a file, followed across renames, or a folder; empty: the project folder.
pub fn history_using(program: &OsStr, root: &Path, rel: &Path) -> Result<GitLog, GitError> {
    let (rel, file) = guarded_entry(root, rel)?;
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(GitLog::GitMissing);
    }
    let run = |args: &[&OsStr]| git(program, root, args);
    match run(&[
        "rev-parse".as_ref(),
        "--verify".as_ref(),
        "--quiet".as_ref(),
        "HEAD^{commit}".as_ref(),
    ]) {
        Err(ProcError::NotFound(_)) => return Ok(GitLog::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if not_repository(&line) {
                return Ok(GitLog::NotRepository);
            }
            // No commits yet.
            return Ok(GitLog::Commits {
                commits: Vec::new(),
                more: false,
            });
        }
        Ok(_) => {}
    }
    let mut spec = std::ffi::OsString::new();
    if rel.as_os_str().is_empty() {
        spec.push(".");
    } else {
        spec.push(":(literal)");
        spec.push(rel.as_os_str());
    }
    let count = format!("--max-count={}", MAX_HISTORY + 1);
    let mut args: Vec<&OsStr> = [
        "log",
        count.as_str(),
        "--no-show-signature",
        "--no-color",
        "-z",
        "--format=%h%x1f%ct%x1f%an%x1f%s",
    ]
    .into_iter()
    .map(OsStr::new)
    .collect();
    // `--follow` takes one path only.
    if file {
        args.push("--follow".as_ref());
    }
    args.extend(["HEAD".as_ref(), "--".as_ref(), spec.as_os_str()]);
    let out = run(&args)?;
    if !out.success() {
        return Err(GitError(format!("git log failed: {}", out.stderr_line())));
    }
    let mut commits = parse_log(&out.stdout);
    let more = commits.len() > MAX_HISTORY;
    commits.truncate(MAX_HISTORY);
    Ok(GitLog::Commits { commits, more })
}
