//! The read-only Git source (REQ-GIT-01..04, ADR-0012, T-M9-03): the status of the repository a project root is in.
//!
//! Git runs through [`crate::proc`] with safe flags only: no optional locks (the index is never rewritten, and no
//! `index.lock` appears; `git diff` does not refresh it either), no fsmonitor hook program and no untracked cache
//! (a status uses the repository's own untracked cache and an already running built-in fsmonitor daemon, as its Git
//! would: [`cache_overrides`], T-INV-71), hooks pointed at `/dev/null` and configured hooks off, no signature checks, no pager, no transport, submodules not entered, and the
//! `GIT_*` environment cleared (a parent shell's `GIT_DIR` cannot redirect it). Each Git configuration key that can
//! run a program, and what keeps it from running here: architecture.md, "Git configuration keys that run programs".
//! Only reading commands are used — `rev-parse`, `status --porcelain=v2`, `log` (also of the stash reflog), `diff`,
//! `diff-tree`, `ls-files`, `blame`, `describe`, `for-each-ref`, `config --get-regexp` — none of which writes the
//! repository or runs aliases; the read-only views of T-INV-36 (commit document, history, unpushed commits, stashes)
//! add no other. Kodare reports what Git says; "not a repository" and "git not found" are states, not errors
//! (REQ-GIT-02).

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::fs::relpath;
use crate::os_bytes;
use crate::proc::{self, ProcError, Spec};

/// The most uncommitted paths listed (REQ-GIT-01: "bounded, with and N more").
pub const MAX_PATHS: usize = 200;
const TIMEOUT: Duration = Duration::from_secs(5);
/// How long `git status` may take (T-INV-71, STAB-12, WA-06): a large repository's first status after a cold start
/// takes seconds; the other calls keep [`TIMEOUT`].
pub const STATUS_TIMEOUT: Duration = Duration::from_secs(30);
/// A status slower than this marks the repository slow: the source refreshes it less often (`RepoStatus::slow`).
pub const SLOW_STATUS: Duration = Duration::from_secs(5);
/// After a status ran out of time listing untracked files, how long the repository's status leaves them out
/// (`--untracked-files=no`) before it tries again.
pub const SKIP_UNTRACKED_FOR: Duration = Duration::from_secs(10 * 60);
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
    // demand and run its configured `uploadpack` / `sshCommand` (F-M9-S-01). `--no-lazy-fetch` (Git 2.45) is added
    // by [`safe_flags`]; an older Git, which refuses the option, gets [`preflight`]'s check instead (T-INV-14, WA-01).
    // A repository's `protocol.<name>.allow=always` beats `protocol.allow=never`; `GIT_ALLOW_PROTOCOL` (in [`ENV`]) does
    // not yield (T-INV-09).
    "-c",
    "protocol.allow=never",
    "--no-pager",
    "--no-optional-locks",
    // `git diff` of a file whose content is unchanged but whose stat data is not rewrote the index ("auto refresh",
    // which ignores `--no-optional-locks`) and so ran the repository's `post-index-change` hooks: the ones in
    // `hook.<name>.command` (git 2.5x config hooks), which `core.hooksPath` does not cover (T-INV-09). No refresh, and
    // no configured hook for the events a write of the index or a ref would fire.
    "-c",
    "diff.autoRefreshIndex=false",
    "-c",
    "hook.post-index-change.enabled=false",
    "-c",
    "hook.reference-transaction.enabled=false",
];

/// The environment of every Git command (besides the removed `GIT_*`): no prompt, no optional locks, the C locale, no
/// pager, no lazy fetch, and no transport protocol at all (`GIT_ALLOW_PROTOCOL` overrides every `protocol.*`
/// setting; "none" names no protocol).
pub const ENV: &[(&str, &str)] = &[
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("LC_ALL", "C"),
    ("GIT_PAGER", "cat"),
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_ALLOW_PROTOCOL", "none"),
];

/// A Git version from `git --version` (T-INV-14, WA-01).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct GitVersion(pub u32, pub u32, pub u32);

impl std::fmt::Display for GitVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// The oldest Git Kodare runs (Ubuntu 20.04's): every flag in [`SAFE`] exists in it, the newest of them
/// (`--no-optional-locks`) since 2.15 (T-INV-14).
pub const MIN_GIT: GitVersion = GitVersion(2, 25, 0);
/// `--no-lazy-fetch` / `GIT_NO_LAZY_FETCH`: an older Git fetches a partial clone's missing objects on demand.
pub const NO_LAZY_FETCH_GIT: GitVersion = GitVersion(2, 45, 0);
/// `safe.bareRepository`: an older Git ignores the key and uses a bare repository its discovery finds.
pub const SAFE_BARE_GIT: GitVersion = GitVersion(2, 38, 0);

/// `git version 2.34.1` (also `2.45.0.rc1`, `2.39.3 (Apple Git-146)`, `2.47.1.windows.1`) → its version; None for
/// text that names none.
pub fn parse_version(text: &str) -> Option<GitVersion> {
    let rest = text.trim().strip_prefix("git version ")?;
    let mut parts = rest.split(|c: char| !c.is_ascii_digit());
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
    Some(GitVersion(major, minor, patch))
}

/// The flags before every Git command for a Git of `version`. An unknown version gets an old one's flags (and
/// [`old_git_check`], which is safe on any Git).
pub fn safe_flags(version: Option<GitVersion>) -> Vec<&'static str> {
    let mut flags = SAFE.to_vec();
    if version.is_some_and(|v| v >= NO_LAZY_FETCH_GIT) {
        flags.push("--no-lazy-fetch");
    }
    flags
}

/// The version of the git executable `program`, asked once per run (T-INV-14). A run that fails is not remembered.
pub(crate) fn version_of(program: &OsStr) -> Result<Option<GitVersion>, ProcError> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    type Seen = Mutex<HashMap<std::ffi::OsString, Option<GitVersion>>>;
    static SEEN: OnceLock<Seen> = OnceLock::new();
    let seen = SEEN.get_or_init(Default::default);
    if let Some(v) = seen.lock().unwrap_or_else(|e| e.into_inner()).get(program) {
        return Ok(*v);
    }
    let out = proc::run(&Spec {
        program,
        args: vec![OsStr::new("--version")],
        cwd: Path::new("/"),
        env: vec![("LC_ALL", "C")],
        env_remove: vec!["GIT_*", "LANGUAGE"],
        timeout: TIMEOUT,
        max_stdout: 4096,
    })?;
    let version = out
        .success()
        .then(|| parse_version(&String::from_utf8_lossy(&out.stdout)))
        .flatten();
    seen.lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(program.to_owned(), version);
    Ok(version)
}

/// "2.34.1", or words for a Git that did not say.
fn named(version: Option<GitVersion>) -> String {
    version.map_or_else(
        || "of a version Kodare cannot read".to_owned(),
        |v| v.to_string(),
    )
}

/// Configuration keys that give a repository a promisor remote, whose missing objects a Git without `--no-lazy-fetch`
/// fetches on demand (promisor-remote.c reads the `remote.*` ones; `core.partialclonefilter` is an old spelling).
const PROMISOR_KEYS: &str = r"^(extensions\.partialclone|core\.partialclonefilter|remote\..*\.(promisor|partialclonefilter))$";

/// Whether Git may run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ready {
    Yes,
    GitMissing,
}

/// Before the Git calls of one read of `root` (T-INV-14, WA-01; DEC-000014): what the flags cannot keep out with an
/// older Git is checked first, so the protection stays. Reading the configuration runs nothing.
pub(crate) fn preflight(program: &OsStr, root: &Path, objects: bool) -> Result<Ready, GitError> {
    let version = match version_of(program) {
        Err(ProcError::NotFound(_)) => return Ok(Ready::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(v) => v,
    };
    old_git_check(version, root, objects, |args| git(program, root, args))?;
    Ok(Ready::Yes)
}

/// [`preflight`] for a Git of `version` (tests: any version), with `git_in_root` running Git in `root`:
/// - older than [`MIN_GIT`]: refused, one message for every Git feature;
/// - older than 2.38: a bare repository Git's discovery would use is refused, as `safe.bareRepository=explicit` does
///   (F-M9-S-02);
/// - older than 2.45, for a read that touches objects (`objects`): a repository declaring a promisor remote (a partial
///   clone) is refused, since Git would fetch its missing objects and run the transport (F-M9-S-01); any other runs
///   without `--no-lazy-fetch`, as nothing can be fetched for it.
///
/// An unknown version gets every check.
pub fn old_git_check(
    version: Option<GitVersion>,
    root: &Path,
    objects: bool,
    git_in_root: impl Fn(&[&OsStr]) -> Result<proc::Output, ProcError>,
) -> Result<(), GitError> {
    if let Some(v) = version.filter(|v| *v < MIN_GIT) {
        return Err(GitError(format!(
            "Git {MIN_GIT} or newer is needed, found {v}"
        )));
    }
    if version.is_none_or(|v| v < SAFE_BARE_GIT) {
        if let Some(bare) = implicit_bare_repository(root) {
            return Err(GitError(format!(
                "the folder is inside a bare Git repository ({}) that Git {} cannot be told to ignore; Kodare does \
                 not read it",
                bare.display(),
                named(version)
            )));
        }
    }
    if objects && version.is_none_or(|v| v < NO_LAZY_FETCH_GIT) {
        let out = git_in_root(&[
            "config".as_ref(),
            "--null".as_ref(),
            "--name-only".as_ref(),
            "--get-regexp".as_ref(),
            PROMISOR_KEYS.as_ref(),
        ])
        .map_err(|e| GitError(e.to_string()))?;
        // Exit 1: no such key. Anything else that is not a list refuses too.
        if out.code != Some(1) {
            return Err(GitError(if out.success() {
                format!(
                    "this repository is a partial clone; Kodare reads one only with Git {NO_LAZY_FETCH_GIT} or newer, \
                     which can be told never to fetch (found Git {})",
                    named(version)
                )
            } else {
                format!("git config failed: {}", out.stderr_line())
            }));
        }
    }
    Ok(())
}

/// The bare repository Git's discovery from `dir` would use, if any: walking up as Git does, a directory that is
/// itself a Git directory (and not named `.git`) before any `.git` (T-INV-14: what `safe.bareRepository=explicit`
/// refuses, for a Git older than 2.38). It looks further than Git would past a file system boundary (errs to "bare").
pub fn implicit_bare_repository(dir: &Path) -> Option<PathBuf> {
    let git_dir = |d: &Path| {
        d.join("HEAD").is_file() && d.join("objects").is_dir() && d.join("refs").is_dir()
    };
    for d in dir.ancestors() {
        let dot = d.join(".git");
        if dot.is_file() || git_dir(&dot) {
            return None;
        }
        if git_dir(d) {
            return (d.file_name() != Some(OsStr::new(".git"))).then(|| d.to_path_buf());
        }
    }
    None
}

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
    /// The commits of HEAD its upstream does not have (`@{upstream}..HEAD`), newest first, at most [`MAX_LISTED`];
    /// read only while `ahead` is above 0 (T-INV-36, WA-07). `ahead` is their full count.
    pub unpushed: Vec<Commit>,
    /// The stash entries (`refs/stash`'s reflog: `stash@{0}` first), at most [`MAX_LISTED`]; each `subject` is the
    /// entry's own ("WIP on main: …", "On main: …") (T-INV-36, WA-07).
    pub stashes: Vec<Commit>,
    /// More stash entries than listed.
    pub more_stashes: bool,
    /// `git status` took longer than [`SLOW_STATUS`], or ran out of time listing untracked files: the source refreshes
    /// this repository less often (T-INV-71, STAB-12, WA-06).
    pub slow: bool,
    /// Untracked files were not looked for (`--untracked-files=no`; `untracked` is 0): listing them ran past
    /// [`STATUS_TIMEOUT`] in this repository. Tried again after [`SKIP_UNTRACKED_FOR`].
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
pub(crate) fn git(program: &OsStr, cwd: &Path, args: &[&OsStr]) -> Result<proc::Output, ProcError> {
    git_timed(program, cwd, args, TIMEOUT)
}

/// [`git`] with its own time limit.
fn git_timed(
    program: &OsStr,
    cwd: &Path,
    args: &[&OsStr],
    timeout: Duration,
) -> Result<proc::Output, ProcError> {
    // A Git whose version is not known gets an old one's flags (T-INV-14).
    let version = version_of(program).ok().flatten();
    let mut all: Vec<&OsStr> = safe_flags(version).into_iter().map(OsStr::new).collect();
    all.extend_from_slice(args);
    proc::run(&Spec {
        program,
        args: all,
        cwd,
        env: ENV.to_vec(),
        env_remove: vec!["GIT_*", "LANGUAGE"],
        timeout,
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
    // Not a program inside the AppImage (T-INV-12, PLAT-03); the host's from the Flatpak (T-PUB-07a).
    let path = crate::child_env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        // Windows: `git.exe` (no execute bit: `PATHEXT` decides; TASK-000132).
        .map(|dir| dir.join(format!("git{}", std::env::consts::EXE_SUFFIX)))
        .find(|p| crate::platform::host::is_executable(p))
}

/// The time limits of a status read (tests: shorter ones).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatusLimits {
    /// [`STATUS_TIMEOUT`].
    pub timeout: Duration,
    /// [`SLOW_STATUS`].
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

/// [`status`] with the given git executable (tests: a missing one).
pub fn status_using(program: &OsStr, root: &Path) -> Result<GitStatus, GitError> {
    status_limited(program, root, StatusLimits::default())
}

/// The repositories (by work-tree top level) whose untracked files are left out for now: until when.
type SkipMap = Mutex<HashMap<PathBuf, Instant>>;

fn skipping_untracked() -> &'static SkipMap {
    static SKIP: OnceLock<SkipMap> = OnceLock::new();
    SKIP.get_or_init(Default::default)
}

/// [`status_using`] with the given time limits.
pub fn status_limited(
    program: &OsStr,
    root: &Path,
    limits: StatusLimits,
) -> Result<GitStatus, GitError> {
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(GitStatus::GitMissing);
    }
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
    let prefix = os_bytes::path(lines[1]).into_owned();
    let git_dir = os_bytes::path(lines[2]).into_owned();

    // Filter drivers (`filter.<name>.clean` / `.process`) would run programs from the repository's configuration
    // when status compares a file's content (F-M9-R-02): each one configured is turned off for this call. The
    // repository's own caches (the built-in fsmonitor daemon, the untracked cache) are used as its Git would use them
    // (T-INV-71, STAB-12, WA-06): [`cache_overrides`]. One read of the configuration for both.
    let config = config_entries(&git, root, STATUS_CONFIG_KEYS)?;
    let mut overrides = filter_overrides_of(&config)?;
    overrides.extend(cache_overrides(&config, || fsmonitor_listening(&git_dir)));
    // A large repository (T-INV-71): a longer limit; after a status that ran out of time listing untracked files,
    // one without them for a while (and at once, in the same read).
    let top = os_bytes::path(lines[0]).into_owned();
    let mut skip = skipping_untracked()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&top)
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
                if skip {
                    "--untracked-files=no"
                } else {
                    "--untracked-files=normal"
                },
                "--ignore-submodules=all",
                // A staged move (`git mv`) is one `2 R.` entry with its origin, not a delete plus an add (T-INV-33,
                // WA-04); explicit, so `status.renames=false` in the repository does not undo it.
                "--renames",
            ]
            .into_iter()
            .map(OsStr::new),
        );
        match git_timed(program, root, &status_args, limits.timeout) {
            Err(ProcError::Timeout(..)) if !skip => {
                skipping_untracked()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(top.clone(), Instant::now() + SKIP_UNTRACKED_FOR);
                skip = true;
            }
            other => break other.map_err(|e| GitError(e.to_string()))?,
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
    repo.last_commit = if repo.head.is_some() {
        last_commit(&git, root)?
    } else {
        None
    };
    repo.operation = operation(&git_dir);
    // What is not pushed and what is stashed (T-INV-36, WA-07): read-only `log`s; a failure leaves the list empty
    // rather than failing the status.
    if repo.head.is_some() {
        if repo.upstream.is_some() && repo.ahead.is_some_and(|a| a > 0) {
            repo.unpushed = listed_commits(&git, root, &["@{upstream}..HEAD"], "%s", MAX_LISTED)
                .map_or_else(Vec::new, |(c, _)| c);
        }
        // No stash: `refs/stash` is not a revision and the log fails.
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

/// The most unpushed commits and stash entries the status lists (T-INV-36).
pub const MAX_LISTED: usize = 50;

/// At most `n` commits of `revision` (the arguments before `--`), newest first, each with `subject` as its subject
/// (`%s`, or `%gs` for a reflog entry's own), and whether there are more; None when the log fails.
fn listed_commits(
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

/// The configuration keys a status reads: the filter drivers and the repository's caches.
const STATUS_CONFIG_KEYS: &str = r"^(filter\.|core\.fsmonitor$|core\.untrackedcache$)";

/// The entries of the configuration whose keys match `pattern` (`git config --get-regexp`), in order: each key (as Git
/// prints it: section and name in lower case) with its value (None for a key written without `=`). Reading the
/// configuration runs nothing.
fn config_entries(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
    pattern: &str,
) -> Result<Vec<(String, Option<String>)>, GitError> {
    let out = git(
        root,
        &[
            "config".as_ref(),
            "--null".as_ref(),
            "--get-regexp".as_ref(),
            pattern.as_ref(),
        ],
    )
    .map_err(|e| GitError(e.to_string()))?;
    // Exit 1: no such keys.
    Ok(parse_config_entries(&out.stdout))
}

/// `git config --null --get-regexp` output: `key\nvalue\0` per entry, `key\0` for a key without a value.
pub fn parse_config_entries(out: &[u8]) -> Vec<(String, Option<String>)> {
    out.split(|b| *b == 0)
        .filter(|e| !e.is_empty())
        .map(|e| match e.iter().position(|b| *b == b'\n') {
            Some(i) => (
                String::from_utf8_lossy(&e[..i]).into_owned(),
                Some(String::from_utf8_lossy(&e[i + 1..]).into_owned()),
            ),
            None => (String::from_utf8_lossy(e).into_owned(), None),
        })
        .collect()
}

/// A Git boolean: `Some(true)` for true / yes / on / 1 and a key without a value, `Some(false)` for false / no / off /
/// 0 and an empty value, None for anything else (for `core.fsmonitor`: the path of a hook program).
pub fn git_bool(value: Option<&str>) -> Option<bool> {
    let Some(v) = value else { return Some(true) };
    match v.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" | "" => Some(false),
        _ => None,
    }
}

/// The repository's own caches for a status, as its Git would use them (T-INV-71, STAB-12, WA-06), after [`SAFE`]
/// turned both off:
/// - `core.untrackedCache` true or `keep`: the untracked cache in the index is used (it runs nothing; with
///   `--no-optional-locks` Kodare never writes it, the user's own Git does);
/// - `core.fsmonitor` true (Git's built-in daemon, never a hook program) while the daemon is already running
///   (`listening`): its answer is used. A hook path stays off, and a daemon that is not running is not started.
///
/// The last value of a key wins, as in Git.
pub fn cache_overrides(
    entries: &[(String, Option<String>)],
    listening: impl FnOnce() -> bool,
) -> Vec<String> {
    let last = |key: &str| {
        entries
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_deref())
    };
    let mut out = Vec::new();
    match last("core.untrackedcache") {
        Some(Some(v)) if v.trim().eq_ignore_ascii_case("keep") => {
            out.extend(["-c".to_owned(), "core.untrackedCache=keep".to_owned()]);
        }
        Some(v) if git_bool(v) == Some(true) => {
            out.extend(["-c".to_owned(), "core.untrackedCache=true".to_owned()]);
        }
        _ => {}
    }
    if last("core.fsmonitor").is_some_and(|v| git_bool(v) == Some(true)) && listening() {
        out.extend(["-c".to_owned(), "core.fsmonitor=true".to_owned()]);
    }
    out
}

/// Whether Git's built-in fsmonitor daemon of the Git directory `git_dir` is running: its socket accepts a
/// connection (closed at once, which the daemon takes as a client that left).
#[cfg(unix)]
fn fsmonitor_listening(git_dir: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(git_dir.join("fsmonitor--daemon.ipc")).is_ok()
}

/// [`fsmonitor_listening`] on Windows (TASK-000132): the daemon listens on a named pipe instead, named as Git for
/// Windows derives it from the socket's real path ([`fsmonitor_pipe`]); a pipe whose instances are all busy listens
/// too.
#[cfg(windows)]
fn fsmonitor_listening(git_dir: &Path) -> bool {
    /// ERROR_PIPE_BUSY.
    const PIPE_BUSY: i32 = 231;
    let Ok(dir) = kodare_core::platform::os::canonicalize(git_dir) else {
        return false;
    };
    let pipe = fsmonitor_pipe(&dir.join("fsmonitor--daemon.ipc").to_string_lossy());
    match std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(pipe)
    {
        Ok(_) => true,
        Err(e) => e.raw_os_error() == Some(PIPE_BUSY),
    }
}

/// The named pipe of the IPC path `path` (absolute, `C:\…` or `C:/…`) as Git for Windows names it
/// (`compat/simple-ipc/ipc-win32.c`, `initialize_pipe_name`): `\\.\pipe\`, then the path with its drive `C:` as
/// `/C` and every `/` as `\`.
#[cfg_attr(not(windows), allow(dead_code))]
fn fsmonitor_pipe(path: &str) -> String {
    let mut name: Vec<char> = path.chars().collect();
    if name.len() >= 2 && name[1] == ':' {
        name[1] = name[0];
        name[0] = '/';
    }
    let tail: String = name
        .into_iter()
        .map(|c| if c == '/' { '\\' } else { c })
        .collect();
    format!(r"\\.\pipe\{tail}")
}

/// `-c filter.<name>.<key>=` for every filter driver in the configuration (an empty command is no filter), so no
/// clean or process filter runs. Reading the configuration runs nothing. A name Git's `-c` cannot carry (with `=`)
/// refuses the status instead.
fn filter_overrides(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
) -> Result<Vec<String>, GitError> {
    filter_overrides_of(&config_entries(git, root, r"^filter\.")?)
}

/// [`filter_overrides`] of configuration entries already read (other keys are skipped).
fn filter_overrides_of(entries: &[(String, Option<String>)]) -> Result<Vec<String>, GitError> {
    let mut names: Vec<String> = Vec::new();
    for (key, _) in entries {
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
pub enum LogRange<'a> {
    /// The last `n` commits of HEAD.
    Last(usize),
    /// The commits since the most recent tag reachable from HEAD (all of HEAD when there is none), at most `n`.
    SinceTag(usize),
    /// The commits of release tag `.0`: those since the most recent tag reachable from its commit's first parent (all
    /// of the tag's history when there is none), at most `.1` (T-INV-44, WA-33). A tag that does not exist is an
    /// error.
    Release(&'a str, usize),
}

/// A tag name Kodare passes to Git as `refs/tags/<name>`, whether Git named it or the page sent it: conservatively
/// what `git check-ref-format` allows — not starting with `-`, `.` or `/`, no space or control character, no `..`,
/// `@{` or `//`, none of `^~:?*[\` (which Git would read as a revision expression), at most 255 bytes.
pub fn usable_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 255
        && !tag.starts_with(['-', '.', '/'])
        && !tag.ends_with(['/', '.'])
        && !tag.ends_with(".lock")
        && !tag.contains("..")
        && !tag.contains("@{")
        && !tag.contains("//")
        && tag != "@"
        && !tag
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "^~:?*[\\".contains(c))
}

/// The longest commit subject and author kept.
const MAX_LOG_TEXT: usize = 300;

/// [`log_using`] with `git` from `PATH`.
pub fn log(root: &Path, range: LogRange<'_>) -> Result<GitLog, GitError> {
    match find_git() {
        Some(git) => log_using(git.as_os_str(), root, range),
        None => Ok(GitLog::GitMissing),
    }
}

/// The commits of `range` in the repository `root` is in (HEAD with no commits yet: none).
pub fn log_using(program: &OsStr, root: &Path, range: LogRange<'_>) -> Result<GitLog, GitError> {
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(GitLog::GitMissing);
    }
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
    // The most recent tag reachable from `rev` (None: there is none, or Git named one Kodare does not pass on).
    let describe = |rev: &str| -> Result<Option<String>, GitError> {
        let out =
            git(&["describe", "--tags", "--abbrev=0", rev]).map_err(|e| GitError(e.to_string()))?;
        let tag = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        Ok((out.success() && usable_tag(&tag)).then_some(tag))
    };
    let (n, tag, until) = match range {
        LogRange::Last(n) => (n, None, "HEAD".to_owned()),
        LogRange::SinceTag(n) => (n, describe("HEAD")?, "HEAD".to_owned()),
        LogRange::Release(release, n) => {
            let not_found = || GitError(format!("the tag {release} was not found"));
            if !usable_tag(release) {
                return Err(not_found());
            }
            let until = format!("refs/tags/{release}");
            let found = git(&[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{until}^{{commit}}"),
            ])
            .map_err(|e| GitError(e.to_string()))?;
            if !found.success() {
                return Err(not_found());
            }
            // The tag before it: the most recent one reachable from its commit's first parent (none at a root).
            (n, describe(&format!("{until}^"))?, until)
        }
    };
    let count = format!("--max-count={}", n + 1);
    let revision = match &tag {
        Some(t) => format!("refs/tags/{t}..{until}"),
        None => until,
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

/// A tag the Changelog's release picker offers (T-INV-44, WA-33).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub name: String,
    /// When it was made (an annotated tag's own date, else its commit's), seconds since the epoch.
    pub time: i64,
}

/// [`tags_using`] with `git` from `PATH` (none without Git).
pub fn tags(root: &Path, n: usize) -> Result<Vec<Tag>, GitError> {
    match find_git() {
        Some(git) => tags_using(git.as_os_str(), root, n),
        None => Ok(Vec::new()),
    }
}

/// The tags reachable from HEAD, newest first (by their own date), at most `n`; a name Kodare would not pass to Git
/// ([`usable_tag`]) is left out. None in a repository with no commits or outside a repository. One
/// `for-each-ref`, which reads refs and the commit graph only.
pub fn tags_using(program: &OsStr, root: &Path, n: usize) -> Result<Vec<Tag>, GitError> {
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(Vec::new());
    }
    let run = |args: &[&str]| {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        git(program, root, &args).map_err(|e| GitError(e.to_string()))
    };
    if !run(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])?.success() {
        return Ok(Vec::new());
    }
    let count = format!("--count={n}");
    let out = run(&[
        "for-each-ref",
        "--merged=HEAD",
        "--sort=-creatordate",
        &count,
        "--format=%(refname)%00%(creatordate:unix)",
        "refs/tags/",
    ])?;
    if !out.success() {
        return Err(GitError(format!(
            "git for-each-ref failed: {}",
            out.stderr_line()
        )));
    }
    Ok(parse_tags(&out.stdout))
}

/// `for-each-ref --format=%(refname)%00%(creatordate:unix)` lines → the usable tags, in order.
pub fn parse_tags(out: &[u8]) -> Vec<Tag> {
    String::from_utf8_lossy(out)
        .lines()
        .filter_map(|line| {
            let (name, time) = line.split_once('\0')?;
            let name = name.strip_prefix("refs/tags/")?;
            usable_tag(name).then(|| Tag {
                name: name.to_owned(),
                time: time.trim().parse().unwrap_or(0),
            })
        })
        .collect()
}

/// The most files a commit's detail lists.
pub const MAX_COMMIT_FILES: usize = 500;
/// The longest commit message kept (characters).
const MAX_MESSAGE: usize = 10_000;

/// A file a commit changed (`git_commit`, T-INV-44).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    /// Git's letter: `A`dded, `M`odified, `D`eleted, `R`enamed, `C`opied, `T`ype changed.
    pub code: String,
    /// Relative to the repository's top level, as shown.
    pub display: String,
    /// The project's wire path; None when the file is outside the project root.
    pub path: Option<String>,
    /// A rename's or copy's origin (as shown).
    pub from: Option<String>,
    /// Relative to the repository's top level, as a wire path (exact, also for a name that is not UTF-8): what
    /// `git_commit_diff` takes (T-INV-36).
    pub repo_path: String,
    /// A rename's or copy's origin as a wire path relative to the top level.
    pub repo_from: Option<String>,
}

/// One commit (`git_commit`): the commit document (T-INV-36) and a Changelog row (T-INV-44).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CommitDetail {
    NotRepository,
    GitMissing,
    /// No such commit (a hash from before a rewrite or a garbage collection).
    NotFound,
    Commit(Box<CommitInfo>),
}

/// What a commit says and changed (T-INV-44, T-INV-36).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    /// The full hash.
    pub hash: String,
    /// The message, subject included (cut at 10 000 characters).
    pub message: String,
    /// The author's name.
    pub author: String,
    /// The author's e-mail address.
    pub email: String,
    /// The author time, seconds since the epoch.
    pub time: i64,
    /// The committer ("name <address>"), when not the author; None otherwise.
    pub committer: Option<String>,
    /// The commit time, seconds since the epoch.
    pub commit_time: i64,
    /// The parents' full hashes (none for a root commit, two or more for a merge); the files are against the first.
    pub parents: Vec<String>,
    /// The files against its first parent (against nothing for a root commit), at most [`MAX_COMMIT_FILES`].
    pub files: Vec<CommitFile>,
    /// More files than listed.
    pub more: bool,
    /// The project's github.com repository (`owner/name`), for "Open on GitHub"; None: none (or not looked up).
    pub github: Option<String>,
}

/// A commit hash as the page may name one: 4 to 64 hexadecimal digits.
pub fn valid_hash(hash: &str) -> bool {
    (4..=64).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

/// [`commit_using`] with `git` from `PATH`.
pub fn commit(root: &Path, hash: &str) -> Result<CommitDetail, GitError> {
    match find_git() {
        Some(git) => commit_using(git.as_os_str(), root, hash),
        None => Ok(CommitDetail::GitMissing),
    }
}

/// Where a commit was found: its full hash and the project's place in the repository (`rev-parse --show-prefix`);
/// else the state to report.
enum Found {
    Commit { full: String, prefix: String },
    Not(CommitDetail),
}

/// Resolves commit `hash` in the repository `root` is in (`rev-parse` only).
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
    // Where the project is in the repository (its paths are relative to the top level).
    let prefix = match run(&["rev-parse", "--show-prefix"]) {
        Err(ProcError::NotFound(_)) => return Ok(Found::Not(CommitDetail::GitMissing)),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if line.contains("not a git repository") || line.contains("not a work tree") {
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
    ])
    .map_err(|e| GitError(e.to_string()))?;
    if !found.success() {
        return Ok(Found::Not(CommitDetail::NotFound));
    }
    let full = String::from_utf8_lossy(&found.stdout).trim().to_owned();
    if !valid_hash(&full) {
        return Err(GitError("Git named no commit".into()));
    }
    Ok(Found::Commit { full, prefix })
}

/// The commit `hash` of the repository `root` is in: its message, author, committer and parents, and its changed
/// files (`diff-tree --name-status`, renames found; no diff text, no external diff or textconv program, nothing of
/// the work tree read). `github` is left None (the command fills it in).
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
    ])
    .map_err(|e| GitError(e.to_string()))?;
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
    let out = run(&args).map_err(|e| GitError(e.to_string()))?;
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

/// `diff-tree -z --name-status` output (`X\0path\0`, a rename or copy `R<score>\0from\0to\0`) → the files; `prefix`
/// is the project root's place in the repository, whose paths get the project's wire path.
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

/// One commit of the project's repository (`git_commit`, T-INV-44, T-INV-36), off the async runtime, with the
/// project's github.com repository for links.
#[tauri::command]
pub async fn git_commit(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    hash: String,
) -> crate::error::AppResult<CommitDetail> {
    if !valid_hash(&hash) {
        return Err(crate::error::AppError::Invalid("not a commit hash".into()));
    }
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut detail = commit(&root, &hash)?;
        if let CommitDetail::Commit(info) = &mut detail {
            info.github = crate::changelog::github_repo(&root);
        }
        Ok::<_, GitError>(detail)
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))?
    .map_err(|e| crate::error::AppError::Unavailable(e.0))
}

/// One file's change in one commit (`git_commit_diff`, T-INV-36).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CommitDiff {
    NotRepository,
    GitMissing,
    /// No such commit.
    NotFound,
    /// The unified diff of the file against the commit's first parent (against nothing for a root commit); empty
    /// when the commit did not change it.
    Diff {
        text: String,
        /// Cut at [`MAX_DIFF`] bytes.
        truncated: bool,
    },
}

/// A path relative to the repository's top level as Git is given one: plain components only (no `..`, `.`, root or
/// empty one), no NUL. It is only named to Git, which reads it from the commit's trees (no file is opened).
fn repo_path(path: &Path) -> Result<(), GitError> {
    use std::path::Component;
    let plain = !path.as_os_str().is_empty()
        && !os_bytes::bytes(path.as_os_str()).contains(&0)
        && path.components().all(|c| matches!(c, Component::Normal(_)));
    if plain {
        Ok(())
    } else {
        Err(GitError("not a path in the repository".into()))
    }
}

/// [`commit_diff_using`] with `git` from `PATH`.
pub fn commit_diff(
    root: &Path,
    hash: &str,
    file: &Path,
    from: Option<&Path>,
) -> Result<CommitDiff, GitError> {
    match find_git() {
        Some(git) => commit_diff_using(git.as_os_str(), root, hash, file, from),
        None => Ok(CommitDiff::GitMissing),
    }
}

/// The change of `file` (relative to the repository's top level) in commit `hash`, against its first parent; a
/// rename or copy from `from` is shown as one. `diff-tree -p` of two trees: no work-tree file is read, so no filter
/// runs; no external diff or textconv program.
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
    ])
    .map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        return Err(GitError(format!("git log failed: {}", out.stderr_line())));
    }
    let parents = String::from_utf8_lossy(&out.stdout).into_owned();
    let parent = parents.split_whitespace().next().filter(|p| valid_hash(p));
    // `top`: the paths are the repository's, wherever in it the project is.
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
    let out = run(&args).map_err(|e| GitError(e.to_string()))?;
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

/// One file's change in one commit (`git_commit_diff`, T-INV-36), off the async runtime: `path` and `from` are wire
/// paths relative to the repository's top level (a commit file's `repoPath` / `repoFrom`).
#[tauri::command]
pub async fn git_commit_diff(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    hash: String,
    path: String,
    from: Option<String>,
) -> crate::error::AppResult<CommitDiff> {
    if !valid_hash(&hash) {
        return Err(crate::error::AppError::Invalid("not a commit hash".into()));
    }
    let file = relpath::decode(&path)?;
    let from = from.as_deref().map(relpath::decode).transpose()?;
    let invalid = |e: GitError| crate::error::AppError::Invalid(e.0);
    repo_path(&file).map_err(invalid)?;
    if let Some(f) = &from {
        repo_path(f).map_err(invalid)?;
    }
    let root = registry.root(&id)?;
    tauri::async_runtime::spawn_blocking(move || commit_diff(&root, &hash, &file, from.as_deref()))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))?
        .map_err(|e| crate::error::AppError::Unavailable(e.0))
}

/// The most commits a file's or folder's history lists (T-INV-36).
pub const MAX_HISTORY: usize = 500;

/// [`history_using`] with `git` from `PATH`.
pub fn history(root: &Path, rel: &Path) -> Result<GitLog, GitError> {
    match find_git() {
        Some(git) => history_using(git.as_os_str(), root, rel),
        None => Ok(GitLog::GitMissing),
    }
}

/// `rel` (relative to `root`; empty: the project folder) through the path guard as [`guarded_file`] takes a file,
/// folders allowed: an existing path must be a regular file or a folder whose canonical location is inside the root,
/// and Git gets that canonical relative path; a missing one (deleted) is returned as given. The flag: a regular file.
fn guarded_entry(root: &Path, rel: &Path) -> Result<(PathBuf, bool), GitError> {
    use std::path::Component;
    if rel.as_os_str().is_empty() {
        return Ok((PathBuf::new(), false));
    }
    let outside = || GitError("not a file or folder in the project".into());
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(outside());
    }
    match crate::fs::guard::resolve_in_root(root, rel) {
        Ok(canonical) => {
            let meta = std::fs::metadata(&canonical).map_err(|_| outside())?;
            if !meta.is_file() && !meta.is_dir() {
                return Err(outside());
            }
            let inside = canonical.strip_prefix(root).map_err(|_| outside())?;
            Ok((inside.to_path_buf(), meta.is_file()))
        }
        Err(crate::error::AppError::NotFound(_)) => Ok((rel.to_path_buf(), false)),
        Err(e) => Err(GitError(e.to_string())),
    }
}

/// The commits that changed project path `rel` (a file, followed across renames; a folder; empty: the project
/// folder), newest first, at most [`MAX_HISTORY`] (`git log -- <path>`, T-INV-36). Before the first commit: none.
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
            if line.contains("not a git repository") || line.contains("not a work tree") {
                return Ok(GitLog::NotRepository);
            }
            // No commits yet.
            return Ok(GitLog::Commits {
                commits: Vec::new(),
                more: false,
                tag: None,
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
    // A file's history goes on past a rename (one path only, which `--follow` needs).
    if file {
        args.push("--follow".as_ref());
    }
    args.extend(["HEAD".as_ref(), "--".as_ref(), spec.as_os_str()]);
    let out = run(&args).map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        return Err(GitError(format!("git log failed: {}", out.stderr_line())));
    }
    let mut commits = parse_log(&out.stdout);
    let more = commits.len() > MAX_HISTORY;
    commits.truncate(MAX_HISTORY);
    Ok(GitLog::Commits {
        commits,
        more,
        tag: None,
    })
}

/// The history of a project file or folder (`git_history`, T-INV-36): `path` is its wire path, empty for the project
/// folder; off the async runtime.
#[tauri::command]
pub async fn git_history(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
) -> crate::error::AppResult<GitLog> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    tauri::async_runtime::spawn_blocking(move || history(&root, &rel))
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))?
        .map_err(|e| crate::error::AppError::Unavailable(e.0))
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
            // 2 XY sub mH mI mW hH hI Xscore path NUL origPath (a rename or copy, T-INV-33)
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
        let path = os_bytes::path(path_bytes);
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

/// Which part of a file's uncommitted change `git_diff` shows (T-INV-34, WA-05, DOC-23).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffScope {
    /// The working tree against HEAD: staged and unstaged together (`git diff HEAD`).
    #[default]
    All,
    /// The index against HEAD: what the next commit takes (`git diff --cached HEAD`).
    Staged,
    /// The working tree against the index: what is not staged (`git diff`).
    Unstaged,
}

/// One file's uncommitted change (`git_diff`, source 14, F14-12).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileDiff {
    NotRepository,
    GitMissing,
    /// The unified diff of the asked [`DiffScope`] (by default the working tree against HEAD, staged and unstaged
    /// together); for an untracked file, its whole content as added (whatever the scope); for a staged move, a rename
    /// from its origin (T-INV-33). Empty when that part has no change.
    Diff {
        text: String,
        untracked: bool,
        /// Cut at [`MAX_DIFF`] bytes.
        truncated: bool,
        /// The file has a staged change (index against HEAD), as `git status` says (T-INV-34).
        staged: bool,
        /// The file has an unstaged change (working tree against the index), as `git status` says (T-INV-34).
        unstaged: bool,
    },
}

/// The diff of project path `rel` (relative to the project root `root`), with `git` from `PATH`.
pub fn diff(root: &Path, rel: &Path, scope: DiffScope) -> Result<FileDiff, GitError> {
    match find_git() {
        Some(git) => diff_using(git.as_os_str(), root, rel, scope),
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
pub fn diff_using(
    program: &OsStr,
    root: &Path,
    rel: &Path,
    scope: DiffScope,
) -> Result<FileDiff, GitError> {
    let guarded = guarded_file(root, rel)?;
    let rel = guarded.as_path();
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(FileDiff::GitMissing);
    }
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
    // Tracked? (`ls-files --error-unmatch` fails for an untracked path; `--with-tree=HEAD` counts a file removed from
    // the index with `git rm` as tracked, so its staged deletion is a diff, T-INV-34.)
    let mut ls: Vec<&OsStr> = vec!["ls-files".as_ref(), "--error-unmatch".as_ref()];
    if has_head {
        ls.push("--with-tree=HEAD".as_ref());
    }
    ls.extend(["--".as_ref(), pathspec.as_os_str()]);
    let tracked = git(root, &ls)
        .map_err(|e| GitError(e.to_string()))?
        .success();
    // Whether the file has a staged and an unstaged change (T-INV-34): from `git status`, which compares content
    // where only the stat data differs (in memory: the index is not written), so a touched file is not "changed".
    let (staged, unstaged) = if tracked {
        staged_unstaged(&git, root, &filters, &pathspec)?
    } else {
        (false, false)
    };
    // A staged move of the file (`git mv`): its origin joins the pathspec and Git pairs the two as a rename
    // (T-INV-33, WA-04) instead of "all added". The unstaged part is the work tree against the index: no move in it.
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
        // Untracked: the whole file as added (exit 1 means "differs").
        args.extend(["--no-index", "--", "/dev/null"].iter().map(OsStr::new));
        args.push(rel.as_os_str());
    } else {
        match scope {
            // Against HEAD (staged and unstaged together); before the first commit, the staged content.
            DiffScope::All => args.push(if has_head { "HEAD" } else { "--cached" }.as_ref()),
            // The index against HEAD (before the first commit, against nothing).
            DiffScope::Staged => {
                args.push("--cached".as_ref());
                if has_head {
                    args.push("HEAD".as_ref());
                }
            }
            // The work tree against the index: no revision.
            DiffScope::Unstaged => {}
        }
        args.push("--".as_ref());
        args.push(pathspec.as_os_str());
        if from.is_some() {
            args.push(from_spec.as_os_str());
        }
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
        staged,
        unstaged,
    })
}

/// Whether the file of `pathspec` has a staged change and an unstaged one: `git status --porcelain=v2` of that path
/// alone (no untracked files, no renames: a staged move is its new path's `A.`), each filter off. A conflicted path
/// is neither (its diff is shown whole).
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
    let out = git(root, &args).map_err(|e| GitError(e.to_string()))?;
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

/// The path (relative to `root`) that project path `rel` was moved from in the index — a staged rename against HEAD
/// (T-INV-33, WA-04) — when that origin passes the path guard too (it is only named to Git, which reads HEAD and the
/// index for it). Index against HEAD: no file of the work tree is read.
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
    let out = git(root, &args).map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        return Err(GitError(format!("git diff failed: {}", out.stderr_line())));
    }
    let from = parse_renames(&out.stdout)
        .into_iter()
        .find(|(_, to)| os_bytes::path(to) == rel)
        .map(|(from, _)| os_bytes::path(&from).into_owned());
    Ok(from.and_then(|f| guarded_file(root, &f).ok()))
}

/// `git diff --name-status -z` output → the (from, to) pairs of its renames (`R<score>`; a copy `C<score>` names two
/// paths as well, every other entry one).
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

/// A project file's diff (`git_diff`), off the async runtime; `scope` absent is [`DiffScope::All`].
#[tauri::command]
pub async fn git_diff(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    path: String,
    scope: Option<DiffScope>,
) -> crate::error::AppResult<FileDiff> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    let scope = scope.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || diff(&root, &rel, scope))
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
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(FileBlame::GitMissing);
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

/// The most remotes read.
const MAX_REMOTES: usize = 64;

/// What [`read_remotes`] found for a project root (T-INV-37, WA-19): the remotes, or why there are none to read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteList {
    /// (name, URL) in the order Git lists them, each URL as Git uses it (`url.<base>.insteadOf` applied, BUG-05).
    Remotes(Vec<(String, String)>),
    /// No `git` executable.
    GitMissing,
    /// The root is not inside a Git repository.
    NotRepository,
}

/// The URLs of the remotes of the repository at `root` (see [`remotes`]); empty when there is none, `root` is no
/// repository, Git is missing or could not be run.
pub fn remote_urls(root: &Path) -> Vec<String> {
    remotes(root).into_iter().map(|(_, url)| url).collect()
}

/// The remotes of the repository at `root` as (name, URL): [`read_remotes`], with every other answer as "none".
pub fn remotes(root: &Path) -> Vec<(String, String)> {
    match read_remotes(root) {
        Ok(RemoteList::Remotes(list)) => list,
        _ => Vec::new(),
    }
}

/// The remotes of the repository at `root`, with `git` from `PATH`.
pub fn read_remotes(root: &Path) -> Result<RemoteList, GitError> {
    match find_git() {
        Some(git) => read_remotes_using(git.as_os_str(), root),
        None => Ok(RemoteList::GitMissing),
    }
}

/// [`read_remotes`] with the given git executable (tests: a missing one). Two reads, which run nothing: `rev-parse
/// --git-dir` (is this a repository?) and `config --null --get-regexp` of the remotes' URLs and the URL rewrites
/// (`url.<base>.insteadOf`, from every configuration file Git reads), which are applied as Git applies them
/// ([`rewrite_url`]): a shorthand such as `gh:owner/name` names the repository it stands for (BUG-05). At most
/// [`MAX_REMOTES`] remotes. A Git that is too old, a timeout or another failure is an error, not "no remotes" (WA-19).
pub fn read_remotes_using(program: &OsStr, root: &Path) -> Result<RemoteList, GitError> {
    // Only the configuration is read (no objects): an older Git's checks other than for a partial clone (T-INV-14).
    if preflight(program, root, false)? == Ready::GitMissing {
        return Ok(RemoteList::GitMissing);
    }
    match git(program, root, &["rev-parse".as_ref(), "--git-dir".as_ref()]) {
        Err(ProcError::NotFound(_)) => return Ok(RemoteList::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if line.contains("not a git repository") {
                return Ok(RemoteList::NotRepository);
            }
            return Err(GitError(format!("git rev-parse failed: {line}")));
        }
        Ok(_) => {}
    }
    let out = git(
        program,
        root,
        &[
            "config".as_ref(),
            "--null".as_ref(),
            "--get-regexp".as_ref(),
            r"^(remote\..*\.url|url\..*\.insteadof)$".as_ref(),
        ],
    )
    .map_err(|e| GitError(e.to_string()))?;
    // Exit 1: no such key (no remote).
    if out.code == Some(1) {
        return Ok(RemoteList::Remotes(Vec::new()));
    }
    if !out.success() {
        return Err(GitError(format!(
            "git config failed: {}",
            out.stderr_line()
        )));
    }
    Ok(RemoteList::Remotes(parse_remote_config(&out.stdout)))
}

/// Parses `git config --null --get-regexp` of `remote.<name>.url` and `url.<base>.insteadof` (each entry
/// `key\nvalue\0`; a name or a base may hold dots and spaces): the remotes in Git's order, their URLs rewritten.
pub fn parse_remote_config(out: &[u8]) -> Vec<(String, String)> {
    let text = String::from_utf8_lossy(out);
    let mut remotes: Vec<(String, String)> = Vec::new();
    let mut rewrites: Vec<(String, String)> = Vec::new();
    for entry in text.split('\0').filter(|e| !e.is_empty()) {
        let Some((key, value)) = entry.split_once('\n') else {
            continue;
        };
        if let Some(name) = key
            .strip_prefix("remote.")
            .and_then(|k| k.strip_suffix(".url"))
        {
            if remotes.len() < MAX_REMOTES {
                remotes.push((name.to_owned(), value.to_owned()));
            }
        } else if let Some(base) = key
            .strip_prefix("url.")
            .and_then(|k| k.strip_suffix(".insteadof"))
        {
            rewrites.push((base.to_owned(), value.to_owned()));
        }
    }
    remotes
        .into_iter()
        .map(|(name, url)| {
            let url = rewrite_url(&url, &rewrites);
            (name, url)
        })
        .collect()
}

/// `url` with Git's `url.<base>.insteadOf` rewriting (remote.c `alias_url`): the longest `insteadOf` value that
/// begins the URL is replaced by its base; of equally long ones the first wins. `rewrites` holds (base, insteadOf).
pub fn rewrite_url(url: &str, rewrites: &[(String, String)]) -> String {
    let mut best: Option<&(String, String)> = None;
    for r in rewrites {
        if !r.1.is_empty()
            && url.starts_with(r.1.as_str())
            && best.is_none_or(|b| r.1.len() > b.1.len())
        {
            best = Some(r);
        }
    }
    match best {
        Some((base, prefix)) => format!("{base}{}", &url[prefix.len()..]),
        None => url.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_fsmonitor_pipe_is_named_as_git_for_windows_names_it() {
        assert_eq!(
            super::fsmonitor_pipe(r"C:\Users\u\repo\.git\fsmonitor--daemon.ipc"),
            r"\\.\pipe\\C\Users\u\repo\.git\fsmonitor--daemon.ipc"
        );
        assert_eq!(
            super::fsmonitor_pipe("D:/r/.git/fsmonitor--daemon.ipc"),
            r"\\.\pipe\\D\r\.git\fsmonitor--daemon.ipc"
        );
    }
}
