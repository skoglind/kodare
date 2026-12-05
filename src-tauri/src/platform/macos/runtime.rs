//! The user's runtime folder on macOS (TASK-000023, PLAT-13; the Linux reading is `platform/runtime.rs`). macOS has
//! no `$XDG_RUNTIME_DIR`: without one, Kodare's usage snapshot, the per-terminal hook files and the terminals' `bin`
//! folder would silently be off, and backups would go to `/tmp`. Its equivalent is the per-user temporary folder
//! (`confstr(_CS_DARWIN_USER_TEMP_DIR)`, `/var/folders/…/T/`), which the system creates 0700 for the user and cleans
//! of old files; a GUI app's `$TMPDIR` names the same folder.
//!
//! The variable still wins when it is set to an absolute path (a user who sets it on purpose); otherwise the per-user
//! folder, else `$TMPDIR` when absolute. Never a relative value. The callers keep their own checks that what they
//! create inside is private.
//!
//! std and libc only: `kodare-statusline` includes this file by path on macOS.

use std::ffi::OsString;
use std::path::PathBuf;

/// `$XDG_RUNTIME_DIR` when absolute, else the per-user temporary folder (see the module).
pub fn runtime_dir() -> Option<PathBuf> {
    runtime_dir_from(std::env::var_os("XDG_RUNTIME_DIR"))
        .or_else(user_temp_dir)
        .or_else(|| runtime_dir_from(std::env::var_os("TMPDIR")))
}

/// An absolute value of a variable; None when unset, empty or relative.
pub fn runtime_dir_from(value: Option<OsString>) -> Option<PathBuf> {
    value.map(PathBuf::from).filter(|p| p.is_absolute())
}

/// `confstr(_CS_DARWIN_USER_TEMP_DIR)`, without its trailing `/`.
fn user_temp_dir() -> Option<PathBuf> {
    let mut buf = vec![0u8; 1024];
    // SAFETY: `buf` is writable for its length; confstr writes at most that many bytes, NUL included.
    let n = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            buf.as_mut_ptr().cast(),
            buf.len(),
        )
    };
    if n == 0 || n > buf.len() {
        return None;
    }
    buf.truncate(n - 1);
    use std::os::unix::ffi::OsStringExt;
    let path = PathBuf::from(OsString::from_vec(buf));
    let path = path.components().collect::<PathBuf>();
    path.is_absolute().then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_absolute_value_counts_and_the_user_folder_is_private() {
        assert_eq!(
            runtime_dir_from(Some("/tmp/x".into())),
            Some(PathBuf::from("/tmp/x"))
        );
        assert_eq!(runtime_dir_from(None), None);
        assert_eq!(runtime_dir_from(Some("".into())), None);
        assert_eq!(runtime_dir_from(Some("rel".into())), None);
        let dir = user_temp_dir().expect("the per-user temporary folder");
        use std::os::unix::fs::MetadataExt;
        let meta = std::fs::metadata(&dir).unwrap();
        assert!(meta.is_dir());
        assert_eq!(meta.mode() & 0o077, 0, "{}", dir.display());
    }
}
