//! OS strings as bytes: Unix's own, and on Windows their WTF-8 form. Bytes from elsewhere (Git's
//! output, a file) become a path on Windows only when they are UTF-8, which Git for Windows writes;
//! otherwise lossily.

use std::borrow::Cow;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::ffi::{OsStrExt, OsStringExt};

pub fn bytes(s: &OsStr) -> &[u8] {
    #[cfg(unix)]
    let b = s.as_bytes();
    #[cfg(windows)]
    let b = s.as_encoded_bytes();
    b
}

/// Borrowed where it can be.
pub fn os_str(b: &[u8]) -> Cow<'_, OsStr> {
    #[cfg(unix)]
    let s = Cow::Borrowed(OsStr::from_bytes(b));
    #[cfg(windows)]
    let s = match std::str::from_utf8(b) {
        Ok(text) => Cow::Borrowed(OsStr::new(text)),
        Err(_) => Cow::Owned(OsString::from(String::from_utf8_lossy(b).into_owned())),
    };
    s
}

/// Borrowed where it can be.
pub fn path(b: &[u8]) -> Cow<'_, Path> {
    match os_str(b) {
        Cow::Borrowed(s) => Cow::Borrowed(Path::new(s)),
        Cow::Owned(s) => Cow::Owned(PathBuf::from(s)),
    }
}

pub fn os_string(b: Vec<u8>) -> OsString {
    #[cfg(unix)]
    let s = OsString::from_vec(b);
    #[cfg(windows)]
    let s = match String::from_utf8(b) {
        Ok(text) => OsString::from(text),
        Err(e) => OsString::from(String::from_utf8_lossy(e.as_bytes()).into_owned()),
    };
    s
}

/// [`from_pieces`], borrowed: `b` is one piece of [`bytes`] split before or after an ASCII byte.
pub fn piece(b: &[u8]) -> &OsStr {
    #[cfg(unix)]
    let s = OsStr::from_bytes(b);
    // SAFETY: the caller's piece is `as_encoded_bytes` split before or after ASCII, which the encoding allows.
    #[cfg(windows)]
    let s = unsafe { OsStr::from_encoded_bytes_unchecked(b) };
    s
}

/// Only for pieces of [`bytes`] split and joined before or after ASCII bytes or other UTF-8 text:
/// exact on every platform, never lossy.
pub fn from_pieces(b: Vec<u8>) -> OsString {
    #[cfg(unix)]
    let s = OsString::from_vec(b);
    // SAFETY: the caller's pieces are `as_encoded_bytes` split before or after non-empty UTF-8, which the encoding
    // allows, joined with UTF-8 between them (so no two surrogate halves meet).
    #[cfg(windows)]
    let s = unsafe { OsString::from_encoded_bytes_unchecked(b) };
    s
}
