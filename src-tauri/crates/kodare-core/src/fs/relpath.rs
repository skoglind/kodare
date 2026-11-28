//! Wire form of a path relative to a project root (D-026).
//!
//! IPC strings are UTF-8, but Linux file names are bytes. A path travels as its components joined by `/` (`""` = the
//! root). A component that is valid UTF-8 travels as itself; any other travels as NUL + the lower-case hex of its bytes.
//! A real name never contains NUL, so the forms cannot be confused and every file stays reachable (AC-M3-02).
//! Because the encoding is per component, a directory's wire path is a prefix of its children's (`dir/` + child), so
//! the frontend can join a listed directory's path with a typed name and compare subtrees by prefix
//! (F-T-M3-01-02). The frontend shows the lossy `name` from the listing.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};

const BYTES_PREFIX: char = '\0';

/// The wire form of `rel` (relative; `.` components are dropped).
pub fn encode(rel: &Path) -> String {
    let mut out = String::new();
    for c in rel.components() {
        let name: &OsStr = match c {
            Component::Normal(n) => n,
            Component::ParentDir => OsStr::new(".."),
            _ => continue,
        };
        if !out.is_empty() {
            out.push('/');
        }
        match name.to_str() {
            Some(s) => out.push_str(s),
            None => {
                out.push(BYTES_PREFIX);
                for b in name.as_bytes() {
                    out.push_str(&format!("{b:02x}"));
                }
            }
        }
    }
    out
}

/// The path a wire string names. Rejects NUL except as a component's first character, and malformed hex
/// (`Invalid`); does not check where the path leads — that is [`crate::fs::guard`]'s job.
pub fn decode(wire: &str) -> AppResult<PathBuf> {
    let invalid = || AppError::Invalid("malformed path".into());
    let mut path = PathBuf::new();
    if wire.is_empty() {
        return Ok(path);
    }
    for component in wire.split('/') {
        match component.strip_prefix(BYTES_PREFIX) {
            Some(hex) => {
                let bytes = hex_bytes(hex).ok_or_else(invalid)?;
                // Only names that are not UTF-8 have this form (one wire form per name), and never `.` or `..`
                // (F-M3-S-05).
                if bytes.is_empty()
                    || bytes.contains(&0)
                    || bytes.contains(&b'/')
                    || std::str::from_utf8(&bytes).is_ok()
                {
                    return Err(invalid());
                }
                path.push(OsString::from_vec(bytes));
            }
            None if component.contains('\0') => return Err(invalid()),
            None => path.push(component),
        }
    }
    Ok(path)
}

/// Strict lower-case hex (the only form [`encode`] produces), so each name has exactly one wire form.
fn hex_bytes(hex: &str) -> Option<Vec<u8>> {
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let raw = hex.as_bytes();
    if raw.len() % 2 != 0 {
        return None;
    }
    raw.chunks(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?))
        .collect()
}
