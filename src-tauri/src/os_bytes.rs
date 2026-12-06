//! OS strings as bytes on every platform (TASK-000132): Unix's own bytes (`OsStrExt`), unchanged; on Windows their
//! WTF-8 form (`as_encoded_bytes`, UTF-8 for any valid Unicode). Bytes from elsewhere (Git's output, a file) become a
//! path on Windows when they are UTF-8; otherwise lossily (U+FFFD for what is not), which Git for Windows, writing
//! UTF-8 paths, never needs.

use std::borrow::Cow;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::ffi::{OsStrExt, OsStringExt};

/// The bytes of `s`.
pub fn bytes(s: &OsStr) -> &[u8] {
    #[cfg(unix)]
    let b = s.as_bytes();
    #[cfg(windows)]
    let b = s.as_encoded_bytes();
    b
}

/// The OS string of `b` (borrowed where it can be).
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

/// The path of `b` (borrowed where it can be).
pub fn path(b: &[u8]) -> Cow<'_, Path> {
    match os_str(b) {
        Cow::Borrowed(s) => Cow::Borrowed(Path::new(s)),
        Cow::Owned(s) => Cow::Owned(PathBuf::from(s)),
    }
}

/// The OS string of `b`, owned.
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

/// The OS string of `b` made of pieces of [`bytes`] of OS strings, split and joined only before or after ASCII
/// bytes or other UTF-8 text (a name with a suffix added): exact on every platform, never lossy.
pub fn from_pieces(b: Vec<u8>) -> OsString {
    #[cfg(unix)]
    let s = OsString::from_vec(b);
    // SAFETY: the caller's pieces are `as_encoded_bytes` split before or after non-empty UTF-8, which the encoding
    // allows, joined with UTF-8 between them (so no two surrogate halves meet).
    #[cfg(windows)]
    let s = unsafe { OsString::from_encoded_bytes_unchecked(b) };
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_bytes_go_both_ways() {
        let name = "dir/fil é.txt";
        assert_eq!(bytes(OsStr::new(name)), name.as_bytes());
        assert_eq!(os_str(name.as_bytes()), OsStr::new(name));
        assert_eq!(path(name.as_bytes()), Path::new(name));
        assert_eq!(os_string(name.as_bytes().to_vec()), OsString::from(name));
    }

    #[cfg(windows)]
    #[test]
    fn bytes_that_are_not_utf8_are_read_lossily_on_windows() {
        assert_eq!(os_str(b"a\xffb"), OsStr::new("a\u{fffd}b"));
        assert_eq!(os_string(b"a\xffb".to_vec()), OsString::from("a\u{fffd}b"));
    }
}
