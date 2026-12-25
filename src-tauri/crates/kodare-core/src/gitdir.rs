//! Where a working folder's Git directory is, and the branch it is on, without running Git.

use std::path::{Path, PathBuf};

use crate::files::{self, Links};
use crate::fs::network::is_foreign;
use crate::platform::os::canonicalize;

/// A `.git` file (`gitdir: …`), a `commondir` file or a `HEAD` is one short line.
pub const MAX_POINTER_BYTES: u64 = 4096;

/// The text of a pointer file (`.git` file, `commondir`) when it is a regular file of at most [`MAX_POINTER_BYTES`]:
/// never through a link, never blocking.
pub fn read_pointer(path: &Path) -> Option<String> {
    String::from_utf8(files::read(path, Links::Refuse, MAX_POINTER_BYTES).ok()?).ok()
}

/// What a pointer file in `dir` names (relative to `dir` or absolute). The project wrote it: a server
/// that `dir` is not on is not contacted for it.
fn pointed(dir: &Path, target: &str) -> Option<PathBuf> {
    (!is_foreign(Path::new(target), &[dir])).then(|| dir.join(target))
}

/// Of the working folder `top`: its `.git`, or the folder a `.git` file names in its `gitdir: <path>`
/// line, which need not exist. None without a `.git`, and for one that names nothing usable.
pub fn git_dir(top: &Path) -> Option<PathBuf> {
    let dot = top.join(".git");
    if dot.symlink_metadata().ok()?.is_dir() {
        return Some(dot);
    }
    let text = read_pointer(&dot)?;
    pointed(top, text.lines().next()?.strip_prefix("gitdir:")?.trim())
}

/// The Git folder all worktrees share: a linked worktree's `git_dir` names it in `commondir`.
pub fn common_dir(git_dir: &Path) -> PathBuf {
    read_pointer(&git_dir.join("commondir"))
        .and_then(|common| pointed(git_dir, common.trim()))
        .unwrap_or_else(|| git_dir.to_owned())
}

/// The branch checked out in the working folder `dir` is in; None outside a repository and on no branch.
pub fn branch(dir: &Path) -> Option<String> {
    let top = dir
        .ancestors()
        .find(|d| d.join(".git").symlink_metadata().is_ok())?;
    let head = read_pointer(&git_dir(top)?.join("HEAD"))?;
    Some(head.trim().strip_prefix("ref: refs/heads/")?.to_owned())
}

/// The linked worktree that `dir` is in, and the checkout with the repository itself; both canonical. None in that one.
pub fn main_checkout(dir: &Path) -> Option<(PathBuf, PathBuf)> {
    let top = dir
        .ancestors()
        .find(|d| d.join(".git").symlink_metadata().is_ok())?;
    let git = git_dir(top)?;
    let common = canonicalize(common_dir(&git)).ok()?;
    if common == canonicalize(&git).ok()? || common.file_name()? != ".git" {
        return None;
    }
    Some((canonicalize(top).ok()?, common.parent()?.to_path_buf()))
}

/// The linked worktrees (`git worktree add`) of the repository `dir` is in, canonical: only those whose folder is there, and
/// not the one `dir` itself is in.
pub fn other_worktrees(dir: &Path) -> Vec<PathBuf> {
    let Some(top) = dir
        .ancestors()
        .find(|d| d.join(".git").symlink_metadata().is_ok())
    else {
        return Vec::new();
    };
    let own = canonicalize(top).ok();
    let linked = git_dir(top).map(|git| common_dir(&git).join("worktrees"));
    let entries = linked.and_then(|dir| std::fs::read_dir(dir).ok());
    entries
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let git = entry.ok()?.path();
            let dot = pointed(&git, read_pointer(&git.join("gitdir"))?.trim())?;
            dot.symlink_metadata().ok()?;
            canonicalize(dot.parent()?).ok()
        })
        .filter(|tree| Some(tree) != own.as_ref())
        .collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// `//tmp/x` names a share by its text, and on Unix it is also a real path.
    #[test]
    fn a_pointer_to_a_server_is_not_followed() {
        let tmp = tempfile::tempdir().unwrap();
        let (tree, git) = (tmp.path().join("tree"), tmp.path().join("git"));
        std::fs::create_dir(&tree).unwrap();
        std::fs::create_dir(&git).unwrap();
        std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        for (slash, seen) in [("", Some("main")), ("/", None)] {
            let pointer = format!("gitdir: {slash}{}\n", git.display());
            std::fs::write(tree.join(".git"), pointer).unwrap();
            assert_eq!(branch(&tree).as_deref(), seen);
        }
        std::fs::write(git.join("commondir"), format!("/{}\n", tree.display())).unwrap();
        assert_eq!(common_dir(&git), git);
    }
}
