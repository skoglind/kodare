//! The wire form of a path relative to a root. File names are bytes, IPC strings UTF-8: a component
//! that is not UTF-8 travels as NUL + the lower-case hex of its bytes, which no real name can look
//! like. Encoded per component, so a folder's wire path is a prefix of its children's.

use std::ffi::{OsStr, OsString};
use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};

const BYTES_PREFIX: char = '\0';

/// `.` components are dropped.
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
                out.push_str(&crate::hex::hex(&raw_name(name)));
            }
        }
    }
    out
}

/// `Invalid`: a NUL that does not begin a component, or malformed hex. Where the path leads is
/// [`crate::fs::guard`]'s to check.
pub fn decode(wire: &str) -> AppResult<PathBuf> {
    let invalid = || AppError::Invalid("not a path Kodare can use".into());
    let mut path = PathBuf::new();
    if wire.is_empty() {
        return Ok(path);
    }
    for component in wire.split('/') {
        match component.strip_prefix(BYTES_PREFIX) {
            Some(hex) => {
                let bytes = hex_bytes(hex).ok_or_else(invalid)?;
                // One wire form per name: only names that are not UTF-8 have this one, and never
                // `.` or `..`.
                path.push(name_from_raw(bytes).ok_or_else(invalid)?);
            }
            None if component.contains('\0') => return Err(invalid()),
            None => path.push(component),
        }
    }
    Ok(path)
}

/// On Windows its UTF-16 code units, little-endian: an unpaired surrogate is what makes such a
/// name.
fn raw_name(name: &OsStr) -> Vec<u8> {
    #[cfg(unix)]
    {
        std::os::unix::ffi::OsStrExt::as_bytes(name).to_vec()
    }
    #[cfg(windows)]
    {
        std::os::windows::ffi::OsStrExt::encode_wide(name)
            .flat_map(u16::to_le_bytes)
            .collect()
    }
}

/// None when [`raw_name`] gives no such bytes: empty, with a NUL or a separator, or Unicode.
fn name_from_raw(bytes: Vec<u8>) -> Option<OsString> {
    #[cfg(unix)]
    {
        if bytes.is_empty()
            || bytes.contains(&0)
            || bytes.contains(&b'/')
            || std::str::from_utf8(&bytes).is_ok()
        {
            return None;
        }
        Some(std::os::unix::ffi::OsStringExt::from_vec(bytes))
    }
    #[cfg(windows)]
    {
        if bytes.is_empty() || !bytes.len().is_multiple_of(2) {
            return None;
        }
        let units: Vec<u16> = bytes
            .as_chunks()
            .0
            .iter()
            .map(|b| u16::from_le_bytes(*b))
            .collect();
        if units
            .iter()
            .any(|&u| u == 0 || u == u16::from(b'/') || u == u16::from(b'\\'))
            || String::from_utf16(&units).is_ok()
        {
            return None;
        }
        Some(std::os::windows::ffi::OsStringExt::from_wide(&units))
    }
}

/// The only form [`encode`] produces, so each name has exactly one wire form.
fn hex_bytes(hex: &str) -> Option<Vec<u8>> {
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let raw = hex.as_bytes();
    if !raw.len().is_multiple_of(2) {
        return None;
    }
    raw.chunks(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?))
        .collect()
}
