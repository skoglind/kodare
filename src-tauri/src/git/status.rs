//! `git status` of the repository a project is in.

use kodare_core::gitdir;
use kodare_core::sync::lock;
use kodare_core::time;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{
    cache_overrides, config_entries, filter_overrides_of, fsmonitor_listening, git_quick,
    git_timed, last_commit, listed_commits, not_repository, preflight, with_git, Commit, GitError,
    Ready, MAX_LISTED,
};
use crate::fs::relpath;
use crate::os_bytes;
use crate::proc::ProcError;

pub const MAX_PATHS: usize = 200;

/// A large repository's first status after a cold start takes seconds.
pub const STATUS_TIMEOUT: Duration = Duration::from_secs(30);
/// A slower status marks the repository slow: it is refreshed less often.
pub const SLOW_STATUS: Duration = Duration::from_secs(5);
/// After listing untracked files ran out of time, they are left out for this long.
pub const SKIP_UNTRACKED_FOR: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum GitStatus {
    /// Not inside a Git work tree.
    NotRepository,
    GitMissing,
    Repository(Box<RepoStatus>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    /// None when HEAD is detached.
    pub branch: Option<String>,
    /// HEAD's short hash; None before the first commit.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    /// When a fetch last succeeded here, in seconds since the epoch; `behind` is as of then. None: not known.
    pub fetched_at: Option<i64>,
    pub staged: u32,
    pub unstaged: u32,
    pub untracked: u32,
    pub conflicted: u32,
    pub paths: Vec<ChangedPath>,
    pub more: u32,
    pub last_commit: Option<Commit>,
    pub operation: Option<Operation>,
    /// `@{upstream}..HEAD`, newest first, at most [`MAX_LISTED`]; `ahead` is their full count.
    pub unpushed: Vec<Commit>,
    /// `stash@{0}` first, at most [`MAX_LISTED`]; each `subject` is the entry's own ("WIP on main:
    /// …").
    pub stashes: Vec<Commit>,
    pub more_stashes: bool,
    /// Slower than [`SLOW_STATUS`], or out of time listing untracked files.
    pub slow: bool,
    /// Untracked files were not looked for, and `untracked` is 0: listing them ran past the time
    /// limit. Tried again after [`SKIP_UNTRACKED_FOR`].
    pub untracked_skipped: bool,
}

impl RepoStatus {
    pub fn clean(&self) -> bool {
        self.staged + self.unstaged + self.untracked + self.conflicted == 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPath {
    /// Relative to the repository's top level, lossy.
    pub display: String,
    /// The project's wire path when the file is inside its root.
    pub path: Option<String>,
    /// `staged`, `unstaged`, `both` (staged and changed again), `untracked`, `conflicted`.
    pub state: &'static str,
    /// The porcelain XY letters: "M.", ".D", "??", "UU".
    pub code: String,
    /// Where it was renamed or copied from.
    pub from: Option<String>,
    /// The mode and the object in HEAD and in the index, as Git gives them.
    #[serde(skip)]
    pub git: String,
}

/// Every changed file, those in new folders one by one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum GitChanges {
    NotRepository,
    GitMissing,
    Changes {
        /// At most [`MAX_PATHS`]; `more` counts the rest.
        files: Vec<ChangedFile>,
        more: u32,
        /// As in [`RepoStatus`].
        untracked_skipped: bool,
        slow: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    #[serde(flatten)]
    pub change: ChangedPath,
    /// Another one when the file's change may be another one.
    pub stamp: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Operation {
    Merge,
    Rebase,
    /// `git am`, the apply backend's mailbox mode.
    Am,
    CherryPick,
    Revert,
    Bisect,
}

/// `root` is canonical.
pub fn status(root: &Path) -> Result<GitStatus, GitError> {
    with_git(GitStatus::GitMissing, |git| status_using(git, root))
}

/// Shorter ones in the tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatusLimits {
    pub timeout: Duration,
    pub slow: Duration,
}

impl Default for StatusLimits {
    fn default() -> Self {
        Self {
            timeout: STATUS_TIMEOUT,
            slow: SLOW_STATUS,
        }
    }
}

/// With the given git executable.
pub fn status_using(program: &OsStr, root: &Path) -> Result<GitStatus, GitError> {
    status_limited(program, root, StatusLimits::default())
}

/// By the work tree's top level and how they are listed: until when untracked files are left out.
type SkipMap = Mutex<HashMap<(PathBuf, Untracked), Instant>>;

fn skipping_untracked() -> &'static SkipMap {
    static SKIP: OnceLock<SkipMap> = OnceLock::new();
    SKIP.get_or_init(Default::default)
}

/// How a folder with only untracked files is listed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Untracked {
    Folders,
    Files,
}

struct Listed {
    repo: RepoStatus,
    top: PathBuf,
    git_dir: PathBuf,
}

/// Without a repository, the answer that says so.
fn listed(
    program: &OsStr,
    root: &Path,
    limits: StatusLimits,
    untracked: Untracked,
) -> Result<Result<Listed, GitStatus>, GitError> {
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(Err(GitStatus::GitMissing));
    }
    let git = |cwd: &Path, args: &[&OsStr]| git_quick(program, cwd, args);
    // The top level, the project's place in it, and the Git folder.
    let rev = match git(
        root,
        &[
            "rev-parse".as_ref(),
            "--show-toplevel".as_ref(),
            "--show-prefix".as_ref(),
            "--absolute-git-dir".as_ref(),
        ],
    ) {
        Err(ProcError::NotFound(_)) => return Ok(Err(GitStatus::GitMissing)),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if not_repository(&line) {
                return Ok(Err(GitStatus::NotRepository));
            }
            return Err(GitError(format!("git rev-parse failed: {line}")));
        }
        Ok(out) => out,
    };
    let lines: Vec<&[u8]> = rev.stdout.split(|b| *b == b'\n').collect();
    if lines.len() < 3 {
        // Inside `.git` itself, or a bare repository.
        return Ok(Err(GitStatus::NotRepository));
    }
    let prefix = os_bytes::path(lines[1]).into_owned();
    let git_dir = os_bytes::path(lines[2]).into_owned();

    // Filter drivers would run programs of the repository's configuration when status compares a
    // file's content.
    let config = config_entries(&git, root, STATUS_CONFIG_KEYS)?;
    let mut overrides = filter_overrides_of(&config)?;
    overrides.extend(cache_overrides(&config, || fsmonitor_listening(&git_dir)));
    let top = os_bytes::path(lines[0]).into_owned();
    let place = (top.clone(), untracked);
    let mut skip = lock(skipping_untracked())
        .get(&place)
        .is_some_and(|until| *until > Instant::now());
    let started = Instant::now();
    let out = loop {
        let mut status_args: Vec<&OsStr> = overrides.iter().map(OsStr::new).collect();
        status_args.extend(
            [
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                match untracked {
                    _ if skip => "--untracked-files=no",
                    Untracked::Folders => "--untracked-files=normal",
                    Untracked::Files => "--untracked-files=all",
                },
                "--ignore-submodules=all",
                // A staged move is one entry with its origin; explicit, so `status.renames=false`
                // does not undo it.
                "--renames",
            ]
            .into_iter()
            .map(OsStr::new),
        );
        match git_timed(program, root, &status_args, limits.timeout) {
            Err(ProcError::Timeout(..)) if !skip => {
                lock(skipping_untracked())
                    .insert(place.clone(), Instant::now() + SKIP_UNTRACKED_FOR);
                skip = true;
            }
            other => break other?,
        }
    };
    if !out.success() {
        return Err(GitError(format!(
            "git status failed: {}",
            out.stderr_line()
        )));
    }
    let mut repo = parse_status(&out.stdout, &prefix);
    repo.untracked_skipped = skip;
    repo.slow = skip || started.elapsed() > limits.slow;
    Ok(Ok(Listed { repo, top, git_dir }))
}

pub fn changes(root: &Path) -> Result<GitChanges, GitError> {
    with_git(GitChanges::GitMissing, |git| {
        let limits = StatusLimits::default();
        Ok(match listed(git, root, limits, Untracked::Files)? {
            Err(GitStatus::NotRepository) => GitChanges::NotRepository,
            Err(_) => GitChanges::GitMissing,
            Ok(Listed { repo, top, .. }) => GitChanges::Changes {
                files: repo.paths.into_iter().map(|c| stamped(&top, c)).collect(),
                more: repo.more,
                untracked_skipped: repo.untracked_skipped,
                slow: repo.slow,
            },
        })
    })
}

fn stamped(top: &Path, change: ChangedPath) -> ChangedFile {
    // Of a name that is not UTF-8 there is no file here: then only what Git says counts.
    let on_disk = std::fs::symlink_metadata(top.join(&change.display)).ok();
    let on_disk =
        on_disk.and_then(|m| Some(format!("{} {}", time::ms(m.modified().ok()?), m.len())));
    ChangedFile {
        stamp: format!("{} {}", change.git, on_disk.unwrap_or_default()),
        change,
    }
}

pub fn status_limited(
    program: &OsStr,
    root: &Path,
    limits: StatusLimits,
) -> Result<GitStatus, GitError> {
    let Listed {
        mut repo, git_dir, ..
    } = match listed(program, root, limits, Untracked::Folders)? {
        Ok(listed) => listed,
        Err(none) => return Ok(none),
    };
    let git = |cwd: &Path, args: &[&OsStr]| git_quick(program, cwd, args);
    repo.last_commit = if repo.head.is_some() {
        last_commit(&git, root)?
    } else {
        None
    };
    repo.operation = operation(&git_dir);
    repo.fetched_at = fetched_at(&git_dir);
    // A failure leaves the list empty rather than failing the status.
    if repo.head.is_some() {
        if repo.upstream.is_some() && repo.ahead.is_some_and(|a| a > 0) {
            repo.unpushed = listed_commits(&git, root, &["@{upstream}..HEAD"], "%s", MAX_LISTED)
                .map_or_else(Vec::new, |(c, _)| c);
        }
        // Without a stash `refs/stash` is no revision and the log fails.
        if let Some((stashes, more)) = listed_commits(
            &git,
            root,
            &["--walk-reflogs", "refs/stash"],
            "%gs",
            MAX_LISTED,
        ) {
            repo.stashes = stashes;
            repo.more_stashes = more;
        }
    }
    Ok(GitStatus::Repository(Box::new(repo)))
}

/// The filter drivers and the repository's caches.
const STATUS_CONFIG_KEYS: &str = r"^(filter\.|core\.fsmonitor$|core\.untrackedcache$)";

/// A linked worktree has a `FETCH_HEAD` of its own, but the branches fetched are the repository's: the newest of the
/// two. A fetch that failed leaves it empty.
pub fn fetched_at(git_dir: &Path) -> Option<i64> {
    [git_dir.to_path_buf(), gitdir::common_dir(git_dir)]
        .into_iter()
        .filter_map(|dir| std::fs::symlink_metadata(dir.join("FETCH_HEAD")).ok())
        .filter(|m| m.is_file() && m.len() > 0)
        .filter_map(|m| m.modified().ok())
        .max()
        .map(|t| time::ms(t) / 1000)
}

/// From the marker files in the Git folder.
pub fn operation(git_dir: &Path) -> Option<Operation> {
    let has = |name: &str| git_dir.join(name).exists();
    if has("rebase-merge") {
        Some(Operation::Rebase)
    } else if has("rebase-apply") {
        Some(if has("rebase-apply/applying") {
            Operation::Am
        } else {
            Operation::Rebase
        })
    } else if has("MERGE_HEAD") {
        Some(Operation::Merge)
    } else if has("CHERRY_PICK_HEAD") {
        Some(Operation::CherryPick)
    } else if has("REVERT_HEAD") {
        Some(Operation::Revert)
    } else if has("BISECT_LOG") {
        Some(Operation::Bisect)
    } else {
        None
    }
}

/// `git status --porcelain=v2 --branch -z`. `prefix` is the project root's place in the repository:
/// paths inside it get the project's wire path.
pub fn parse_status(out: &[u8], prefix: &Path) -> RepoStatus {
    let mut repo = RepoStatus::default();
    let mut fields = out.split(|b| *b == 0).peekable();
    let mut listed = 0u32;
    while let Some(entry) = fields.next() {
        if entry.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(entry);
        if let Some(header) = text.strip_prefix("# ") {
            branch_header(&mut repo, header);
            continue;
        }
        let (kind, rest) = (entry[0], &entry[1..]);
        let mut in_git = String::new();
        let (code, path_bytes, from) = match kind {
            // 1 XY sub mH mI mW hH hI path
            b'1' => match split_n(rest, 7) {
                Some((f, path)) => {
                    in_git = f[2..].join(" ");
                    (f[0].to_owned(), path, None)
                }
                None => continue,
            },
            // 2 XY sub mH mI mW hH hI Xscore path NUL origPath
            b'2' => match split_n(rest, 8) {
                Some((f, path)) => {
                    in_git = f[2..].join(" ");
                    (f[0].to_owned(), path, fields.next())
                }
                None => continue,
            },
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            b'u' => match split_n(rest, 9) {
                Some((f, path)) => {
                    in_git = f[2..].join(" ");
                    (f[0].to_owned(), path, None)
                }
                None => continue,
            },
            b'?' => (
                "??".to_owned(),
                rest.strip_prefix(b" ").unwrap_or(rest),
                None,
            ),
            _ => continue, // `!` ignored files are not asked for
        };
        let state = match kind {
            b'u' => {
                repo.conflicted += 1;
                "conflicted"
            }
            b'?' => {
                repo.untracked += 1;
                "untracked"
            }
            _ => {
                let bytes = code.as_bytes();
                let staged = bytes.first().is_some_and(|c| *c != b'.');
                let unstaged = bytes.get(1).is_some_and(|c| *c != b'.');
                repo.staged += u32::from(staged);
                repo.unstaged += u32::from(unstaged);
                match (staged, unstaged) {
                    (true, true) => "both",
                    (true, false) => "staged",
                    _ => "unstaged",
                }
            }
        };
        if listed as usize >= MAX_PATHS {
            repo.more += 1;
            continue;
        }
        listed += 1;
        let path = os_bytes::path(path_bytes);
        repo.paths.push(ChangedPath {
            display: path.to_string_lossy().into_owned(),
            path: path.strip_prefix(prefix).ok().map(relpath::encode),
            state,
            code,
            from: from.map(|f| String::from_utf8_lossy(f).into_owned()),
            git: in_git,
        });
    }
    repo
}

/// The `n` space-separated fields after the kind, and the rest: the path, which may contain spaces.
fn split_n(rest: &[u8], n: usize) -> Option<(Vec<String>, &[u8])> {
    let mut rest = rest.strip_prefix(b" ")?;
    let mut fields = Vec::with_capacity(n);
    for _ in 0..n {
        let at = rest.iter().position(|b| *b == b' ')?;
        fields.push(String::from_utf8_lossy(&rest[..at]).into_owned());
        rest = &rest[at + 1..];
    }
    Some((fields, rest))
}

fn branch_header(repo: &mut RepoStatus, header: &str) {
    if let Some(oid) = header.strip_prefix("branch.oid ") {
        repo.head = (oid != "(initial)").then(|| oid.chars().take(7).collect());
    } else if let Some(head) = header.strip_prefix("branch.head ") {
        repo.branch = (head != "(detached)").then(|| head.to_owned());
    } else if let Some(upstream) = header.strip_prefix("branch.upstream ") {
        repo.upstream = Some(upstream.to_owned());
    } else if let Some(ab) = header.strip_prefix("branch.ab ") {
        let mut parts = ab.split(' ');
        repo.ahead = parts
            .next()
            .and_then(|a| a.trim_start_matches('+').parse().ok());
        repo.behind = parts
            .next()
            .and_then(|b| b.trim_start_matches('-').parse().ok());
    }
}
