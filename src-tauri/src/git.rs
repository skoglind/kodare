//! The read-only Git source (REQ-GIT-01..04, ADR-0012, T-M9-03): the status of the repository a project root is in.
//!
//! Git runs through [`crate::proc`] with safe flags only: no optional locks (the index is never rewritten, and no
//! `index.lock` appears), no fsmonitor, no untracked cache, hooks pointed at `/dev/null`, no signature checks, no
//! pager, submodules not entered, and the `GIT_*` environment cleared (a parent shell's `GIT_DIR` cannot redirect
//! it). Only porcelain plumbing is used — `rev-parse`, `status --porcelain=v2`, `log -1` — none of which writes the
//! repository or runs aliases. Kodare reports what Git says; "not a repository" and "git not found" are states, not
//! errors (REQ-GIT-02).

use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::fs::relpath;
use crate::proc::{self, ProcError, Spec};

/// The most uncommitted paths listed (REQ-GIT-01: "bounded, with and N more").
pub const MAX_PATHS: usize = 200;
const TIMEOUT: Duration = Duration::from_secs(5);
/// A status of a huge tree (hundreds of thousands of changes) still parses into the bounded list (F-M9-R-13).
const MAX_OUTPUT: usize = 64 * 1024 * 1024;

/// Flags before every Git command (ADR-0012).
const SAFE: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.untrackedCache=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "log.showSignature=false",
    "-c",
    "core.quotePath=false",
    // A bare repository inside the project (committed as plain files) is never used implicitly (F-M9-S-02).
    "-c",
    "safe.bareRepository=explicit",
    // No transport at all: a repository that calls itself a partial clone would otherwise fetch missing objects on
    // demand and run its configured `uploadpack` / `sshCommand` (F-M9-S-01). `--no-lazy-fetch` needs git 2.45: an
    // older git refuses the option, and the status shows that error instead of running unprotected.
    "-c",
    "protocol.allow=never",
    "--no-lazy-fetch",
    "--no-pager",
    "--no-optional-locks",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum GitStatus {
    /// The root is not inside a Git work tree.
    NotRepository,
    /// No `git` executable.
    GitMissing,
    Repository(Box<RepoStatus>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    /// The branch name; None when HEAD is detached.
    pub branch: Option<String>,
    /// The short commit hash of HEAD; None before the first commit.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub staged: u32,
    pub unstaged: u32,
    pub untracked: u32,
    pub conflicted: u32,
    /// Uncommitted paths, at most [`MAX_PATHS`].
    pub paths: Vec<ChangedPath>,
    /// How many more there are.
    pub more: u32,
    pub last_commit: Option<Commit>,
    pub operation: Option<Operation>,
}

impl RepoStatus {
    pub fn clean(&self) -> bool {
        self.staged + self.unstaged + self.untracked + self.conflicted == 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPath {
    /// As shown (relative to the repository's top level, lossy UTF-8).
    pub display: String,
    /// The project's wire path when the file is inside the project root (openable), else None.
    pub path: Option<String>,
    /// `staged`, `unstaged`, `both` (staged and changed again), `untracked`, `conflicted`.
    pub state: &'static str,
    /// The porcelain XY letters (e.g. "M.", ".D", "??", "UU").
    pub code: String,
    /// The path it was renamed or copied from.
    pub from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    /// Committer time, seconds since the epoch.
    pub time: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Operation {
    Merge,
    Rebase,
    /// `git am` (the apply backend's mailbox mode).
    Am,
    CherryPick,
    Revert,
    Bisect,
}

/// Runs `program` (git) with the safe flags and `args` in `cwd`.
fn git(program: &OsStr, cwd: &Path, args: &[&OsStr]) -> Result<proc::Output, ProcError> {
    let mut all: Vec<&OsStr> = SAFE.iter().map(OsStr::new).collect();
    all.extend_from_slice(args);
    proc::run(&Spec {
        program,
        args: all,
        cwd,
        env: vec![
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("LC_ALL", "C"),
            ("GIT_PAGER", "cat"),
            ("GIT_NO_LAZY_FETCH", "1"),
        ],
        env_remove: vec!["GIT_*", "LANGUAGE"],
        timeout: TIMEOUT,
        max_stdout: MAX_OUTPUT,
    })
}

/// A failure the source shows (the message of the error).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct GitError(pub String);

/// The status of the repository `root` (a canonical directory) is in, with `git` from `PATH`.
pub fn status(root: &Path) -> Result<GitStatus, GitError> {
    match find_git() {
        Some(git) => status_using(git.as_os_str(), root),
        None => Ok(GitStatus::GitMissing),
    }
}

/// `git` in an absolute `PATH` entry: a relative entry (`.`, `bin`) would be looked up in the project directory, the
/// program's working directory, and could run a `git` the project brings (F-M9-S-03).
pub fn find_git() -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("git"))
        .find(|p| {
            std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}

/// [`status`] with the given git executable (tests: a missing one).
pub fn status_using(program: &OsStr, root: &Path) -> Result<GitStatus, GitError> {
    let git = |cwd: &Path, args: &[&OsStr]| git(program, cwd, args);
    // Where the repository is, the project's place in it, and the git directory (for in-progress operations).
    let rev = match git(
        root,
        &[
            "rev-parse".as_ref(),
            "--show-toplevel".as_ref(),
            "--show-prefix".as_ref(),
            "--absolute-git-dir".as_ref(),
        ],
    ) {
        Err(ProcError::NotFound(_)) => return Ok(GitStatus::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if line.contains("not a git repository") || line.contains("not a work tree") {
                return Ok(GitStatus::NotRepository);
            }
            return Err(GitError(format!("git rev-parse failed: {line}")));
        }
        Ok(out) => out,
    };
    let lines: Vec<&[u8]> = rev.stdout.split(|b| *b == b'\n').collect();
    if lines.len() < 3 {
        // Inside `.git` itself, or a bare repository: no work tree.
        return Ok(GitStatus::NotRepository);
    }
    let prefix = Path::new(OsStr::from_bytes(lines[1])).to_path_buf();
    let git_dir = PathBuf::from(OsStr::from_bytes(lines[2]));

    // Filter drivers (`filter.<name>.clean` / `.process`) would run programs from the repository's configuration
    // when status compares a file's content (F-M9-R-02): each one configured is turned off for this call.
    let filters = filter_overrides(&git, root)?;
    let mut status_args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    status_args.extend(
        [
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=all",
            "--no-renames",
        ]
        .iter()
        .map(OsStr::new),
    );
    let out = git(root, &status_args).map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        return Err(GitError(format!(
            "git status failed: {}",
            out.stderr_line()
        )));
    }
    let mut repo = parse_status(&out.stdout, &prefix);
    repo.last_commit = if repo.head.is_some() {
        last_commit(&git, root)?
    } else {
        None
    };
    repo.operation = operation(&git_dir);
    Ok(GitStatus::Repository(Box::new(repo)))
}

/// `-c filter.<name>.<key>=` for every filter driver in the configuration (an empty command is no filter), so no
/// clean or process filter runs. Reading the configuration runs nothing. A name Git's `-c` cannot carry (with `=`)
/// refuses the status instead.
fn filter_overrides(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
) -> Result<Vec<String>, GitError> {
    let out = git(
        root,
        &[
            "config".as_ref(),
            "--null".as_ref(),
            "--name-only".as_ref(),
            "--get-regexp".as_ref(),
            r"^filter\.".as_ref(),
        ],
    )
    .map_err(|e| GitError(e.to_string()))?;
    // Exit 1: no such keys.
    let mut names: Vec<String> = Vec::new();
    for key in out.stdout.split(|b| *b == 0).filter(|k| !k.is_empty()) {
        let key = String::from_utf8_lossy(key);
        let Some(rest) = key.strip_prefix("filter.") else {
            continue;
        };
        let Some((name, _)) = rest.rsplit_once('.') else {
            continue;
        };
        if name.contains('=') || name.contains('\0') {
            return Err(GitError(format!(
                "the repository configures a filter Kodare cannot turn off (\"{name}\"); Git status is not shown"
            )));
        }
        if !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
    }
    Ok(names
        .iter()
        .flat_map(|n| {
            ["clean", "smudge", "process"]
                .into_iter()
                .flat_map(move |k| ["-c".to_owned(), format!("filter.{n}.{k}=")])
                .chain(["-c".to_owned(), format!("filter.{n}.required=false")])
        })
        .collect())
}

fn last_commit(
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
    )
    .map_err(|e| GitError(e.to_string()))?;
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

/// Commits read for the Activity and Changelog widgets (T-M12-02, T-M12-03): Git is the source, nothing is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum GitLog {
    Commits {
        /// Newest first.
        commits: Vec<Commit>,
        /// More commits exist beyond the bound.
        more: bool,
        /// The most recent tag reachable from HEAD the list starts after (`since_tag` ranges only).
        tag: Option<String>,
    },
    NotRepository,
    GitMissing,
}

/// Which commits [`log_using`] reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogRange {
    /// The last `n` commits of HEAD.
    Last(usize),
    /// The commits since the most recent tag reachable from HEAD (all of HEAD when there is none), at most `n`.
    SinceTag(usize),
}

/// The longest commit subject and author kept.
const MAX_LOG_TEXT: usize = 300;

/// [`log_using`] with `git` from `PATH`.
pub fn log(root: &Path, range: LogRange) -> Result<GitLog, GitError> {
    match find_git() {
        Some(git) => log_using(git.as_os_str(), root, range),
        None => Ok(GitLog::GitMissing),
    }
}

/// The commits of `range` in the repository `root` is in (HEAD with no commits yet: none).
pub fn log_using(program: &OsStr, root: &Path, range: LogRange) -> Result<GitLog, GitError> {
    let git = |args: &[&str]| {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        git(program, root, &args)
    };
    let empty = || GitLog::Commits {
        commits: Vec::new(),
        more: false,
        tag: None,
    };
    match git(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]) {
        Err(ProcError::NotFound(_)) => return Ok(GitLog::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if line.contains("not a git repository") || line.contains("not a work tree") {
                return Ok(GitLog::NotRepository);
            }
            // No commits yet (an unborn branch).
            return Ok(empty());
        }
        Ok(_) => {}
    }
    let (n, tag) = match range {
        LogRange::Last(n) => (n, None),
        LogRange::SinceTag(n) => {
            let out = git(&["describe", "--tags", "--abbrev=0", "HEAD"])
                .map_err(|e| GitError(e.to_string()))?;
            let tag = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            // A ref name never starts with `-` or holds a space; anything else is not used as a revision.
            let usable = out.success()
                && !tag.is_empty()
                && !tag.starts_with('-')
                && !tag.chars().any(|c| c.is_whitespace() || c.is_control());
            (n, usable.then_some(tag))
        }
    };
    let count = format!("--max-count={}", n + 1);
    let revision = match &tag {
        Some(t) => format!("refs/tags/{t}..HEAD"),
        None => "HEAD".to_owned(),
    };
    let out = git(&[
        "log",
        &count,
        "--no-show-signature",
        "--no-color",
        "-z",
        "--format=%h%x1f%ct%x1f%an%x1f%s",
        &revision,
        "--",
    ])
    .map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        return Err(GitError(format!("git log failed: {}", out.stderr_line())));
    }
    let mut commits = parse_log(&out.stdout);
    let more = commits.len() > n;
    commits.truncate(n);
    Ok(GitLog::Commits { commits, more, tag })
}

/// `git log -z --format=%h%x1f%ct%x1f%an%x1f%s` output; a record that does not fit is skipped.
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

/// The operation in progress, from the marker files in the git directory.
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

/// Parses `git status --porcelain=v2 --branch -z` output. `prefix` is the project root's place in the repository
/// (`rev-parse --show-prefix`): paths inside it get the project's wire path.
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
        let (code, path_bytes, from) = match kind {
            // 1 XY sub mH mI mW hH hI path
            b'1' => match split_n(rest, 7) {
                Some((f, path)) => (f[0].to_owned(), path, None),
                None => continue,
            },
            // 2 XY sub mH mI mW hH hI Xscore path NUL origPath (renames are off; parsed all the same)
            b'2' => match split_n(rest, 8) {
                Some((f, path)) => (f[0].to_owned(), path, fields.next()),
                None => continue,
            },
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            b'u' => match split_n(rest, 9) {
                Some((f, path)) => (f[0].to_owned(), path, None),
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
        let path = Path::new(OsStr::from_bytes(path_bytes));
        repo.paths.push(ChangedPath {
            display: path.to_string_lossy().into_owned(),
            path: path.strip_prefix(prefix).ok().map(relpath::encode),
            state,
            code,
            from: from.map(|f| String::from_utf8_lossy(f).into_owned()),
        });
    }
    repo
}

/// The `n` space-separated fields after the kind, and the rest (the path, which may contain spaces).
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

/// The project's Git status (`git_status`): run off the async runtime.
#[tauri::command]
pub async fn git_status(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> crate::error::AppResult<GitStatus> {
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || status(&root))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))?
        .map_err(|e| crate::error::AppError::Unavailable(e.0))
}

/// The most diff text returned (larger diffs are cut and marked).
pub const MAX_DIFF: usize = 2 * 1024 * 1024;

/// One file's uncommitted change (`git_diff`, source 14, F14-12).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileDiff {
    NotRepository,
    GitMissing,
    /// The unified diff of the working tree against HEAD (staged and unstaged together); for an untracked file, its
    /// whole content as added. Empty when the file has no change.
    Diff {
        text: String,
        untracked: bool,
        /// Cut at [`MAX_DIFF`] bytes.
        truncated: bool,
    },
}

/// The diff of project path `rel` (relative to the project root `root`), with `git` from `PATH`.
pub fn diff(root: &Path, rel: &Path) -> Result<FileDiff, GitError> {
    match find_git() {
        Some(git) => diff_using(git.as_os_str(), root, rel),
        None => Ok(FileDiff::GitMissing),
    }
}

/// `rel` through the path guard as a read is (F-M13-S-04): an existing path must be a regular file whose canonical
/// location is inside the root (no link out, no FIFO for Git to block on); Git gets that canonical relative path. A
/// missing one (deleted) must not lead out either; it is returned as given and Git then reads only its index.
fn guarded_file(root: &Path, rel: &Path) -> Result<std::path::PathBuf, GitError> {
    use std::path::Component;
    if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(GitError("not a file in the project".into()));
    }
    match crate::fs::guard::resolve_in_root(root, rel) {
        Ok(canonical) => {
            let regular = std::fs::metadata(&canonical).is_ok_and(|m| m.is_file());
            match canonical.strip_prefix(root) {
                Ok(inside) if regular => Ok(inside.to_path_buf()),
                _ => Err(GitError("not a file in the project".into())),
            }
        }
        Err(crate::error::AppError::NotFound(_)) => Ok(rel.to_path_buf()),
        Err(e) => Err(GitError(e.to_string())),
    }
}

/// [`diff`] with the given git executable. Read-only as status is: the safe flags, no external diff or textconv
/// program, and every configured filter driver turned off (a diff of the working tree would run clean filters).
pub fn diff_using(program: &OsStr, root: &Path, rel: &Path) -> Result<FileDiff, GitError> {
    let guarded = guarded_file(root, rel)?;
    let rel = guarded.as_path();
    let git = |cwd: &Path, args: &[&OsStr]| git(program, cwd, args);
    let inside = match git(
        root,
        &["rev-parse".as_ref(), "--is-inside-work-tree".as_ref()],
    ) {
        Err(ProcError::NotFound(_)) => return Ok(FileDiff::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) => out.success() && out.stdout.starts_with(b"true"),
    };
    if !inside {
        return Ok(FileDiff::NotRepository);
    }
    let filters = filter_overrides(&git, root)?;
    let mut pathspec = std::ffi::OsString::from(":(literal)");
    pathspec.push(rel.as_os_str());
    let common = [
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
    ];
    // Tracked? (`ls-files --error-unmatch` fails for an untracked path.)
    let tracked = git(
        root,
        &[
            "ls-files".as_ref(),
            "--error-unmatch".as_ref(),
            "--".as_ref(),
            pathspec.as_os_str(),
        ],
    )
    .map_err(|e| GitError(e.to_string()))?
    .success();
    let has_head = git(
        root,
        &[
            "rev-parse".as_ref(),
            "--verify".as_ref(),
            "-q".as_ref(),
            "HEAD".as_ref(),
        ],
    )
    .map_err(|e| GitError(e.to_string()))?
    .success();
    let mut args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    args.push("diff".as_ref());
    args.extend(common.iter().map(OsStr::new));
    if !tracked {
        // Untracked: the whole file as added (exit 1 means "differs").
        args.extend(["--no-index", "--", "/dev/null"].iter().map(OsStr::new));
        args.push(rel.as_os_str());
    } else {
        // Against HEAD (staged and unstaged together); before the first commit, the staged content.
        args.push(if has_head { "HEAD" } else { "--cached" }.as_ref());
        args.push("--".as_ref());
        args.push(pathspec.as_os_str());
    }
    let out = git(root, &args).map_err(|e| GitError(e.to_string()))?;
    if !out.success() && !(!tracked && out.code == Some(1)) {
        return Err(GitError(format!("git diff failed: {}", out.stderr_line())));
    }
    let truncated = out.stdout.len() > MAX_DIFF;
    let bytes = &out.stdout[..out.stdout.len().min(MAX_DIFF)];
    Ok(FileDiff::Diff {
        text: String::from_utf8_lossy(bytes).into_owned(),
        untracked: !tracked,
        truncated,
    })
}

/// A project file's diff (`git_diff`), off the async runtime.
#[tauri::command]
pub async fn git_diff(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
) -> crate::error::AppResult<FileDiff> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    tauri::async_runtime::spawn_blocking(move || diff(&root, &rel))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))?
        .map_err(|e| crate::error::AppError::Unavailable(e.0))
}

/// Files with more lines than this get no blame (the frontend shows nothing).
pub const MAX_BLAME_LINES: usize = 100_000;

/// One commit a blamed line comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    /// Abbreviated hash (8 characters); empty for the lines not committed yet.
    pub hash: String,
    pub author: String,
    /// Author time, seconds since the epoch.
    pub time: i64,
    pub summary: String,
    /// The line differs from what HEAD has (not committed yet).
    pub uncommitted: bool,
}

/// Who last changed each line of a file (`git_blame`, inline blame in the editor, D-097).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileBlame {
    NotRepository,
    GitMissing,
    /// Untracked, missing, or too large: nothing to show.
    Unavailable,
    Blame {
        commits: Vec<BlameCommit>,
        /// Per line of the file on disk (0-based), an index into `commits`.
        lines: Vec<u32>,
    },
}

/// The blame of project path `rel` as it is on disk, with `git` from `PATH`.
pub fn blame(root: &Path, rel: &Path) -> Result<FileBlame, GitError> {
    match find_git() {
        Some(git) => blame_using(git.as_os_str(), root, rel),
        None => Ok(FileBlame::GitMissing),
    }
}

/// [`blame`] with the given git executable: read-only as [`diff_using`] is (the safe flags, no textconv, every filter
/// driver off, the path guard), and no ignore-revs file.
pub fn blame_using(program: &OsStr, root: &Path, rel: &Path) -> Result<FileBlame, GitError> {
    let guarded = guarded_file(root, rel)?;
    if !root.join(&guarded).is_file() {
        return Ok(FileBlame::Unavailable);
    }
    let git = |cwd: &Path, args: &[&OsStr]| git(program, cwd, args);
    let inside = match git(
        root,
        &["rev-parse".as_ref(), "--is-inside-work-tree".as_ref()],
    ) {
        Err(ProcError::NotFound(_)) => return Ok(FileBlame::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) => out.success() && out.stdout.starts_with(b"true"),
    };
    if !inside {
        return Ok(FileBlame::NotRepository);
    }
    let filters = filter_overrides(&git, root)?;
    let mut args: Vec<&OsStr> = filters.iter().map(OsStr::new).collect();
    args.extend(
        [
            "-c",
            "blame.ignoreRevsFile=",
            "blame",
            "--porcelain",
            "--no-textconv",
            "--",
        ]
        .iter()
        .map(OsStr::new),
    );
    args.push(guarded.as_os_str());
    let out = git(root, &args).map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        // Untracked (no such path in HEAD) or no commit yet.
        return Ok(FileBlame::Unavailable);
    }
    Ok(parse_blame(&out.stdout).unwrap_or(FileBlame::Unavailable))
}

/// Reads `git blame --porcelain`; None when the file has more than [`MAX_BLAME_LINES`] lines.
pub fn parse_blame(out: &[u8]) -> Option<FileBlame> {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut index: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    let mut lines: Vec<u32> = Vec::new();
    // The commit of the entry being read.
    let mut current: Option<u32> = None;
    for line in out.split(|b| *b == b'\n') {
        if line.first() == Some(&b'\t') {
            // The end of one line's entry: the line of the file itself.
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
        if first.len() == 40 && first.bytes().all(|b| b.is_ascii_hexdigit()) {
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

/// A project file's blame (`git_blame`), off the async runtime.
#[tauri::command]
pub async fn git_blame(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
) -> crate::error::AppResult<FileBlame> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    tauri::async_runtime::spawn_blocking(move || blame(&root, &rel))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))?
        .map_err(|e| crate::error::AppError::Unavailable(e.0))
}

/// The URLs of the remotes of the repository at `root` (`git config --get-regexp`, which runs nothing); empty when
/// there is none, `root` is no repository or Git is missing.
pub fn remote_urls(root: &Path) -> Vec<String> {
    remotes(root).into_iter().map(|(_, url)| url).collect()
}

/// The remotes of the repository at `root` as (name, URL), in the order Git lists them (at most 64); empty when there
/// is none, `root` is no repository or Git is missing.
pub fn remotes(root: &Path) -> Vec<(String, String)> {
    let Some(program) = find_git() else {
        return Vec::new();
    };
    let out = git(
        program.as_os_str(),
        root,
        &[
            "config".as_ref(),
            "--get-regexp".as_ref(),
            r"^remote\..*\.url$".as_ref(),
        ],
    );
    match out {
        Ok(out) if out.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| {
                let (key, url) = l.split_once(' ')?;
                let name = key.strip_prefix("remote.")?.strip_suffix(".url")?;
                Some((name.to_owned(), url.to_owned()))
            })
            .take(64)
            .collect(),
        _ => Vec::new(),
    }
}
