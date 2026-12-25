//! Running `git`: the safe flags and environment, the version checks and the failure every read
//! reports.

use crate::sync::lock;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::process::{self, ProcError, Spec};

/// Of what the user asked for: the history or the blame of an old file in a large repository takes seconds.
const TIMEOUT: Duration = Duration::from_secs(30);
/// Of the small reads that run by themselves.
const QUICK: Duration = Duration::from_secs(5);

/// The status of a huge tree (hundreds of thousands of changes) still parses into the bounded list.
const MAX_OUTPUT: usize = 64 * 1024 * 1024;

/// A status uses well under 1 GB; a prepared `.git` (a ref that is a link to `/dev/zero`) would
/// grow until the machine's memory is gone.
pub const GIT_MEMORY_LIMIT: u64 = 2 << 30;

/// Before every Git command.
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
    // A bare repository inside the project, committed as plain files, is never used implicitly.
    "-c",
    "safe.bareRepository=explicit",
    // No transport at all: a repository posing as a partial clone would fetch missing objects on
    // demand and run its `uploadpack` / `sshCommand`. A repository's `protocol.<name>.allow=always`
    // beats `protocol.allow=never`, but not `GIT_ALLOW_PROTOCOL` (in [`ENV`]). `--no-lazy-fetch` is
    // added by [`safe_flags`].
    "-c",
    "protocol.allow=never",
    "--no-pager",
    "--no-optional-locks",
    // `git diff` of a file with only its stat data changed rewrites the index,
    // `--no-optional-locks` or not, and so runs the hooks in `hook.<name>.command`, which
    // `core.hooksPath` does not cover.
    "-c",
    "diff.autoRefreshIndex=false",
    "-c",
    "hook.post-index-change.enabled=false",
    "-c",
    "hook.reference-transaction.enabled=false",
];

/// Besides the removed `GIT_*`. `GIT_ALLOW_PROTOCOL` overrides every `protocol.*` setting; "none"
/// names no protocol.
pub const ENV: &[(&str, &str)] = &[
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("LC_ALL", "C"),
    ("GIT_PAGER", "cat"),
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_ALLOW_PROTOCOL", "none"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct GitVersion(pub u32, pub u32, pub u32);

impl std::fmt::Display for GitVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// Ubuntu 20.04's. Every flag in [`SAFE`] exists in it.
pub const MIN_GIT: GitVersion = GitVersion(2, 25, 0);
/// An older Git fetches a partial clone's missing objects on demand.
pub const NO_LAZY_FETCH_GIT: GitVersion = GitVersion(2, 45, 0);
/// An older Git ignores `safe.bareRepository` and uses a bare repository it finds.
pub const SAFE_BARE_GIT: GitVersion = GitVersion(2, 38, 0);

/// From `git version 2.34.1`, also `2.45.0.rc1`, `2.39.3 (Apple Git-146)`, `2.47.1.windows.1`.
pub fn parse_version(text: &str) -> Option<GitVersion> {
    let rest = text.trim().strip_prefix("git version ")?;
    let mut parts = rest.split(|c: char| !c.is_ascii_digit());
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
    Some(GitVersion(major, minor, patch))
}

/// An unknown version gets an old one's flags, and [`old_git_check`], which is safe on any Git.
pub fn safe_flags(version: Option<GitVersion>) -> Vec<&'static str> {
    let mut flags = SAFE.to_vec();
    if version.is_some_and(|v| v >= NO_LAZY_FETCH_GIT) {
        flags.push("--no-lazy-fetch");
    }
    flags
}

/// Asked once per run; a failure is not remembered.
pub fn version_of(program: &OsStr) -> Result<Option<GitVersion>, ProcError> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    type Seen = Mutex<HashMap<std::ffi::OsString, Option<GitVersion>>>;
    static SEEN: OnceLock<Seen> = OnceLock::new();
    let seen = SEEN.get_or_init(Default::default);
    if let Some(v) = lock(seen).get(program) {
        return Ok(*v);
    }
    let args = vec![OsStr::new("--version")];
    let out = process::run(&Spec {
        env: vec![("LC_ALL", "C".as_ref())],
        env_remove: vec!["GIT_*", "LANGUAGE"],
        ..Spec::new(program, args, Path::new("/"), QUICK, 4096)
    })?;
    let version = out
        .success()
        .then(|| parse_version(&String::from_utf8_lossy(&out.stdout)))
        .flatten();
    lock(seen).insert(program.to_owned(), version);
    Ok(version)
}

/// "2.34.1", or words for a Git that did not say.
fn named(version: Option<GitVersion>) -> String {
    version.map_or_else(
        || "of a version Kodare cannot read".to_owned(),
        |v| v.to_string(),
    )
}

/// Keys that give a repository a promisor remote, whose missing objects are fetched on demand.
/// `core.partialclonefilter` is an old spelling.
const PROMISOR_KEYS: &str = r"^(extensions\.partialclone|core\.partialclonefilter|remote\..*\.(promisor|partialclonefilter))$";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ready {
    Yes,
    GitMissing,
}

/// What the flags cannot keep out with an older Git is checked first. `objects`: the read touches
/// objects.
pub fn preflight(program: &OsStr, root: &Path, objects: bool) -> Result<Ready, GitError> {
    let version = match version_of(program) {
        Err(ProcError::NotFound(_)) => return Ok(Ready::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(v) => v,
    };
    old_git_check(version, root, objects, |args| git(program, root, args))?;
    Ok(Ready::Yes)
}

pub enum WorkTree {
    Inside,
    Outside,
    GitMissing,
}

/// [`preflight`] for a read of a repository's objects, and where `root` is.
pub fn work_tree(program: &OsStr, root: &Path) -> Result<WorkTree, GitError> {
    if preflight(program, root, true)? == Ready::GitMissing {
        return Ok(WorkTree::GitMissing);
    }
    let args = ["rev-parse".as_ref(), "--is-inside-work-tree".as_ref()];
    match git_quick(program, root, &args) {
        Err(ProcError::NotFound(_)) => Ok(WorkTree::GitMissing),
        Err(e) => Err(GitError(e.to_string())),
        Ok(out) if out.success() && out.stdout.starts_with(b"true") => Ok(WorkTree::Inside),
        Ok(_) => Ok(WorkTree::Outside),
    }
}

/// By `version`, with `git_in_root` running Git in `root`:
/// - older than [`MIN_GIT`]: refused, with one message for every Git feature;
/// - older than 2.38: a bare repository Git would find is refused, as `safe.bareRepository` does;
/// - older than 2.45, with `objects`: a repository with a promisor remote is refused, since Git
///   would fetch its missing objects and run the transport.
///
/// An unknown version gets every check.
pub fn old_git_check(
    version: Option<GitVersion>,
    root: &Path,
    objects: bool,
    git_in_root: impl Fn(&[&OsStr]) -> Result<process::Output, ProcError>,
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
        ])?;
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

/// The bare repository Git would find from `dir`: walking up as Git does, a folder that is itself a
/// Git folder before any `.git`. It looks further than Git past a file system boundary, which errs
/// on the safe side.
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

/// With the safe flags.
pub fn git(program: &OsStr, cwd: &Path, args: &[&OsStr]) -> Result<process::Output, ProcError> {
    git_timed(program, cwd, args, TIMEOUT)
}

pub fn git_quick(
    program: &OsStr,
    cwd: &Path,
    args: &[&OsStr],
) -> Result<process::Output, ProcError> {
    git_timed(program, cwd, args, QUICK)
}

pub fn git_timed(
    program: &OsStr,
    cwd: &Path,
    args: &[&OsStr],
    timeout: Duration,
) -> Result<process::Output, ProcError> {
    let version = version_of(program).ok().flatten();
    let mut all: Vec<&OsStr> = safe_flags(version).into_iter().map(OsStr::new).collect();
    all.extend_from_slice(args);
    process::run(&Spec {
        program,
        args: all,
        cwd,
        env: ENV.iter().map(|(k, v)| (*k, OsStr::new(*v))).collect(),
        env_remove: vec!["GIT_*", "LANGUAGE"],
        timeout,
        max_stdout: MAX_OUTPUT,
        memory_limit: Some(GIT_MEMORY_LIMIT),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct GitError(pub String);

impl From<ProcError> for GitError {
    fn from(e: ProcError) -> Self {
        Self(e.to_string())
    }
}

/// `missing` when there is none.
pub fn with_git<T>(
    missing: T,
    work: impl FnOnce(&OsStr) -> Result<T, GitError>,
) -> Result<T, GitError> {
    match find_git() {
        Some(git) => work(git.as_os_str()),
        None => Ok(missing),
    }
}

/// Git's answer to a command run outside a repository.
pub fn not_repository(stderr_line: &str) -> bool {
    stderr_line.contains("not a git repository") || stderr_line.contains("not a work tree")
}

/// Absolute `PATH` entries only: a relative one (`.`, `bin`) would be looked up in the project and
/// could run a `git` it brings.
pub fn find_git() -> Option<PathBuf> {
    process::find_on_path("git")
}
