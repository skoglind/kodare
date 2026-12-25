//! The Explorer's create, rename, move, copy and duplicate.
//! - A link is renamed, moved or copied as a link, never through it.
//! - Nothing overwrites: creation is exclusive and moves use [`beneath::move_new`], so a name that
//!   appears after a check is not replaced either.
//! - Every change goes through descriptors opened beneath the root, so a folder swapped for a link
//!   after the guard's check cannot carry it out.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use kodare_core::platform::sys::{self, AsFd, BorrowedFd, OwnedFd};

use super::beneath::{self, Parent};
use super::guard::{
    beneath_error, refuse_kodare_dir, refuse_kodare_target, resolve_entry, resolve_in_root,
    resolve_new, shown, validate_name, Entry,
};
use super::relpath;
use crate::error::{AppError, AppResult};
use crate::os_bytes;

/// The missing folders of `rel`, one by one through the guard.
pub fn ensure_dirs(root: &Path, rel: &Path) -> AppResult<()> {
    let mut done = PathBuf::new();
    for component in rel.components() {
        let name = component.as_os_str();
        let next = done.join(name);
        match resolve_in_root(root, &next) {
            Ok(path) if path.is_dir() => {}
            Ok(_) => return Err(AppError::NotADirectory(shown(&next))),
            Err(AppError::NotFound(_)) => {
                let name = name.to_str().ok_or_else(|| {
                    AppError::Invalid(format!("{}: not a UTF-8 name", shown(&next)))
                })?;
                let path = resolve_new(root, &done, name)?;
                match beneath::mkdir(root, &path, 0o777) {
                    Ok(()) => {}
                    // Created meanwhile by someone else: fine if it is a folder inside the root.
                    Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                        if !resolve_in_root(root, &next)?.is_dir() {
                            return Err(AppError::NotADirectory(shown(&next)));
                        }
                    }
                    Err(e) if beneath::is_escape(&e) => {
                        return Err(AppError::OutsideRoot(shown(&next)))
                    }
                    Err(e) => return Err(AppError::Io(format!("{}: {e}", shown(&next)))),
                }
            }
            Err(e) => return Err(e),
        }
        done = next;
    }
    Ok(())
}

/// Returns the wire path.
pub fn create_file(root: &Path, dir: &Path, name: &str) -> AppResult<String> {
    let path = resolve_new(root, dir, name)?;
    let Parent { dir: at, name: n } =
        beneath::parent(root, &path).map_err(|e| create_error(dir, name, e))?;
    beneath::create_new(at.as_fd(), &n, sys::O_WRONLY, 0o666)
        .map_err(|e| create_error(dir, name, e))?;
    Ok(relpath::encode(&plain_rel(root, dir, &path)))
}

/// `dir/name` as sent when `dir` is plain (links kept, as the Explorer shows them), else the
/// canonical location: a returned path never contains `.` or `..`.
fn plain_rel(root: &Path, dir: &Path, path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default();
    if dir
        .components()
        .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        dir.join(name)
    } else {
        path.strip_prefix(root).unwrap_or(path).to_path_buf()
    }
}

/// Returns the wire path.
pub fn create_dir(root: &Path, dir: &Path, name: &str) -> AppResult<String> {
    let path = resolve_new(root, dir, name)?;
    let Parent { dir: at, name: n } =
        beneath::parent(root, &path).map_err(|e| create_error(dir, name, e))?;
    beneath::mkdir_at(at.as_fd(), &n, 0o777).map_err(|e| create_error(dir, name, e))?;
    Ok(relpath::encode(&plain_rel(root, dir, &path)))
}

/// Within its folder; returns the new wire path.
pub fn rename(root: &Path, rel: &Path, new_name: &str) -> AppResult<String> {
    validate_name(new_name)?;
    let entry = resolve_entry(root, rel)?;
    refuse_kodare_dir(root, &entry)?;
    let new_rel = entry.rel_parent.join(new_name);
    if entry.name == OsStr::new(new_name) {
        return Ok(relpath::encode(&new_rel));
    }
    // Gone meanwhile: that is the entry itself, and named as such.
    let at = entry_dir(root, &entry)?;
    beneath::move_new(at.as_fd(), &entry.name, at.as_fd(), OsStr::new(new_name)).map_err(|e| {
        match e.kind() {
            ErrorKind::NotFound => AppError::NotFound(shown(rel)),
            _ => op_error(&new_rel, e),
        }
    })?;
    Ok(relpath::encode(&new_rel))
}

/// Returns the new wire path.
pub fn move_entry(root: &Path, rel: &Path, to_dir: &Path) -> AppResult<String> {
    let entry = resolve_entry(root, rel)?;
    refuse_kodare_dir(root, &entry)?;
    let dest_dir = target_dir(root, to_dir)?;
    refuse_kodare_target(root, &dest_dir)?;
    refuse_own_subtree(&entry, &dest_dir, "move")?;
    let new_rel = to_dir.join(&entry.name);
    if dest_dir == entry.parent {
        return Ok(relpath::encode(&new_rel));
    }
    let from = entry_dir(root, &entry)?;
    let to = open_target(root, &dest_dir, rel, to_dir)?;
    beneath::move_new(from.as_fd(), &entry.name, to.as_fd(), &entry.name).map_err(|e| {
        if e.raw_os_error() == Some(sys::EXDEV) {
            AppError::Io(format!(
                "{} cannot be moved to another file system",
                shown(rel)
            ))
        } else if e.kind() == ErrorKind::NotFound {
            gone(rel, to_dir)
        } else {
            op_error(&new_rel, e)
        }
    })?;
    Ok(relpath::encode(&new_rel))
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copied {
    /// The copy's wire path.
    pub path: String,
    /// The links that could not be made there, as shown to the user, from the copied entry's name on.
    pub left_out: Vec<String>,
}

/// Recursive, links as links. Into its own folder it gets a free duplicate name; elsewhere an
/// existing name is refused.
pub fn copy(root: &Path, rel: &Path, to_dir: &Path) -> AppResult<Copied> {
    let entry = resolve_entry(root, rel)?;
    let dest_dir = target_dir(root, to_dir)?;
    // Out of `.kodare/` freely, into it only where a move may go.
    refuse_kodare_target(root, &dest_dir)?;
    refuse_own_subtree(&entry, &dest_dir, "copy")?;
    let t = entry.meta.file_type();
    if !(t.is_dir() || t.is_file() || t.is_symlink()) {
        return Err(AppError::Invalid(format!(
            "{} is a special file and cannot be copied",
            shown(rel)
        )));
    }
    check_copy_size(&entry.path, rel)?;
    // A link to a folder is shown as a folder, and named like one.
    let is_dir = std::fs::metadata(&entry.path).is_ok_and(|m| m.is_dir());
    let fail = |new_rel: &Path, e: CopyError| match e {
        CopyError::Partial(e) => partial_copy(rel, new_rel, e),
        CopyError::Io(e) if e.kind() == ErrorKind::NotFound => gone(rel, to_dir),
        e => op_error(new_rel, e),
    };
    let from = entry_dir(root, &entry)?;
    let to = open_target(root, &dest_dir, rel, to_dir)?;
    let copy_to = |name: &OsStr| {
        let mut budget = Budget::default();
        let (from, to) = (from.as_fd(), to.as_fd());
        copy_tree_with(from, &entry.name, to, name, &mut budget, &mut || {})?;
        Ok(Copied {
            path: relpath::encode(&to_dir.join(name)),
            left_out: budget.left_out(),
        })
    };
    if dest_dir != entry.parent {
        let new_rel = to_dir.join(&entry.name);
        return copy_to(&entry.name).map_err(|e| fail(&new_rel, e));
    }
    for n in 1..=MAX_DUPLICATES {
        let name = duplicate_name(&entry.name, n, is_dir);
        match copy_to(&name) {
            Ok(copied) => return Ok(copied),
            Err(CopyError::TargetExists) => continue,
            Err(e) => return Err(fail(&to_dir.join(&name), e)),
        }
    }
    Err(AppError::AlreadyExists(format!(
        "every name for a copy of {}",
        shown(rel)
    )))
}

/// Attempts at a free `name copy N`.
const MAX_DUPLICATES: usize = 10_000;
/// Of a copy inside the project, as for a drop from outside; a larger tree is refused before
/// anything is created.
pub const MAX_COPY_ENTRIES: u64 = 10_000;
pub const MAX_COPY_BYTES: u64 = 1024 * 1024 * 1024;

/// What a copy may still create, as the limits hold during the copy too, and the links it left out.
#[derive(Debug, Clone)]
pub struct Budget {
    entries: u64,
    bytes: u64,
    left_out: Vec<PathBuf>,
    /// The folder being copied, from the copied entry's name on.
    at: PathBuf,
}

impl Budget {
    pub fn of(entries: u64, bytes: u64) -> Self {
        Budget {
            entries,
            bytes,
            left_out: Vec::new(),
            at: PathBuf::new(),
        }
    }

    pub fn left_out(&self) -> Vec<String> {
        self.left_out.iter().map(|link| shown(link)).collect()
    }
}

const MAX_COPY_DEPTH: usize = 256;

impl Default for Budget {
    fn default() -> Self {
        Budget::of(MAX_COPY_ENTRIES, MAX_COPY_BYTES)
    }
}

/// Entries and bytes below `sources`, links not followed; `None` once a limit is passed.
pub fn count_tree(sources: &[PathBuf], max_entries: u64) -> Option<(u64, u64)> {
    let mut entries = 0u64;
    let mut bytes = 0u64;
    let mut stack = sources.to_vec();
    while let Some(path) = stack.pop() {
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        entries += 1;
        if meta.is_file() {
            bytes += meta.len();
        }
        if entries > max_entries || bytes > MAX_COPY_BYTES {
            return None;
        }
        if meta.is_dir() {
            if let Ok(read) = std::fs::read_dir(&path) {
                for item in read.filter_map(Result::ok) {
                    // Stops as soon as passing the limit is certain.
                    if entries + stack.len() as u64 >= max_entries {
                        return None;
                    }
                    stack.push(item.path());
                }
            }
        }
    }
    Some((entries, bytes))
}

fn check_copy_size(src: &Path, rel: &Path) -> AppResult<()> {
    match count_tree(&[src.to_path_buf()], MAX_COPY_ENTRIES) {
        Some(_) => Ok(()),
        None => Err(AppError::TooLarge(format!(
            "{} has more than {MAX_COPY_ENTRIES} entries or 1 GiB; copy it outside Kodare",
            shown(rel)
        ))),
    }
}

/// `a.txt` → `a copy.txt`, `a copy 2.txt`, …; without an extension, for dotfiles and for folders
/// the suffix is at the end (`Makefile copy`, `.env copy`, `src copy`). `.tar.gz` is one extension.
pub fn duplicate_name(name: &OsStr, n: usize, is_dir: bool) -> OsString {
    let suffix = if n <= 1 {
        " copy".to_owned()
    } else {
        format!(" copy {n}")
    };
    let bytes = os_bytes::bytes(name);
    let split = if is_dir {
        None
    } else {
        let dot = bytes.iter().rposition(|&b| b == b'.').filter(|&i| i > 0);
        dot.map(|i| {
            let stem = bytes[..i].strip_suffix(b".tar").map_or(0, <[u8]>::len);
            if stem > 0 {
                stem
            } else {
                i
            }
        })
    };
    let mut out = Vec::with_capacity(bytes.len() + suffix.len());
    match split {
        Some(i) => {
            out.extend_from_slice(&bytes[..i]);
            out.extend_from_slice(suffix.as_bytes());
            out.extend_from_slice(&bytes[i..]);
        }
        None => {
            out.extend_from_slice(bytes);
            out.extend_from_slice(suffix.as_bytes());
        }
    }
    os_bytes::from_pieces(out)
}

/// Opened beneath the root.
fn entry_dir(root: &Path, entry: &Entry) -> AppResult<OwnedFd> {
    beneath::open_dir(root, &entry.parent).map_err(|e| match e.kind() {
        ErrorKind::NotFound => AppError::NotFound(shown(&entry.rel)),
        _ => beneath_error(&entry.rel, e),
    })
}

/// `dest_dir`: canonical; `to_dir`: as sent. Opened beneath the root.
fn open_target(root: &Path, dest_dir: &Path, rel: &Path, to_dir: &Path) -> AppResult<OwnedFd> {
    beneath::open_dir(root, dest_dir).map_err(|e| match e.kind() {
        ErrorKind::NotFound => gone(rel, to_dir),
        _ => beneath_error(to_dir, e),
    })
}

fn target_dir(root: &Path, to_dir: &Path) -> AppResult<PathBuf> {
    let dir = resolve_in_root(root, to_dir)?;
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(shown(to_dir)));
    }
    Ok(dir)
}

/// A link to a folder can: only the link moves.
fn refuse_own_subtree(entry: &Entry, dest_dir: &Path, what: &str) -> AppResult<()> {
    if entry.meta.is_dir() && dest_dir.starts_with(&entry.path) {
        return Err(AppError::Invalid(format!(
            "cannot {what} {} into itself",
            shown(&entry.rel)
        )));
    }
    Ok(())
}

#[derive(Debug)]
pub enum CopyError {
    TargetExists,
    /// Before anything was created.
    Io(std::io::Error),
    /// After the top-level target was created: an incomplete copy remains.
    Partial(std::io::Error),
}

impl From<std::io::Error> for CopyError {
    fn from(e: std::io::Error) -> Self {
        CopyError::Io(e)
    }
}

/// Links are not followed, and one inside a folder is left out where none can be made. Only `dst_name` itself is checked
/// for existence: everything below it is new. FIFOs, sockets and devices are skipped. Calls `on_entry` after each entry.
/// Both trees are walked by descriptor with `O_NOFOLLOW`, so a link swapped in cannot redirect either side.
pub fn copy_tree_with(
    src_dir: BorrowedFd,
    src_name: &OsStr,
    dst_dir: BorrowedFd,
    dst_name: &OsStr,
    budget: &mut Budget,
    on_entry: &mut dyn FnMut(),
) -> Result<(), CopyError> {
    budget.at = PathBuf::new();
    copy_level(src_dir, src_name, dst_dir, dst_name, budget, on_entry, 0)
}

/// Windows, where it needs a privilege, and file systems without links.
fn no_links_there(e: &std::io::Error) -> bool {
    matches!(e.raw_os_error(), Some(sys::EPERM | sys::EOPNOTSUPP))
}

fn over_budget() -> CopyError {
    CopyError::Partial(std::io::Error::other(
        "the copy grew beyond 10 000 entries or 1 GiB (or nests too deep) and was stopped",
    ))
}

fn copy_level(
    src_dir: BorrowedFd,
    src: &OsStr,
    dst_dir: BorrowedFd,
    dst: &OsStr,
    budget: &mut Budget,
    on_entry: &mut dyn FnMut(),
    depth: usize,
) -> Result<(), CopyError> {
    if budget.entries == 0 || depth > MAX_COPY_DEPTH {
        return Err(over_budget());
    }
    budget.entries -= 1;
    let exists = |e: std::io::Error| {
        if e.kind() == ErrorKind::AlreadyExists {
            CopyError::TargetExists
        } else {
            CopyError::Io(e)
        }
    };
    let st = beneath::lstat_at(src_dir, src)?;
    let mode = st.st_mode & 0o7777;
    match st.st_mode & sys::S_IFMT {
        sys::S_IFLNK => {
            match beneath::symlink_at(&beneath::readlink_at(src_dir, src)?, dst_dir, dst) {
                Err(e) if no_links_there(&e) && depth > 0 => {
                    let link = budget.at.join(src);
                    budget.left_out.push(link);
                }
                Err(e) if no_links_there(&e) => {
                    let why = "links cannot be made there";
                    return Err(std::io::Error::new(ErrorKind::Unsupported, why).into());
                }
                made => made.map_err(exists)?,
            }
        }
        sys::S_IFDIR => {
            // Private while filling: a 0700 folder's files must not be readable through a 0755 copy
            // meanwhile. Its own mode is set at the end.
            beneath::mkdir_at(dst_dir, dst, 0o700).map_err(exists)?;
            let partial = |e: CopyError| match e {
                CopyError::TargetExists => {
                    CopyError::Partial(std::io::Error::from(ErrorKind::AlreadyExists))
                }
                CopyError::Io(e) | CopyError::Partial(e) => CopyError::Partial(e),
            };
            let io = |e: std::io::Error| partial(CopyError::Io(e));
            let from =
                beneath::open_child(src_dir, src, sys::O_RDONLY | sys::O_DIRECTORY).map_err(io)?;
            let to =
                beneath::open_child(dst_dir, dst, sys::O_RDONLY | sys::O_DIRECTORY).map_err(io)?;
            budget.at.push(src);
            for name in beneath::list(from.as_fd()).map_err(io)? {
                copy_level(
                    from.as_fd(),
                    &name,
                    to.as_fd(),
                    &name,
                    budget,
                    on_entry,
                    depth + 1,
                )
                .map_err(partial)?;
            }
            budget.at.pop();
            beneath::fchmod(to.as_fd(), mode).map_err(io)?;
        }
        sys::S_IFREG => {
            let mut from = File::from(beneath::open_child(
                src_dir,
                src,
                sys::O_RDONLY | sys::O_NONBLOCK,
            )?);
            if !from.metadata()?.is_file() {
                return Ok(());
            }
            let mut to = beneath::create_new(dst_dir, dst, sys::O_WRONLY, mode).map_err(exists)?;
            // +1, to notice going over the limit.
            let copied = std::io::copy(
                &mut std::io::Read::take(&mut from, budget.bytes + 1),
                &mut to,
            )
            .map_err(CopyError::Partial)?;
            if copied > budget.bytes {
                return Err(over_budget());
            }
            budget.bytes -= copied;
        }
        _ => {}
    }
    on_entry();
    Ok(())
}

// Each path once and first ("<path>: <reason>" or "<path> <predicate>"): a notice that names the
// entry itself drops that leading path (`reasonAbout` in `src/ipc/errors.ts`).

/// The source first, then where the incomplete copy is.
fn partial_copy(rel: &Path, new_rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: {e}; an incomplete copy was left at {}",
        shown(rel),
        shown(new_rel)
    ))
}

/// The entry or the target folder went away: both are named, not the new path.
fn gone(rel: &Path, to_dir: &Path) -> AppError {
    AppError::NotFound(format!("{} or {}", shown(rel), folder_name(to_dir)))
}

fn folder_name(dir: &Path) -> String {
    if dir.as_os_str().is_empty() {
        "the project folder".to_owned()
    } else {
        shown(dir)
    }
}

/// A missing folder is named as such.
fn create_error(dir: &Path, name: &str, e: std::io::Error) -> AppError {
    if beneath::is_escape(&e) {
        AppError::OutsideRoot(shown(&dir.join(name)))
    } else if e.kind() == ErrorKind::NotFound {
        AppError::NotFound(folder_name(dir))
    } else {
        op_error(&dir.join(name), e)
    }
}

pub(crate) fn op_error(rel: &Path, e: impl Into<OpError>) -> AppError {
    match e.into() {
        OpError(None) => AppError::AlreadyExists(shown(rel)),
        OpError(Some(e)) => match e.kind() {
            ErrorKind::AlreadyExists => AppError::AlreadyExists(shown(rel)),
            ErrorKind::NotFound => AppError::NotFound(shown(rel)),
            ErrorKind::PermissionDenied => AppError::NotWritable(format!("{}: {e}", shown(rel))),
            _ => AppError::Io(format!("{}: {e}", shown(rel))),
        },
    }
}

/// `None`: the target exists.
pub(crate) struct OpError(Option<std::io::Error>);

impl From<std::io::Error> for OpError {
    fn from(e: std::io::Error) -> Self {
        OpError(Some(e))
    }
}

impl From<CopyError> for OpError {
    fn from(e: CopyError) -> Self {
        match e {
            CopyError::TargetExists => OpError(None),
            CopyError::Io(e) | CopyError::Partial(e) => OpError(Some(e)),
        }
    }
}
