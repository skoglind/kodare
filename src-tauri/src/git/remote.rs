//! The remotes of a repository (`git remote -v`).

use std::ffi::OsStr;
use std::path::Path;

use super::{git_quick, preflight, with_git, GitError, Ready};
use crate::proc::ProcError;

const MAX_REMOTES: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteList {
    /// (name, URL) in Git's order, each URL as Git uses it (`url.<base>.insteadOf` applied).
    Remotes(Vec<(String, String)>),
    GitMissing,
    NotRepository,
}

/// Empty also when Git is missing or failed.
pub fn remote_urls(root: &Path) -> Vec<String> {
    remotes(root).into_iter().map(|(_, url)| url).collect()
}

/// [`read_remotes`], with every other answer as "none".
pub fn remotes(root: &Path) -> Vec<(String, String)> {
    match read_remotes(root) {
        Ok(RemoteList::Remotes(list)) => list,
        _ => Vec::new(),
    }
}

pub fn read_remotes(root: &Path) -> Result<RemoteList, GitError> {
    with_git(RemoteList::GitMissing, |git| read_remotes_using(git, root))
}

/// One read, which runs nothing. A Git that is too old, a timeout or another failure is an error,
/// not "no remotes".
pub fn read_remotes_using(program: &OsStr, root: &Path) -> Result<RemoteList, GitError> {
    // Only the configuration is read, no objects: an older Git needs no check for a partial clone.
    if preflight(program, root, false)? == Ready::GitMissing {
        return Ok(RemoteList::GitMissing);
    }
    // `git remote -v` applies `url.<base>.insteadOf` itself, from every configuration file Git
    // reads: `gh:owner/name` names the repository it stands for.
    let out = match git_quick(program, root, &["remote".as_ref(), "-v".as_ref()]) {
        Err(ProcError::NotFound(_)) => return Ok(RemoteList::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) => out,
    };
    if !out.success() {
        let line = out.stderr_line();
        if line.contains("not a git repository") {
            return Ok(RemoteList::NotRepository);
        }
        return Err(GitError(format!("git remote failed: {line}")));
    }
    Ok(RemoteList::Remotes(parse_remote_v(&out.stdout)))
}

/// `name<TAB>url (fetch)`; a partial clone's line has a note after it.
fn parse_remote_v(out: &[u8]) -> Vec<(String, String)> {
    String::from_utf8_lossy(out)
        .lines()
        .filter_map(|line| {
            let (name, rest) = line.split_once('\t')?;
            let (url, _) = rest.split_once(" (fetch)")?;
            Some((name.to_owned(), url.to_owned()))
        })
        .take(MAX_REMOTES)
        .collect()
}
