//! The user's runtime folder. macOS has no `$XDG_RUNTIME_DIR`; its equivalent is the per-user
//! temporary folder, which the system creates 0700 and cleans of old files. `kodare-statusline`
//! includes this file by path: std, libc and `kodare_core` only.

use std::ffi::OsString;
use std::path::PathBuf;

use crate::xdg::absolute_var;

/// `$XDG_RUNTIME_DIR` when absolute (set on purpose), else the per-user folder, else `$TMPDIR`;
/// never a relative value.
pub fn runtime_dir() -> Option<PathBuf> {
    absolute_var("XDG_RUNTIME_DIR")
        .or_else(user_temp_dir)
        .or_else(|| absolute_var("TMPDIR"))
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
