//! The GitHub widget across several repositories (TASK-000031): the Git repositories under a project folder, their
//! github.com repositories for the project's settings (`github_repositories`, a checkbox each), and which of them the
//! widget asks for (`workspace.github.repos`; unset: the project root's own, as before).
//!
//! The search is bounded: at most [`MAX_DEPTH`] folders deep, [`MAX_DIRS`] folders looked into and [`MAX_FOUND`]
//! repositories found. It never follows a symbolic link (a link to a folder is not looked into, so nothing outside
//! the project is reached through one), and leaves out hidden folders (`.git`, `.claude`, …), the heavy or vendored
//! ones of [`SKIPPED`] and what the project's `explorer.exclude` patterns exclude (the Explorer's own list). A folder
//! is a repository when it holds `.git` (a folder, or a file as in a worktree or submodule); its remotes are read as
//! for the root ([`crate::git::read_remotes`]: configuration only, nothing run in the project). Only repositories
//! found under the project are ever asked for (H9): a ticked name that is no longer found is left out.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::fs::exclude::Exclude;
use crate::git::{GitError, RemoteList};
use crate::github::{project_repos_via, SshHostname};

/// How deep below the project folder repositories are looked for (the project folder itself is 0).
pub const MAX_DEPTH: usize = 4;
/// The most folders looked into in one search.
pub const MAX_DIRS: usize = 4_000;
/// The most Git repositories found in one search (each one's remotes are read).
pub const MAX_FOUND: usize = 24;
/// Folders never looked into: dependencies, build output and virtual environments (heavy, and their repositories are
/// not the project's).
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

/// The Git repositories under a project folder: the folder itself first (it may be one, or lie inside one), then the
/// folders holding `.git`, breadth first and by name; each relative to the project (`""` for the project folder).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub folders: Vec<PathBuf>,
    /// The search stopped at [`MAX_DIRS`] or [`MAX_FOUND`]: there may be more.
    pub truncated: bool,
}

/// Looks for Git repositories under `root` (see the module's description for the bounds).
pub fn find_repositories(root: &Path, exclude: &Exclude) -> Found {
    let mut folders = vec![PathBuf::new()];
    let mut truncated = false;
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::from([(PathBuf::new(), 0)]);
    let mut looked = 0usize;
    'search: while let Some((rel, depth)) = queue.pop_front() {
        if looked >= MAX_DIRS {
            truncated = true;
            break;
        }
        looked += 1;
        let Ok(entries) = std::fs::read_dir(root.join(&rel)) else {
            continue;
        };
        let mut names: Vec<std::ffi::OsString> = entries
            .filter_map(Result::ok)
            // `file_type` does not follow a symbolic link: a link to a folder is not a folder here.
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
                    truncated = true;
                    break 'search;
                }
                folders.push(child.clone());
            }
            if depth + 1 < MAX_DEPTH {
                queue.push_back((child, depth + 1));
            }
        }
    }
    Found { folders, truncated }
}

/// A folder as the settings show it: `/`-separated, relative to the project (`""` for the project folder) — also on
/// Windows, whose own separator is `\`.
fn shown(rel: &Path) -> String {
    let names: Vec<_> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect();
    names.join("/")
}

/// One github.com repository found under the project, with the folders whose remotes name it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoChoice {
    /// `owner/name`.
    pub repo: String,
    /// Relative to the project, `""` for the project folder (at most 5 listed).
    pub folders: Vec<String>,
    /// A remote of the project folder's own repository: the widget's default.
    pub root: bool,
}

/// Folders listed per repository in [`RepoChoice::folders`].
const MAX_FOLDERS_LISTED: usize = 5;

/// The github.com repositories found under a project (`github_repositories`), for its settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum GithubRepos {
    Found {
        /// The project folder's own first (`origin` first), then in the order the folders were found.
        repos: Vec<RepoChoice>,
        /// The search stopped at its bounds: a repository further down may be missing.
        truncated: bool,
        /// Repositories whose remotes could not be read (a Git failure).
        unreadable: u32,
    },
    /// No `git` executable: no remotes can be read.
    GitMissing,
}

/// Reads one folder's remotes (`crate::git::read_remotes`; tests: a fake).
pub type ReadRemotes<'a> = &'a dyn Fn(&Path) -> Result<RemoteList, GitError>;

/// The github.com repositories of the folders `found` (see [`GithubRepos`]); SSH host aliases resolved by
/// `ssh_hostname`.
pub fn repo_choices(
    root: &Path,
    found: &Found,
    read: ReadRemotes,
    ssh_hostname: SshHostname,
) -> GithubRepos {
    let mut repos: Vec<RepoChoice> = Vec::new();
    let mut unreadable = 0u32;
    for (i, rel) in found.folders.iter().enumerate() {
        let remotes = match read(&root.join(rel)) {
            Ok(RemoteList::Remotes(remotes)) => remotes,
            Ok(RemoteList::GitMissing) => return GithubRepos::GitMissing,
            Ok(RemoteList::NotRepository) => continue,
            Err(_) => {
                unreadable += 1;
                continue;
            }
        };
        for repo in project_repos_via(&remotes, ssh_hostname) {
            match repos
                .iter_mut()
                .find(|c| c.repo.eq_ignore_ascii_case(&repo))
            {
                Some(known) => {
                    if known.folders.len() < MAX_FOLDERS_LISTED {
                        known.folders.push(shown(rel));
                    }
                }
                None => repos.push(RepoChoice {
                    repo,
                    folders: vec![shown(rel)],
                    root: i == 0,
                }),
            }
        }
    }
    GithubRepos::Found {
        repos,
        truncated: found.truncated,
        unreadable,
    }
}

/// Which of `ticked` (`workspace.github.repos`) are github.com repositories of the folders `found`, in the order
/// found, at most [`crate::github::MAX_REPOS`]; the folders' remotes are read until every ticked one is found. Err when
/// Git is missing.
pub fn ticked_found(
    root: &Path,
    found: &Found,
    ticked: &[String],
    read: ReadRemotes,
    ssh_hostname: SshHostname,
) -> Result<Vec<String>, NoGit> {
    let mut chosen: Vec<String> = Vec::new();
    let wanted = |repo: &str| ticked.iter().any(|t| t.eq_ignore_ascii_case(repo));
    let all = ticked
        .iter()
        .filter(|t| crate::github::valid_repo(t))
        .count();
    for rel in &found.folders {
        if chosen.len() >= all.min(crate::github::MAX_REPOS) {
            break;
        }
        let remotes = match read(&root.join(rel)) {
            Ok(RemoteList::Remotes(remotes)) => remotes,
            Ok(RemoteList::GitMissing) => return Err(NoGit),
            Ok(RemoteList::NotRepository) | Err(_) => continue,
        };
        for repo in project_repos_via(&remotes, ssh_hostname) {
            if wanted(&repo)
                && !chosen.iter().any(|c| c.eq_ignore_ascii_case(&repo))
                && chosen.len() < crate::github::MAX_REPOS
            {
                chosen.push(repo);
            }
        }
    }
    Ok(chosen)
}

/// No `git` executable (see [`ticked_found`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NoGit;

/// What the GitHub widget asks for in a project.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Asked {
    /// `workspace.github.repos` is not set: the project root's remotes, as Git read them.
    Root(Result<RemoteList, GitError>),
    /// The ticked repositories found under the project (empty: none ticked, or none of them found).
    Chosen(Vec<String>),
    /// Repositories are ticked, but Git is missing to find them.
    GitMissing,
}

/// [`Asked`] for the project at `root` whose `workspace.github.repos` is `setting`.
pub fn asked_using(
    root: &Path,
    setting: Option<&[String]>,
    exclude: &Exclude,
    read: ReadRemotes,
    ssh_hostname: SshHostname,
) -> Asked {
    match setting {
        None => Asked::Root(read(root)),
        Some([]) => Asked::Chosen(Vec::new()),
        Some(ticked) => {
            let found = find_repositories(root, exclude);
            match ticked_found(root, &found, ticked, read, ssh_hostname) {
                Ok(chosen) => Asked::Chosen(chosen),
                Err(NoGit) => Asked::GitMissing,
            }
        }
    }
}

/// [`asked_using`] with the project's settings, exclude patterns and Git as they are now.
pub fn asked(root: &Path, ssh_hostname: SshHostname) -> Asked {
    let setting = crate::settings::load_project(root, &mut Vec::new())
        .github
        .repos;
    asked_using(
        root,
        setting.as_deref(),
        &crate::fs::commands::exclude_for(root),
        &crate::git::read_remotes,
        ssh_hostname,
    )
}

/// The github.com repositories found under project `id`, for the checkboxes of its settings
/// (`github_repositories`), off the async runtime.
#[tauri::command]
pub async fn github_repositories(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> crate::error::AppResult<GithubRepos> {
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let found = find_repositories(&root, &crate::fs::commands::exclude_for(&root));
        repo_choices(
            &root,
            &found,
            &crate::git::read_remotes,
            &crate::github::ssh_lookup(),
        )
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))
}
