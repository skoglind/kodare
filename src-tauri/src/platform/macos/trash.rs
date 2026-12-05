//! `fs_trash` on macOS (TASK-000023, PLAT-13; AC-M3-05): moves an entry to the Trash with
//! `NSFileManager.trashItemAtURL`, the system's own move — the user's `~/.Trash`, or the volume's `.Trashes/<uid>` for
//! another volume, with Finder's "Put Back". Never deletes: when the move fails, the entry stays.
//!
//! The Linux module renames from a directory descriptor opened beneath the root (J16), so a folder swapped for a link
//! cannot carry the move out of the project. `trashItemAtURL` takes a path, so here the entry's folder is opened
//! beneath the root first, its path is read back from that descriptor (`fcntl(F_GETPATH)`) and must still lie inside
//! the root, and the entry at that path must be the one the guard looked at (same device and inode). The system is
//! then handed a file reference URL (the item's file system and inode, not its path), made right after that check,
//! and the kernel's own path for that reference must still be the checked one (TASK-000122): a folder swapped for a
//! link after the check makes the reference name another item, whose path is not the checked one, and nothing is
//! moved. What is left: a swap in the moment between the check and making the reference, and inside the system's
//! own move — narrowed, not closed as Linux's descriptor-based rename closes it (said in the stage-1 report). The
//! guard's checks before it are the same as on Linux.
//!
//! A link is trashed as the link itself (the system does not follow the last component).

use std::ffi::OsString;
use std::os::fd::{AsFd, AsRawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use objc2_foundation::{NSFileManager, NSString, NSURL};

use crate::error::{AppError, AppResult};
use crate::fs::guard::{refuse_kodare_dir, resolve_entry, shown};

/// Moves `rel` of `root` to the Trash. `_home` is the user's home folder ([`data_home`]); the system finds the Trash
/// itself.
pub fn trash(root: &Path, rel: &Path, _home: &Path) -> AppResult<()> {
    let entry = resolve_entry(root, rel)?;
    refuse_kodare_dir(root, &entry)?;
    let dir = crate::fs::beneath::open_dir(root, &entry.parent)
        .map_err(|e| crate::fs::guard::beneath_error(rel, e))?;
    let folder = fd_path(dir.as_fd().as_raw_fd()).map_err(|e| not_moved(rel, e))?;
    if !folder.starts_with(root) {
        return Err(not_moved(
            rel,
            std::io::Error::from_raw_os_error(libc::EXDEV),
        ));
    }
    let now =
        crate::fs::beneath::lstat_at(dir.as_fd(), &entry.name).map_err(|e| not_moved(rel, e))?;
    if now.st_dev as u64 != entry.meta.dev() || now.st_ino != entry.meta.ino() {
        return Err(not_moved(
            rel,
            std::io::Error::other("it changed while it was being moved"),
        ));
    }
    let path = folder.join(&entry.name);
    let text = path
        .to_str()
        .ok_or_else(|| not_moved(rel, std::io::Error::from_raw_os_error(libc::EILSEQ)))?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(text));
    // From here on the item is named by its file system and inode (a file reference URL), not by its path; the
    // kernel's path of that item must still be the one checked above (TASK-000122).
    let reference = url.fileReferenceURL().ok_or_else(|| {
        not_moved(
            rel,
            std::io::Error::other("it changed while it was being moved"),
        )
    })?;
    let now_at = reference
        .filePathURL()
        .and_then(|u| u.path())
        .map(|p| p.to_string());
    if !same_path(now_at.as_deref(), text) {
        return Err(not_moved(
            rel,
            std::io::Error::other("it changed while it was being moved"),
        ));
    }
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&reference, None)
        .map_err(|e| {
            not_moved(
                rel,
                std::io::Error::other(e.localizedDescription().to_string()),
            )
        })
}

/// Whether the reference's path `now` is the checked path `checked` (a trailing `/` aside: a folder's URL may carry
/// one).
pub(crate) fn same_path(now: Option<&str>, checked: &str) -> bool {
    now.is_some_and(|p| p.trim_end_matches('/') == checked.trim_end_matches('/'))
}

/// The path the descriptor `fd` names now (`fcntl(F_GETPATH)`).
fn fd_path(fd: libc::c_int) -> std::io::Result<PathBuf> {
    let mut buf = vec![0u8; libc::PATH_MAX as usize];
    // SAFETY: F_GETPATH writes a NUL-terminated path of at most MAXPATHLEN (PATH_MAX) bytes into `buf`.
    if unsafe { libc::fcntl(fd, libc::F_GETPATH, buf.as_mut_ptr()) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    buf.truncate(end);
    Ok(PathBuf::from(OsString::from_vec(buf)))
}

// The messages, worded as the Linux module's ("<path>: <reason>; nothing was deleted", F-T-M4-07-02).

/// The volume's own trash cannot be used.
#[cfg_attr(not(test), allow(dead_code))] // the messages' tests word every one
pub(crate) fn no_trash(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: no usable trash on its file system ({e}); nothing was deleted",
        shown(rel)
    ))
}

/// The trash folder cannot be written.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn unwritable_trash(rel: &Path, trash_dir: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: the trash {} cannot be written ({e}); nothing was deleted",
        shown(rel),
        trash_dir.display()
    ))
}

/// The move into the trash failed.
pub(crate) fn not_moved(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("{}: {e}; nothing was deleted", shown(rel)))
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn no_free_name(rel: &Path) -> AppError {
    AppError::Io(format!(
        "{}: no free name in the trash; nothing was deleted",
        shown(rel)
    ))
}

/// The user's home folder (`$HOME`, absolute): where the Trash is.
pub fn data_home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.as_os_str().as_bytes() != b"/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reference_must_still_be_at_the_checked_path() {
        assert!(same_path(Some("/Users/a/p/x"), "/Users/a/p/x"));
        assert!(same_path(Some("/Users/a/p/dir/"), "/Users/a/p/dir"));
        assert!(!same_path(Some("/Users/a/secret/x"), "/Users/a/p/x"));
        assert!(!same_path(None, "/Users/a/p/x"));
    }
}
