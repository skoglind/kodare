//! Moves an entry to the Trash with `trashItemAtURL`. Never deletes: when the move fails the entry
//! stays. The call takes a path, not a descriptor. So the folder's path is read back from its
//! descriptor opened beneath the root, the entry there must be the one the guard looked at, and the
//! system is handed a file reference URL (file system and inode) whose path must still be the
//! checked one. What is left is a swap between that check and the system's own move: narrowed, not
//! closed.

use std::ffi::OsString;
use std::os::fd::{AsFd, AsRawFd};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use objc2_foundation::{NSFileManager, NSString, NSURL};

use crate::error::AppResult;
use crate::fs::guard::{refuse_kodare_dir, resolve_entry};
use crate::platform::trash_errors::not_moved;

/// The system finds the Trash itself. A link is trashed as the link itself.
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
    // From here on the item is named by its file system and inode, not by its path; the kernel's
    // path of it must still be the one checked above.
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

/// A trailing `/` aside: a folder's URL may carry one.
pub(crate) fn same_path(now: Option<&str>, checked: &str) -> bool {
    now.is_some_and(|p| p.trim_end_matches('/') == checked.trim_end_matches('/'))
}

/// The path the descriptor `fd` names now.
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

/// The home folder: where the Trash is.
pub fn data_home() -> Option<PathBuf> {
    kodare_core::xdg::home().filter(|p| p.parent().is_some())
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
