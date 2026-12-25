//! The GitHub widget for a folder with several repositories: which of those found under it are
//! asked for, the most recently active first. The search is bounded, follows no link, and skips
//! hidden, heavy and excluded folders. How recently a repository was active is read from its Git
//! folder's file times, so choosing costs GitHub no request.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::fs::exclude::Exclude;
use crate::git::{GitError, RemoteList};
use crate::github::{project_repos_via, SshHostname};

/// The project folder itself is 0.
pub const MAX_DEPTH: usize = 4;
/// Looked into, per search.
pub const MAX_DIRS: usize = 4_000;
/// Each one's remotes are read.
pub const MAX_FOUND: usize = 24;
/// Heavy, and the repositories in them are not the project's.
pub const SKIPPED: &[&str] = &[
    "node_modules",
    "bower_components",
    "target",
    "vendor",
    "dist",
    "build",
    "out",
    "venv",
    "__pycache__",
    "site-packages",
    "Pods",
];

/// The project folder first, then each repository below it, by its path from there. Stops at the limits.
fn find_repositories(root: &Path, exclude: &Exclude) -> Vec<PathBuf> {
    let mut folders = vec![PathBuf::new()];
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::from([(PathBuf::new(), 0)]);
    let mut looked = 0usize;
    'search: while let Some((rel, depth)) = queue.pop_front() {
        if looked >= MAX_DIRS {
            break;
        }
        looked += 1;
        let Ok(entries) = std::fs::read_dir(root.join(&rel)) else {
            continue;
        };
        let mut names: Vec<std::ffi::OsString> = entries
            .filter_map(Result::ok)
            // Does not follow a link: a link to a folder is not a folder here.
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.file_name())
            .collect();
        names.sort();
        for name in names {
            let text = name.to_string_lossy();
            if text.starts_with('.') || SKIPPED.contains(&text.as_ref()) {
                continue;
            }
            let child = rel.join(&name);
            if exclude.is_excluded(&child, true) {
                continue;
            }
            let git = std::fs::symlink_metadata(root.join(&child).join(".git"));
            if git.is_ok_and(|m| m.is_dir() || m.is_file()) {
                if folders.len() >= MAX_FOUND {
                    break 'search;
                }
                folders.push(child.clone());
            }
            if depth + 1 < MAX_DEPTH {
                queue.push_back((child, depth + 1));
            }
        }
    }
    folders
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Asked {
    /// Nothing was found below the project folder: its own remotes, as Git read them.
    Root(Result<RemoteList, GitError>),
    /// The most recently active first.
    Found(Vec<String>),
}

/// `.git`, or the folder a `.git` file names when that lies under `root`: nothing outside the
/// project is looked at through it.
fn git_dir(root: &Path, folder: &Path) -> PathBuf {
    let dot = folder.join(".git");
    let named = kodare_core::gitdir::git_dir(folder).and_then(|target| {
        let target = target.canonicalize().ok()?;
        target
            .starts_with(root.canonicalize().ok()?)
            .then_some(target)
    });
    named.unwrap_or(dot)
}

/// The last commit, checkout, pull or fetch; [`SystemTime::UNIX_EPOCH`] when nothing says.
fn last_active(root: &Path, folder: &Path) -> SystemTime {
    let dir = git_dir(root, folder);
    ["HEAD", "logs/HEAD", "FETCH_HEAD"]
        .iter()
        .map(|name| dir.join(name))
        .chain([folder.join(".git")])
        .filter_map(|path| std::fs::symlink_metadata(path).ok())
        // The `.git` folder's own time changes with every index write (`git status`): it says
        // nothing.
        .filter(|meta| !meta.is_dir())
        .filter_map(|meta| meta.modified().ok())
        .max()
        .unwrap_or(SystemTime::UNIX_EPOCH)
}

/// Each repository once, at most [`crate::github::MAX_REPOS`]. With the project's exclude patterns, Git and the file times
/// as they are now.
pub fn asked(root: &Path, ssh_hostname: SshHostname) -> Asked {
    let read = crate::git::read_remotes;
    let folders = find_repositories(root, &crate::files::commands::exclude_for(root));
    if folders.len() == 1 {
        return Asked::Root(read(root));
    }
    let mut repos: Vec<(SystemTime, String)> = Vec::new();
    for rel in &folders {
        let folder = root.join(rel);
        let remotes = match read(&folder) {
            Ok(RemoteList::Remotes(remotes)) => remotes,
            Ok(RemoteList::GitMissing) => return Asked::Root(Ok(RemoteList::GitMissing)),
            Ok(RemoteList::NotRepository) | Err(_) => continue,
        };
        let at = last_active(root, &folder);
        for repo in project_repos_via(&remotes, ssh_hostname) {
            match repos
                .iter_mut()
                .find(|(_, known)| known.eq_ignore_ascii_case(&repo))
            {
                Some(known) => known.0 = known.0.max(at),
                None => repos.push((at, repo)),
            }
        }
    }
    if repos.is_empty() {
        return Asked::Root(read(root));
    }
    repos.sort_by_key(|repo| std::cmp::Reverse(repo.0));
    repos.truncate(crate::github::MAX_REPOS);
    Asked::Found(repos.into_iter().map(|(_, repo)| repo).collect())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// The project's `.git` may be a link to `/dev/zero`, or a file without an end.
    #[test]
    fn a_git_file_is_read_only_when_it_is_a_small_plain_file() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir(root.join("real")).unwrap();
        let dot = root.join(".git");
        std::fs::write(&dot, "gitdir: real\n").unwrap();
        assert_eq!(
            git_dir(root, root),
            root.join("real").canonicalize().unwrap()
        );
        std::fs::rename(&dot, root.join("pointer")).unwrap();
        std::os::unix::fs::symlink("pointer", &dot).unwrap();
        assert_eq!(git_dir(root, root), dot);
        std::fs::remove_file(&dot).unwrap();
        std::fs::write(&dot, format!("gitdir: real\n{}", " ".repeat(5000))).unwrap();
        assert_eq!(git_dir(root, root), dot);
    }
}
