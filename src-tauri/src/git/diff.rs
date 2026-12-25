//! A file's uncommitted change (`git diff`).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{
    filter_overrides, git, guarded_file, parse_status, with_git, work_tree, GitError, WorkTree,
};
use crate::os_bytes;
use crate::proc::{self, ProcError};

/// A larger diff is cut and marked.
pub const MAX_DIFF: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffScope {
    /// `git diff HEAD`: the work tree against HEAD.
    #[default]
    All,
    /// `git diff --cached HEAD`: the index against HEAD.
    Staged,
    /// `git diff`: the work tree against the index.
    Unstaged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileDiff {
    NotRepository,
    GitMissing,
    /// For an untracked file its whole content as added, whatever the scope; for a staged move a
    /// rename from its origin. Empty when that part has no change.
    Diff {
        text: String,
        untracked: bool,
        truncated: bool,
        /// As `git status` says.
        staged: bool,
        /// As `git status` says.
        unstaged: bool,
    },
}

/// `rel` is relative to the project root `root`.
pub fn diff(root: &Path, rel: &Path, scope: DiffScope) -> Result<FileDiff, GitError> {
    with_git(FileDiff::GitMissing, |git| {
        diff_using(git, root, rel, scope)
    })
}

/// Read-only as status is: the safe flags, no external diff or textconv program, and every filter
/// driver off, as a diff of the work tree would run clean filters.
pub fn diff_using(
    program: &OsStr,
    root: &Path,
    rel: &Path,
    scope: DiffScope,
) -> Result<FileDiff, GitError> {
    let guarded = guarded_file(root, rel)?;
    let rel = guarded.as_path();
    match work_tree(program, root)? {
        WorkTree::GitMissing => return Ok(FileDiff::GitMissing),
        WorkTree::Outside => return Ok(FileDiff::NotRepository),
        WorkTree::Inside => {}
    }
    let git = |cwd: &Path, args: &[&OsStr]| git(program, cwd, args);
    let filters = filter_overrides(&git, root)?;
    let mut pathspec = std::ffi::OsString::from(":(literal)");
    pathspec.push(rel.as_os_str());
    let common = [
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "--ignore-submodules=all",
    ];
    let has_head = git(
        root,
        &[
            "rev-parse".as_ref(),
            "--verify".as_ref(),
            "-q".as_ref(),
            "HEAD".as_ref(),
        ],
    )?
    .success();
    // `--with-tree=HEAD`: a file removed from the index (`git rm`) counts as tracked, so its staged
    // deletion is a diff.
    let mut ls: Vec<&OsStr> = vec!["ls-files".as_ref(), "--error-unmatch".as_ref()];
    if has_head {
        ls.push("--with-tree=HEAD".as_ref());
    }
    ls.extend(["--".as_ref(), pathspec.as_os_str()]);
    let tracked = git(root, &ls)?.success();
    // From `git status`, which compares content where only the stat data differs, so a touched file
    // is not "changed".
    let (staged, unstaged) = if tracked {
        staged_unstaged(&git, root, &filters, &pathspec)?
    } else {
        (false, false)
    };
    // A staged move (`git mv`): with its origin in the pathspec Git pairs the two as a rename. The
    // unstaged part has no move in it.
    let from = if tracked && has_head && scope != DiffScope::Unstaged {
        renamed_from(&git, root, &filters, rel)?
    } else {
        None
    };
    let mut from_spec = std::ffi::OsString::from(":(literal)");
    let mut args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    args.push("diff".as_ref());
    args.extend(common.iter().map(OsStr::new));
    if let Some(from) = &from {
        from_spec.push(from.as_os_str());
        args.retain(|a| *a != OsStr::new("--no-renames"));
        args.push("--find-renames".as_ref());
    }
    if !tracked {
        // The whole file as added; exit 1 means "differs".
        args.extend(["--no-index", "--", "/dev/null"].iter().map(OsStr::new));
        args.push(rel.as_os_str());
    } else {
        match scope {
            // Before the first commit, the staged content.
            DiffScope::All => args.push(if has_head { "HEAD" } else { "--cached" }.as_ref()),
            DiffScope::Staged => {
                args.push("--cached".as_ref());
                if has_head {
                    args.push("HEAD".as_ref());
                }
            }
            DiffScope::Unstaged => {}
        }
        args.push("--".as_ref());
        args.push(pathspec.as_os_str());
        if from.is_some() {
            args.push(from_spec.as_os_str());
        }
    }
    let out = git(root, &args)?;
    if !out.success() && !(!tracked && out.code == Some(1)) {
        return Err(GitError(format!("git diff failed: {}", out.stderr_line())));
    }
    let truncated = out.stdout.len() > MAX_DIFF;
    let bytes = &out.stdout[..out.stdout.len().min(MAX_DIFF)];
    Ok(FileDiff::Diff {
        text: String::from_utf8_lossy(bytes).into_owned(),
        untracked: !tracked,
        truncated,
        staged,
        unstaged,
    })
}

/// (staged, unstaged) of the one path in `pathspec`, each filter off. A conflicted path is neither:
/// its diff is shown whole.
fn staged_unstaged(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
    filters: &[String],
    pathspec: &OsStr,
) -> Result<(bool, bool), GitError> {
    let mut args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    args.extend(
        [
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=no",
            "--ignore-submodules=all",
            "--no-renames",
            "--",
        ]
        .iter()
        .map(OsStr::new),
    );
    args.push(pathspec);
    let out = git(root, &args)?;
    if !out.success() {
        return Err(GitError(format!(
            "git status failed: {}",
            out.stderr_line()
        )));
    }
    let status = parse_status(&out.stdout, Path::new(""));
    let has = |states: &[&str]| status.paths.iter().any(|p| states.contains(&p.state));
    Ok((has(&["staged", "both"]), has(&["unstaged", "both"])))
}

/// The path a staged rename moved `rel` from, relative to `root` and passed by the path guard too.
/// Index against HEAD: no file of the work tree is read.
fn renamed_from(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
    filters: &[String],
    rel: &Path,
) -> Result<Option<PathBuf>, GitError> {
    let mut args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    args.extend(
        [
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--find-renames",
            "--diff-filter=R",
            "--name-status",
            "--relative",
            "-z",
            "HEAD",
            "--",
        ]
        .iter()
        .map(OsStr::new),
    );
    let out = git(root, &args)?;
    if !out.success() {
        return Err(GitError(format!("git diff failed: {}", out.stderr_line())));
    }
    let from = parse_renames(&out.stdout)
        .into_iter()
        .find(|(_, to)| os_bytes::path(to) == rel)
        .map(|(from, _)| os_bytes::path(&from).into_owned());
    Ok(from.and_then(|f| guarded_file(root, &f).ok()))
}

/// The (from, to) pairs of the renames in `git diff --name-status -z`. A copy `C<score>` names two
/// paths as well, every other entry one.
pub fn parse_renames(out: &[u8]) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut fields = out.split(|b| *b == 0).filter(|f| !f.is_empty());
    let mut pairs = Vec::new();
    while let Some(status) = fields.next() {
        match status.first() {
            Some(kind @ (b'R' | b'C')) => {
                let (Some(from), Some(to)) = (fields.next(), fields.next()) else {
                    break;
                };
                if *kind == b'R' {
                    pairs.push((from.to_vec(), to.to_vec()));
                }
            }
            _ => {
                fields.next();
            }
        }
    }
    pairs
}
