//! Explorer file operations (AC-M3-03, -04, -28, -29): create, rename, move, copy, duplicate.
//!
//! Operations act on the entry itself: a symbolic link is renamed, moved or copied as a link, never through it
//! (its parent directory is canonicalized, the last component is not followed). Nothing ever overwrites: creation is
//! exclusive and renames use `renameat2(RENAME_NOREPLACE)`, so a name that appears between a check and the operation
//! is still never replaced.
//!
//! Every change is made through descriptors opened beneath the root ([`super::beneath`], J16): the entry's directory
//! and the target directory are opened with `openat2(RESOLVE_BENEATH)` (or the equivalent walk), and the change uses
//! `openat` / `mkdirat` / `renameat2` / `symlinkat` on them, so a directory swapped for a link after the guard's check
//! cannot carry it out of the root. A copy walks both trees by descriptor, never following a link.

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
use kodare_core::decisions::protect::Protected;

/// Creates an empty file `name` in directory `dir`; returns its wire path.
pub fn create_file(root: &Path, dir: &Path, name: &str) -> AppResult<String> {
    let path = resolve_new(root, dir, name)?;
    let Parent { dir: at, name: n } =
        beneath::parent(root, &path).map_err(|e| create_error(dir, name, e))?;
    beneath::create_new(at.as_fd(), &n, sys::O_WRONLY, 0o666)
        .map_err(|e| create_error(dir, name, e))?;
    Ok(relpath::encode(&plain_rel(root, dir, &path)))
}

/// The relative path to return for `path` created in `dir`: `dir/name` as sent when `dir` is plain (links kept, as
/// the Explorer shows them), else the canonical location, so a returned path never contains `.` or `..`
/// (F-T-M3-02-11).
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

/// Creates directory `name` in directory `dir`; returns its wire path.
pub fn create_dir(root: &Path, dir: &Path, name: &str) -> AppResult<String> {
    let path = resolve_new(root, dir, name)?;
    let Parent { dir: at, name: n } =
        beneath::parent(root, &path).map_err(|e| create_error(dir, name, e))?;
    beneath::mkdir_at(at.as_fd(), &n, 0o777).map_err(|e| create_error(dir, name, e))?;
    Ok(relpath::encode(&plain_rel(root, dir, &path)))
}

/// Renames `rel` within its directory (the extension may change); returns the new wire path.
pub fn rename(root: &Path, rel: &Path, new_name: &str) -> AppResult<String> {
    validate_name(new_name)?;
    let entry = resolve_entry(root, rel)?;
    refuse_kodare_dir(root, &entry)?;
    let new_rel = entry.rel_parent.join(new_name);
    if entry.name == OsStr::new(new_name) {
        return Ok(relpath::encode(&new_rel));
    }
    // Gone meanwhile: that is the entry itself (the folder is its own), named as such (T-M4-07).
    let at = entry_dir(root, &entry)?;
    beneath::rename_at(
        at.as_fd(),
        &entry.name,
        at.as_fd(),
        OsStr::new(new_name),
        true,
    )
    .map_err(|e| match e.kind() {
        ErrorKind::NotFound => AppError::NotFound(shown(rel)),
        _ => op_error(&new_rel, e),
    })?;
    Ok(relpath::encode(&new_rel))
}

/// Moves `rel` into directory `to_dir` (name kept); returns the new wire path.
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
    beneath::rename_at(from.as_fd(), &entry.name, to.as_fd(), &entry.name, true).map_err(|e| {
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

/// Copies `rel` into directory `to_dir` (recursively; links as links). Into its own directory it gets a free
/// duplicate name (D-035); elsewhere an existing name is refused. Returns the copy's wire path.
pub fn copy(root: &Path, rel: &Path, to_dir: &Path) -> AppResult<String> {
    let entry = resolve_entry(root, rel)?;
    let dest_dir = target_dir(root, to_dir)?;
    // Copied out of `.kodare/` freely, into it only where a move may go (TASK-000084).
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
    // A link to a directory is named like a directory (it is shown as one) (F-T-M3-02-12).
    let is_dir = std::fs::metadata(&entry.path).is_ok_and(|m| m.is_dir());
    let fail = |new_rel: &Path, e: CopyError| match e {
        CopyError::Partial(e) => partial_copy(rel, new_rel, e),
        CopyError::Io(e) if e.kind() == ErrorKind::NotFound => gone(rel, to_dir),
        e => op_error(new_rel, e),
    };
    let from = entry_dir(root, &entry)?;
    let to = open_target(root, &dest_dir, rel, to_dir)?;
    let copy_to = |name: &OsStr| copy_tree(from.as_fd(), &entry.name, to.as_fd(), name);
    if dest_dir != entry.parent {
        let new_rel = to_dir.join(&entry.name);
        copy_to(&entry.name).map_err(|e| fail(&new_rel, e))?;
        return Ok(relpath::encode(&new_rel));
    }
    for n in 1..=MAX_DUPLICATES {
        let name = duplicate_name(&entry.name, n, is_dir);
        match copy_to(&name) {
            Ok(()) => return Ok(relpath::encode(&to_dir.join(&name))),
            Err(CopyError::TargetExists) => continue,
            Err(e) => return Err(fail(&to_dir.join(&name), e)),
        }
    }
    Err(AppError::AlreadyExists(format!(
        "every name for a copy of {}",
        shown(rel)
    )))
}

/// [`rename`] that neither renames a protocol file or the decisions folder `protected` names nor gives anything a
/// protocol file's name there (T-M6-08, F-M6-03).
pub fn rename_protected(
    root: &Path,
    rel: &Path,
    new_name: &str,
    protected: &Protected,
) -> AppResult<String> {
    protected.check_entry(root, rel)?;
    let parent = rel.parent().unwrap_or(Path::new(""));
    protected.check_new(root, parent, OsStr::new(new_name))?;
    rename(root, rel, new_name)
}

/// [`move_entry`] that neither moves a protocol file or the decisions folder `protected` names away nor moves a file
/// with a protocol file's name into it (T-M6-08, F-M6-03).
pub fn move_protected(
    root: &Path,
    rel: &Path,
    to_dir: &Path,
    protected: &Protected,
) -> AppResult<String> {
    protected.check_entry(root, rel)?;
    if let Some(name) = rel.file_name() {
        protected.check_new(root, to_dir, name)?;
    }
    move_entry(root, rel, to_dir)
}

/// [`copy`] that does not copy a file with a protocol file's name into the decisions folder `protected` names (a copy
/// next to the original gets a duplicate name, which is not one) (T-M6-08, F-M6-03).
pub fn copy_protected(
    root: &Path,
    rel: &Path,
    to_dir: &Path,
    protected: &Protected,
) -> AppResult<String> {
    if let (Some(name), Ok(entry), Ok(dest)) = (
        rel.file_name(),
        resolve_entry(root, rel),
        resolve_in_root(root, to_dir),
    ) {
        if dest != entry.parent {
            protected.check_new(root, to_dir, name)?;
        }
    }
    copy(root, rel, to_dir)
}

/// A copy of `rel` next to it under a free duplicate name (D-035).
pub fn duplicate(root: &Path, rel: &Path) -> AppResult<String> {
    let parent = rel.parent().unwrap_or(Path::new("")).to_path_buf();
    copy(root, rel, &parent)
}

/// Upper bound for `name copy N` attempts.
const MAX_DUPLICATES: usize = 10_000;
/// A copy inside the project copies at most this many entries / bytes, the same bounds as an external drop
/// (AC-M3-30, F-T-M3-02-08); larger trees are refused before anything is created.
pub const MAX_COPY_ENTRIES: u64 = 10_000;
pub const MAX_COPY_BYTES: u64 = 1024 * 1024 * 1024;

/// What a copy may still create (F-T-M3-03-03): the caps hold during the copy too, and the depth is bounded.
#[derive(Debug, Clone)]
pub struct Budget {
    pub entries: u64,
    pub bytes: u64,
}

/// Deepest directory nesting a copy follows.
const MAX_COPY_DEPTH: usize = 256;

impl Default for Budget {
    fn default() -> Self {
        Budget {
            entries: MAX_COPY_ENTRIES,
            bytes: MAX_COPY_BYTES,
        }
    }
}

/// Entries and bytes below `sources` (links not followed), or `None` once either passes [`MAX_COPY_ENTRIES`] /
/// [`MAX_COPY_BYTES`] (counting stops there).
pub(crate) fn count_tree(sources: &[PathBuf]) -> Option<(u64, u64)> {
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
        if entries > MAX_COPY_ENTRIES || bytes > MAX_COPY_BYTES {
            return None;
        }
        if meta.is_dir() {
            if let Ok(read) = std::fs::read_dir(&path) {
                for item in read.filter_map(Result::ok) {
                    // Stop reading a huge directory as soon as the cap is certain (F-T-M3-03-09).
                    if entries + stack.len() as u64 >= MAX_COPY_ENTRIES {
                        return None;
                    }
                    stack.push(item.path());
                }
            }
        }
    }
    Some((entries, bytes))
}

/// Refuses a copy of `src` (links not followed) above [`MAX_COPY_ENTRIES`] or [`MAX_COPY_BYTES`].
fn check_copy_size(src: &Path, rel: &Path) -> AppResult<()> {
    match count_tree(&[src.to_path_buf()]) {
        Some(_) => Ok(()),
        None => Err(AppError::TooLarge(format!(
            "{} has more than {MAX_COPY_ENTRIES} entries or 1 GiB; copy it outside Kodare",
            shown(rel)
        ))),
    }
}

/// `a.txt` → `a copy.txt`, `a copy 2.txt`, …; names without an extension, dotfiles and directories get the suffix
/// at the end (`Makefile copy`, `.env copy`, `src copy`) (D-035).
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
        bytes.iter().rposition(|&b| b == b'.').filter(|&i| i > 0)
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

/// The directory holding `entry`, opened beneath the root (J16).
fn entry_dir(root: &Path, entry: &Entry) -> AppResult<OwnedFd> {
    beneath::open_dir(root, &entry.parent).map_err(|e| match e.kind() {
        ErrorKind::NotFound => AppError::NotFound(shown(&entry.rel)),
        _ => beneath_error(&entry.rel, e),
    })
}

/// Target directory `dest_dir` (canonical, `to_dir` as sent) opened beneath the root (J16).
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

/// A real directory cannot go into itself or below itself (a link to a directory can: only the link moves).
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
    /// The top-level target already exists (nothing was created).
    TargetExists,
    /// Failed before anything was created.
    Io(std::io::Error),
    /// Failed after the top-level target was created: an incomplete copy remains (F-T-M3-02-07).
    Partial(std::io::Error),
}

impl From<std::io::Error> for CopyError {
    fn from(e: std::io::Error) -> Self {
        CopyError::Io(e)
    }
}

/// Copies `src_name` in directory `src_dir` (not following a link there) to the new name `dst_name` in directory
/// `dst_dir`. Only `dst_name` itself is checked for existence; everything below it is new. Special files (FIFOs,
/// sockets, devices) are skipped.
fn copy_tree(
    src_dir: BorrowedFd,
    src_name: &OsStr,
    dst_dir: BorrowedFd,
    dst_name: &OsStr,
) -> Result<(), CopyError> {
    copy_tree_with(
        src_dir,
        src_name,
        dst_dir,
        dst_name,
        &mut Budget::default(),
        &mut || {},
    )
}

/// [`copy_tree`] calling `on_entry` after each copied entry (progress of an external drop, AC-M3-30). Both trees are
/// walked by descriptor (`openat` with `O_NOFOLLOW` from the directory above), so neither side can be redirected by a
/// link swapped in meanwhile (J16).
pub fn copy_tree_with(
    src_dir: BorrowedFd,
    src_name: &OsStr,
    dst_dir: BorrowedFd,
    dst_name: &OsStr,
    budget: &mut Budget,
    on_entry: &mut dyn FnMut(),
) -> Result<(), CopyError> {
    copy_level(src_dir, src_name, dst_dir, dst_name, budget, on_entry, 0)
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
            beneath::symlink_at(&beneath::readlink_at(src_dir, src)?, dst_dir, dst)
                .map_err(exists)?;
        }
        sys::S_IFDIR => {
            // Private while filling (a 0700 folder's files must not be readable through a 0755 copy meanwhile); its
            // own mode is set at the end (F-M3-S-07).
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
            // At most the remaining byte budget (+1 to notice going over it).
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

// The messages below name each path once, first: "<path>: <reason>" for an I/O reason, "<path> <predicate>" for the
// kinds that word their path (`AppError`); a notice that names the entry itself drops that leading path
// (`reasonAbout` in `src/ipc/errors.ts`, F-T-M4-07-02).

/// A copy of `rel` failed after it began: the source is named first, then where the incomplete copy is.
pub(crate) fn partial_copy(rel: &Path, new_rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: {e}; an incomplete copy was left at {}",
        shown(rel),
        shown(new_rel)
    ))
}

/// The entry or the target folder went away meanwhile: both named, not the new path (T-M4-07, F-T-M4-07-01).
pub(crate) fn gone(rel: &Path, to_dir: &Path) -> AppError {
    AppError::NotFound(format!("{} or {}", shown(rel), folder_name(to_dir)))
}

/// "the project folder" for the root, else the folder's shown path.
fn folder_name(dir: &Path) -> String {
    if dir.as_os_str().is_empty() {
        "the project folder".to_owned()
    } else {
        shown(dir)
    }
}

/// Creating in `dir` failed: a missing folder is named as such (F-T-M4-07-01).
pub(crate) fn create_error(dir: &Path, name: &str, e: std::io::Error) -> AppError {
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
            // renameat2(RENAME_NOREPLACE) is not supported everywhere (NFS, some FUSE) (F-T-M3-02-10).
            _ if e.raw_os_error() == Some(sys::EINVAL) => AppError::Unavailable(format!(
                "{}: this file system does not support renaming without overwriting; nothing was changed",
                shown(rel)
            )),
            _ => AppError::Io(format!("{}: {e}", shown(rel))),
        },
    }
}

/// An I/O error, or `None` for "the target exists".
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

#[cfg(test)]
mod tests {
    use super::*;

    // F-T-M4-07-01: an entry or folder that went away meanwhile is named, not the path that would have been created.
    #[test]
    fn vanished_entries_are_named_not_the_new_path() {
        let missing = || std::io::Error::from(ErrorKind::NotFound);
        assert_eq!(
            create_error(Path::new("docs"), "a.txt", missing()).to_string(),
            "docs does not exist"
        );
        assert_eq!(
            create_error(Path::new(""), "a.txt", missing()).to_string(),
            "the project folder does not exist"
        );
        assert_eq!(
            gone(Path::new("a.txt"), Path::new("dir")).to_string(),
            "a.txt or dir does not exist"
        );
        assert_eq!(
            create_error(
                Path::new("docs"),
                "a.txt",
                std::io::Error::from(ErrorKind::AlreadyExists)
            )
            .to_string(),
            format!(
                "{} already exists",
                Path::new("docs").join("a.txt").display()
            )
        );
    }
}
