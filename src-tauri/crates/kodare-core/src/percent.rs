//! Percent-encoding, and between a path and its `file://` URI.

use std::path::{Path, PathBuf};

/// Every byte outside `A-Za-z0-9-_.~/` as `%XX`, except where `keep(index, byte)`.
pub fn encode(bytes: &[u8], keep: impl Fn(usize, u8) -> bool) -> String {
    let mut out = String::with_capacity(bytes.len());
    for (i, &b) in bytes.iter().enumerate() {
        if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) || keep(i, b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn hex(b: u8) -> Option<u8> {
    (b as char).to_digit(16).map(|d| d as u8)
}

/// None for an escape that is not `%` and two hex digits.
pub fn decode(s: &str) -> Option<Vec<u8>> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            out.push(hex(*b.get(i + 1)?)? << 4 | hex(*b.get(i + 2)?)?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    Some(out)
}

/// None when the bytes are not UTF-8.
pub fn decode_string(s: &str) -> Option<String> {
    String::from_utf8(decode(s)?).ok()
}

/// A broken escape stays as it is; invalid UTF-8 is replaced.
pub fn decode_lenient(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if let Some(v) = b
                .get(i + 1)
                .zip(b.get(i + 2))
                .and_then(|(&h, &l)| Some(hex(h)? << 4 | hex(l)?))
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Of an absolute path. On Windows `C:\a b` is `file:///C:/a%20b`, `\\server\share` is
/// `file://server/share`.
pub fn file_uri(path: &Path) -> String {
    #[cfg(unix)]
    let (mut uri, text) = (
        String::from("file://"),
        crate::platform::os::bytes::bytes(path.as_os_str()).to_vec(),
    );
    #[cfg(windows)]
    let (mut uri, text) = {
        let text = path.to_string_lossy().replace('\\', "/");
        match text.strip_prefix("//") {
            Some(unc) => (String::from("file://"), unc.as_bytes().to_vec()),
            None => (String::from("file:///"), text.into_bytes()),
        }
    };
    uri.push_str(&encode(&text, |i, b| cfg!(windows) && i == 1 && b == b':'));
    uri
}

/// The inverse of [`file_uri`]; None for any other URI or a path that is not absolute.
#[cfg(unix)]
pub fn uri_path(uri: &str) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let out = decode(uri.strip_prefix("file://")?)?;
    let path = PathBuf::from(std::ffi::OsString::from_vec(out));
    path.is_absolute().then_some(path)
}

/// The inverse of [`file_uri`]; None for any other URI or a path that is not absolute.
#[cfg(windows)]
pub fn uri_path(uri: &str) -> Option<PathBuf> {
    let out = decode(uri.strip_prefix("file://")?)?;
    let path = PathBuf::from(windows_path_text(&String::from_utf8(out).ok()?));
    path.is_absolute().then_some(path)
}

/// Of what follows `file://`, decoded: a drive (`/C:/a`, `C:\a`), a share with four slashes
/// (`//server/share`), or one whose server is the URI's host (`server/share`). Plain text, so that
/// it is tested on every OS.
pub fn windows_path_text(rest: &str) -> String {
    let text = rest.replace('/', "\\");
    let drive =
        |t: &str| matches!(t.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic());
    match text.strip_prefix('\\') {
        Some(t) if drive(t) => t.to_owned(),
        None if !drive(&text) && text.contains('\\') => format!(r"\\{text}"),
        _ => text,
    }
}
