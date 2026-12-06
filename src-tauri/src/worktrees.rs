//! The project repository's Git worktrees (T-UX-02, D-195, DEC-000017 `wt_*`): `git worktree list --porcelain`
//! through the safe Git runner ([`crate::git`]: its flags, environment, preflight and `PATH` rule), each worktree with
//! its branch (or detached / bare), main or linked, locked and prunable, and where it is relative to the project.
//!
//! The Files tab lists them in one "Worktrees" list (TASK-000088, DEC-000039: a list, no file trees); a worktree
//! outside the project is shown in the file manager with [`git_worktree_reveal`]. That takes the worktree's path, but
//! only as a key: it must be one `git worktree list` names for the project's repository *now*, outside the project, and the
//! folder must claim to be that worktree itself — its `.git` the repository's git directory (main) or a file
//! `gitdir: <common>/worktrees/<name>` (linked). A repository's metadata alone (a `.git/worktrees/x/gitdir` naming any
//! folder) cannot make Kodare show a folder. A path below the worktree goes through the guard as under a project root
//! (links leading out are not followed).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::fs::relpath;
use crate::git::{self, GitError, GitVersion, Ready};
use crate::os_bytes;
use crate::proc::ProcError;
use crate::project::registry::Registry;

/// At most this many worktrees are listed (`limited` says more exist).
pub const MAX_WORKTREES: usize = 256;
/// `git worktree list -z` (NUL-separated, a path or lock reason with a newline survives) came with Git 2.36.
const Z_GIT: GitVersion = GitVersion(2, 36, 0);

/// One record of `git worktree list --porcelain` as Git wrote it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Record {
    pub path: PathBuf,
    /// The commit checked out (absent in a bare repository or before the first commit of an orphan branch).
    pub head: Option<String>,
    /// The full ref (`refs/heads/main`); absent when detached or bare.
    pub branch: Option<String>,
    pub bare: bool,
    pub detached: bool,
    /// Locked, with the reason ("" without one).
    pub locked: Option<String>,
    /// Prunable (its folder is gone), with Git's reason.
    pub prunable: Option<String>,
}

/// Parses `git worktree list --porcelain` output: with `-z` (`z`) every field ends in NUL and a record in an empty
/// field; without, fields are lines and records end in an empty line. The first record is the main worktree. Unknown
/// fields are skipped; at most [`MAX_WORKTREES`] + 1 records are kept (the caller says "limited").
pub fn parse_porcelain(out: &[u8], z: bool) -> Vec<Record> {
    let sep = if z { b'\0' } else { b'\n' };
    let mut records = Vec::new();
    let mut current: Option<Record> = None;
    for field in out.split(|b| *b == sep) {
        if field.is_empty() {
            records.extend(current.take());
            if records.len() > MAX_WORKTREES {
                break;
            }
            continue;
        }
        let (key, value) = match field.iter().position(|b| *b == b' ') {
            Some(i) => (&field[..i], Some(&field[i + 1..])),
            None => (field, None),
        };
        let text = |v: Option<&[u8]>| String::from_utf8_lossy(v.unwrap_or_default()).into_owned();
        if key == b"worktree" {
            records.extend(current.take());
            current = Some(Record {
                path: os_bytes::path(value.unwrap_or_default()).into_owned(),
                ..Record::default()
            });
            continue;
        }
        let Some(r) = current.as_mut() else {
            continue;
        };
        match key {
            b"HEAD" => r.head = Some(text(value)),
            b"branch" => r.branch = Some(text(value)),
            b"bare" => r.bare = true,
            b"detached" => r.detached = true,
            b"locked" => r.locked = Some(text(value)),
            b"prunable" => r.prunable = Some(text(value)),
            _ => {}
        }
    }
    records.extend(current);
    records
}

/// A worktree as the Files tab shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    /// Absolute, as Git names it (shown and used as the key of the outside-worktree commands).
    pub path: String,
    /// The branch's short name (`main`, `feature/x`); absent when detached or bare.
    pub branch: Option<String>,
    /// The commit checked out (full hash).
    pub head: Option<String>,
    pub detached: bool,
    pub bare: bool,
    /// The main worktree (Git lists it first); every other one is linked.
    pub main: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
    /// The worktree the project is in (the project folder or a folder above it).
    pub current: bool,
    /// The wire path inside the project ("" for the project folder itself); absent outside it, and for one in the
    /// project's `.kodare/` (browsed as its own, TASK-000082).
    pub inside: Option<String>,
    /// It can be browsed: an existing folder that is this worktree by its own `.git` (see the module), not bare.
    pub browsable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum WorktreeList {
    NotRepository,
    GitMissing,
    Worktrees {
        worktrees: Vec<Worktree>,
        /// More than [`MAX_WORKTREES`] exist.
        limited: bool,
    },
}

/// Whether folder `dir` is a worktree of the repository whose common git directory is `common` (canonical) by its
/// own `.git`: the main worktree's `.git` folder is `common`; a linked one's `.git` is a small file
/// `gitdir: <common>/worktrees/<name>` (relative to `dir` or absolute).
pub fn claims_worktree(dir: &Path, common: &Path, main: bool) -> bool {
    let dot = dir.join(".git");
    let Ok(meta) = std::fs::symlink_metadata(&dot) else {
        return false;
    };
    if main {
        return meta.is_dir()
            && kodare_core::platform::os::canonicalize(&dot).is_ok_and(|c| c == common);
    }
    if !meta.is_file() || meta.len() > 4096 {
        return false;
    }
    let Ok(text) = std::fs::read_to_string(&dot) else {
        return false;
    };
    let Some(target) = text.lines().next().and_then(|l| l.strip_prefix("gitdir:")) else {
        return false;
    };
    kodare_core::platform::os::canonicalize(dir.join(target.trim()))
        .ok()
        .and_then(|g| g.parent().map(Path::to_path_buf))
        .is_some_and(|parent| parent == common.join("worktrees"))
}

/// The worktrees of the repository canonical `root` (the project folder) is in, with `git` from `PATH`.
pub fn worktrees(root: &Path) -> Result<WorktreeList, GitError> {
    match git::find_git() {
        Some(program) => worktrees_using(program.as_os_str(), root),
        None => Ok(WorktreeList::GitMissing),
    }
}

/// [`worktrees`] with the given git executable (tests).
pub fn worktrees_using(program: &OsStr, root: &Path) -> Result<WorktreeList, GitError> {
    // No objects are read: the refs and the worktree records only.
    if git::preflight(program, root, false)? == Ready::GitMissing {
        return Ok(WorktreeList::GitMissing);
    }
    let rev = match git::git(
        program,
        root,
        &["rev-parse".as_ref(), "--git-common-dir".as_ref()],
    ) {
        Err(ProcError::NotFound(_)) => return Ok(WorktreeList::GitMissing),
        Err(e) => return Err(GitError(e.to_string())),
        Ok(out) if !out.success() => {
            let line = out.stderr_line();
            if line.contains("not a git repository") {
                return Ok(WorktreeList::NotRepository);
            }
            return Err(GitError(format!("git rev-parse failed: {line}")));
        }
        Ok(out) => out,
    };
    let common_text = rev.stdout.strip_suffix(b"\n").unwrap_or(&rev.stdout);
    // Relative to the folder Git ran in unless absolute.
    let common = kodare_core::platform::os::canonicalize(root.join(os_bytes::path(common_text)))
        .map_err(|e| GitError(format!("the repository's git directory: {e}")))?;
    let z = git::version_of(program)
        .ok()
        .flatten()
        .is_some_and(|v| v >= Z_GIT);
    let mut args: Vec<&OsStr> = vec!["worktree".as_ref(), "list".as_ref(), "--porcelain".as_ref()];
    if z {
        args.push("-z".as_ref());
    }
    let out = git::git(program, root, &args).map_err(|e| GitError(e.to_string()))?;
    if !out.success() {
        return Err(GitError(format!(
            "git worktree list failed: {}",
            out.stderr_line()
        )));
    }
    let mut records = parse_porcelain(&out.stdout, z);
    let limited = records.len() > MAX_WORKTREES;
    records.truncate(MAX_WORKTREES);
    Ok(WorktreeList::Worktrees {
        worktrees: describe(records, root, &common),
        limited,
    })
}

/// The records as the Files tab shows them, relative to canonical `root`.
pub fn describe(records: Vec<Record>, root: &Path, common: &Path) -> Vec<Worktree> {
    let mut out: Vec<Worktree> = Vec::with_capacity(records.len());
    let mut canonical: Vec<Option<PathBuf>> = Vec::with_capacity(records.len());
    for (i, r) in records.into_iter().enumerate() {
        let main = i == 0;
        let real = kodare_core::platform::os::canonicalize(&r.path)
            .ok()
            .filter(|p| p.is_dir());
        // A worktree in the project's own `.kodare/` (the Kodare layout's `worktrees/`, TASK-000082) is browsed as
        // one of its own, like one outside: `.kodare/` is Kodare's folder, hidden from the Files tab.
        let inside = real
            .as_deref()
            .and_then(|p| p.strip_prefix(root).ok())
            .filter(|rel| !rel.starts_with(crate::project::registry::KODARE_DIR))
            .map(relpath::encode);
        let browsable = !r.bare
            && r.prunable.is_none()
            && real
                .as_deref()
                .is_some_and(|p| claims_worktree(p, common, main));
        canonical.push(real);
        out.push(Worktree {
            path: r.path.to_string_lossy().into_owned(),
            branch: r.branch.map(|b| {
                b.strip_prefix("refs/heads/")
                    .map(str::to_owned)
                    .unwrap_or(b)
            }),
            head: r.head,
            detached: r.detached,
            bare: r.bare,
            main,
            locked: r.locked,
            prunable: r.prunable,
            current: false,
            inside,
            browsable,
        });
    }
    // The project is in the deepest worktree that holds it (a linked worktree inside the main one is deeper).
    let current = canonical
        .iter()
        .enumerate()
        .filter_map(|(i, p)| p.as_deref().filter(|p| root.starts_with(p)).map(|p| (i, p)))
        .max_by_key(|(_, p)| p.components().count())
        .map(|(i, _)| i);
    if let Some(i) = current {
        out[i].current = true;
    }
    out
}

/// The canonical folder of worktree `worktree` (its path as [`Worktree::path`]) of the repository canonical `root` is
/// in, when it is browsable and outside the project; refused otherwise (see the module).
pub fn outside_worktree(root: &Path, worktree: &str) -> AppResult<PathBuf> {
    let refused = || {
        AppError::Invalid(format!(
            "{worktree} is not a worktree of this project's repository outside the project"
        ))
    };
    let list = worktrees(root).map_err(|e| AppError::Unavailable(e.0))?;
    let WorktreeList::Worktrees { worktrees, .. } = list else {
        return Err(refused());
    };
    let found = worktrees
        .iter()
        .find(|w| w.path == worktree && w.browsable && w.inside.is_none())
        .ok_or_else(refused)?;
    kodare_core::platform::os::canonicalize(&found.path).map_err(|_| refused())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Io(e.to_string()))?
}

/// The project repository's worktrees (`git_worktrees`), off the async runtime.
#[tauri::command]
pub async fn git_worktrees(registry: State<'_, Registry>, id: String) -> AppResult<WorktreeList> {
    let root = registry.root(&id)?;
    blocking(move || worktrees(&root).map_err(|e| AppError::Unavailable(e.0))).await
}

/// Shows entry `path` (a wire path, "" = the worktree folder) of worktree `worktree` outside the project in the file
/// manager: the worktree is checked as [`outside_worktree`], the path goes through the guard under it.
#[tauri::command]
pub async fn git_worktree_reveal(
    registry: State<'_, Registry>,
    id: String,
    worktree: String,
    path: String,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    let (target, folder) = blocking(move || {
        let base = outside_worktree(&root, &worktree)?;
        crate::fs::reveal::locate(&base, &path)
    })
    .await?;
    crate::fs::reveal::show(target, folder).await
}
