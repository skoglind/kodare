//! Reading files for Documents. They are opened non-blocking and checked on the open handle, so a
//! FIFO or device can neither hang a read nor be read. Text that is not UTF-8 is decoded and shown
//! read-only with its encoding named, since Kodare writes UTF-8 only.

use std::fs::{File, Metadata};
use std::io::Read;
use std::path::Path;

use kodare_core::hex::sha256_hex;
use kodare_core::platform::sys;
use serde::Serialize;

use super::guard::{beneath_error, resolve_in_root, shown};
use crate::error::{AppError, AppResult};

const MIB: u64 = 1024 * 1024;
/// Text up to this size is editable.
pub const EDITABLE_MAX: u64 = 5 * MIB;
/// Text up to this size is shown whole, read-only; above it only its head.
pub const READ_MAX: u64 = 50 * MIB;
/// How much of a text over [`READ_MAX`] is read and shown.
pub const HEAD_MAX: u64 = 5 * MIB;
const IMAGE_MAX: u64 = 50 * MIB;
/// A NUL within this many leading bytes makes a file binary.
const BINARY_SNIFF: usize = 8 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Baseline {
    /// Nanoseconds since the epoch as a decimal string: too large for a JavaScript number.
    pub mtime_ns: String,
    pub size: u64,
    /// Lower-case hex, of the content.
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileContent {
    #[serde(rename_all = "camelCase")]
    Text {
        text: String,
        /// False for text over [`EDITABLE_MAX`], a decoded text and a decision protocol file.
        editable: bool,
        baseline: Baseline,
        /// The decision ID of a protocol file in the AI workspace's `decisions/`.
        #[serde(skip_serializing_if = "Option::is_none")]
        decision: Option<String>,
        /// The user may not write the file by its mode bits (ACLs are not read): the tab asks once
        /// before the first change.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        read_only: bool,
        /// Set when the file is not UTF-8; the baseline is then of the file's bytes.
        #[serde(skip_serializing_if = "Option::is_none")]
        encoding: Option<Encoding>,
        /// The file's size when only its head is shown; the baseline is then of the head.
        #[serde(skip_serializing_if = "Option::is_none")]
        truncated: Option<u64>,
    },
    Image {
        mime: String,
        size: u64,
    },
    TooLarge {
        size: u64,
    },
    Binary {
        size: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Encoding {
    /// By its byte-order mark `FF FE`.
    #[serde(rename = "utf-16le")]
    Utf16Le,
    /// By its byte-order mark `FE FF`.
    #[serde(rename = "utf-16be")]
    Utf16Be,
    /// Each invalid sequence is shown as U+FFFD, which saving would write.
    #[serde(rename = "utf-8-invalid")]
    Utf8Invalid,
    /// The fallback; a superset of ISO-8859-1's printable characters.
    #[serde(rename = "windows-1252")]
    Windows1252,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub kind: super::list::EntryKind,
    pub size: u64,
    pub mtime_ns: String,
}

/// Of the types Documents shows from their bytes, by extension.
fn image_mime(rel: &Path) -> Option<&'static str> {
    let ext = rel.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        _ => return None,
    })
}

pub fn read_file(root: &Path, rel: &Path) -> AppResult<FileContent> {
    read_file_as(root, rel, false)
}

/// With the hash the caller already holds, an unchanged text is returned empty, and must not be
/// shown.
pub fn without_known_text(content: FileContent, known: Option<&str>) -> FileContent {
    match content {
        FileContent::Text {
            baseline,
            editable,
            decision,
            read_only,
            encoding,
            truncated,
            ..
        } if known == Some(baseline.sha256.as_str()) => FileContent::Text {
            text: String::new(),
            editable,
            baseline,
            decision,
            read_only,
            encoding,
            truncated,
        },
        other => other,
    }
}

/// Makes a decision protocol file read-only, with its decision ID.
pub fn mark_protocol(
    content: FileContent,
    root: &Path,
    rel: &Path,
    protected: &kodare_core::decisions::protect::Protected,
) -> FileContent {
    let FileContent::Text {
        text,
        editable,
        baseline,
        decision,
        read_only,
        encoding,
        truncated,
    } = content
    else {
        return content;
    };
    // Anything in the folder's archive is protected too, but only a protocol file has an ID.
    let marked = resolve_in_root(root, rel).ok().and_then(|path| {
        let (dir, name) = (path.parent()?, path.file_name()?);
        if !protected.is_protocol_in(dir, name) {
            return None;
        }
        Some(name.to_str().and_then(
            |n| match kodare_core::decisions::model::FileName::parse(n) {
                kodare_core::decisions::model::FileName::Protocol { id, .. } => Some(id),
                _ => None,
            },
        ))
    });
    FileContent::Text {
        text,
        editable: editable && marked.is_none(),
        baseline,
        decision: marked.flatten().or(decision),
        read_only,
        encoding,
        truncated,
    }
}

/// `as_text`: an image type that is text (SVG) is read as text.
pub fn read_file_as(root: &Path, rel: &Path, as_text: bool) -> AppResult<FileContent> {
    // Rewritten in place meanwhile, the baseline would match neither version: read again.
    for _ in 0..READ_ATTEMPTS {
        let (mut file, meta) = open_regular(root, rel)?;
        let size = meta.len();
        if let Some(mime) = image_mime(rel).filter(|m| !(as_text && *m == "image/svg+xml")) {
            return Ok(if size > IMAGE_MAX {
                FileContent::TooLarge { size }
            } else {
                FileContent::Image {
                    mime: mime.into(),
                    size,
                }
            });
        }
        if size > READ_MAX {
            return head_of(&mut file, &meta).map_err(|e| io(rel, e));
        }
        let found = bounded_text(&mut file, READ_MAX).map_err(|e| io(rel, e))?;
        let after = file.metadata().map_err(|e| io(rel, e))?;
        let stable = after.len() == meta.len() && mtime_ns(&after) == mtime_ns(&meta);
        match found {
            // Grew past the limit meanwhile: read again, its head this time.
            Bounded::TooLarge => continue,
            Bounded::Binary if stable => return Ok(FileContent::Binary { size: after.len() }),
            Bounded::Text(text) if stable && after.len() == text.len() as u64 => {
                let baseline = baseline_of(text.as_bytes(), &meta);
                return Ok(FileContent::Text {
                    editable: text.len() as u64 <= EDITABLE_MAX,
                    text,
                    baseline,
                    decision: None,
                    read_only: !may_write(&meta),
                    encoding: None,
                    truncated: None,
                });
            }
            // Kodare writes UTF-8 only.
            Bounded::Decoded {
                text,
                encoding,
                bytes,
            } if stable && after.len() == bytes.len() as u64 => {
                return Ok(FileContent::Text {
                    text,
                    editable: false,
                    baseline: baseline_of(&bytes, &meta),
                    decision: None,
                    read_only: !may_write(&meta),
                    encoding: Some(encoding),
                    truncated: None,
                });
            }
            _ => continue,
        }
    }
    Err(AppError::Unavailable(format!(
        "{} keeps changing; try again",
        shown(rel)
    )))
}

/// While the file changes underneath.
const READ_ATTEMPTS: usize = 3;

/// A file appended to meanwhile (a log) is no reason to read again: the head is a snapshot.
fn head_of(file: &mut File, meta: &Metadata) -> std::io::Result<FileContent> {
    let mut bytes = Vec::new();
    file.take(HEAD_MAX).read_to_end(&mut bytes)?;
    let sniffed = &bytes[..bytes.len().min(BINARY_SNIFF)];
    if utf16_bom(&bytes).is_none() && sniffed.contains(&0) {
        return Ok(FileContent::Binary { size: meta.len() });
    }
    cut_to_whole_lines(&mut bytes);
    let (text, encoding, bytes) = match String::from_utf8(bytes) {
        Ok(text) => (text, None, None),
        Err(e) => match decode_other(e.into_bytes()) {
            Bounded::Decoded {
                text,
                encoding,
                bytes,
            } => (text, Some(encoding), Some(bytes)),
            _ => return Ok(FileContent::Binary { size: meta.len() }),
        },
    };
    let baseline = baseline_of(bytes.as_deref().unwrap_or(text.as_bytes()), meta);
    Ok(FileContent::Text {
        text,
        editable: false,
        baseline,
        decision: None,
        read_only: !may_write(meta),
        encoding,
        truncated: Some(meta.len()),
    })
}

/// After the last line break when that is in the second half, else at the start of a character cut
/// in two. UTF-16 is cut by its own units.
fn cut_to_whole_lines(bytes: &mut Vec<u8>) {
    let half = bytes.len() / 2;
    if let Some(big_endian) = utf16_bom(bytes) {
        bytes.truncate(bytes.len() & !1);
        let unit = |i: usize| {
            let p = [bytes[i], bytes[i + 1]];
            if big_endian {
                u16::from_be_bytes(p)
            } else {
                u16::from_le_bytes(p)
            }
        };
        let line_end = (2..bytes.len())
            .step_by(2)
            .rev()
            .find(|&i| unit(i) == 0x0A)
            .filter(|&i| i >= half);
        match line_end {
            Some(i) => bytes.truncate(i + 2),
            // A high surrogate whose low half was cut off.
            None if bytes.len() >= 4 && (0xD800..0xDC00).contains(&unit(bytes.len() - 2)) => {
                bytes.truncate(bytes.len() - 2);
            }
            None => {}
        }
        return;
    }
    if let Some(i) = bytes
        .iter()
        .rposition(|b| *b == b'\n')
        .filter(|&i| i >= half)
    {
        bytes.truncate(i + 1);
        return;
    }
    // The last character's lead byte, at most three continuation bytes back, and the length it
    // announces.
    let len = bytes.len();
    let Some(lead) = (len.saturating_sub(4)..len)
        .rev()
        .find(|&i| bytes[i] & 0xC0 != 0x80)
    else {
        return;
    };
    let wanted = match bytes[lead] {
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF7 => 4,
        _ => 1,
    };
    if lead + wanted > len {
        bytes.truncate(lead);
    }
}

/// What [`bounded_text`] found.
#[derive(Debug, PartialEq, Eq)]
pub enum Bounded {
    Text(String),
    /// `bytes` are the file's, for its baseline.
    Decoded {
        text: String,
        encoding: Encoding,
        bytes: Vec<u8>,
    },
    /// A NUL within the first [`BINARY_SNIFF`] bytes, or nothing [`decode_other`] recognizes.
    Binary,
    TooLarge,
}

/// At most `max` bytes, and only the first [`BINARY_SNIFF`] of a binary file. Shared by Documents
/// and search, so a hit is always in a file Documents shows as text.
pub fn bounded_text(file: &mut File, max: u64) -> std::io::Result<Bounded> {
    let mut bytes = Vec::new();
    file.take(BINARY_SNIFF as u64).read_to_end(&mut bytes)?;
    // UTF-16 text has NULs; its byte-order mark is never UTF-8.
    if utf16_bom(&bytes).is_none() && bytes.contains(&0) {
        return Ok(Bounded::Binary);
    }
    let rest = (max + 1).saturating_sub(bytes.len() as u64);
    file.take(rest).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Ok(Bounded::TooLarge);
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) => Bounded::Text(text),
        Err(e) => decode_other(e.into_bytes()),
    })
}

/// Text that is not UTF-8, else [`Bounded::Binary`]:
/// - with a UTF-16 byte-order mark: UTF-16, without the mark;
/// - else UTF-8 with invalid bytes when it has more valid non-ASCII characters than invalid
///   sequences (a stray Latin-1 byte), else Windows-1252.
///
/// A control character text does not hold makes it binary. UTF-16 without a mark and the
/// multi-byte legacy encodings are not guessed.
pub fn decode_other(bytes: Vec<u8>) -> Bounded {
    let decoded = if let Some(big_endian) = utf16_bom(&bytes) {
        let encoding = if big_endian {
            Encoding::Utf16Be
        } else {
            Encoding::Utf16Le
        };
        decode_utf16(&bytes[2..], big_endian).map(|text| (text, encoding))
    } else if bytes.iter().any(|&b| binary_control(u32::from(b))) {
        None
    } else if mostly_utf8(&bytes) {
        Some((
            String::from_utf8_lossy(&bytes).into_owned(),
            Encoding::Utf8Invalid,
        ))
    } else {
        decode_windows_1252(&bytes).map(|text| (text, Encoding::Windows1252))
    };
    match decoded {
        Some((text, encoding)) => Bounded::Decoded {
            text,
            encoding,
            bytes,
        },
        None => Bounded::Binary,
    }
}

/// `Some(big_endian)` for a UTF-16 byte-order mark.
fn utf16_bom(bytes: &[u8]) -> Option<bool> {
    match bytes {
        [0xFF, 0xFE, ..] => Some(false),
        [0xFE, 0xFF, ..] => Some(true),
        _ => None,
    }
}

/// C0 but tab, LF, VT, FF, CR and ESC (an ANSI log).
fn binary_control(c: u32) -> bool {
    c < 0x20 && !matches!(c, 0x09..=0x0D | 0x1B)
}

/// `None`: an odd length, an unpaired surrogate or a control character.
fn decode_utf16(bytes: &[u8], big_endian: bool) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units = bytes.as_chunks::<2>().0.iter().map(|p| {
        if big_endian {
            u16::from_be_bytes([p[0], p[1]])
        } else {
            u16::from_le_bytes([p[0], p[1]])
        }
    });
    let text = char::decode_utf16(units)
        .collect::<Result<String, _>>()
        .ok()?;
    (!text.chars().any(|c| binary_control(u32::from(c)))).then_some(text)
}

/// More valid non-ASCII characters than invalid sequences.
fn mostly_utf8(bytes: &[u8]) -> bool {
    let (mut valid, mut invalid) = (0usize, 0usize);
    for chunk in bytes.utf8_chunks() {
        valid += chunk.valid().chars().filter(|c| !c.is_ascii()).count();
        invalid += usize::from(!chunk.invalid().is_empty());
    }
    valid > invalid
}

/// For 0x80..=0x9F (0: undefined); every other byte is its own code point.
const WINDOWS_1252_HIGH: [u16; 32] = [
    0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039,
    0x0152, 0, 0x017D, 0, 0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC,
    0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178,
];

/// `None`: a byte undefined there (0x81, 0x8D, 0x8F, 0x90, 0x9D).
pub fn decode_windows_1252(bytes: &[u8]) -> Option<String> {
    bytes
        .iter()
        .map(|&b| match b {
            0x80..=0x9F => match WINDOWS_1252_HIGH[usize::from(b - 0x80)] {
                0 => None,
                c => char::from_u32(u32::from(c)),
            },
            _ => Some(char::from(b)),
        })
        .collect()
}

pub fn read_image(root: &Path, rel: &Path) -> AppResult<Vec<u8>> {
    if image_mime(rel).is_none() {
        return Err(AppError::Invalid(format!("{} is not an image", shown(rel))));
    }
    let (file, meta) = open_regular(root, rel)?;
    if meta.len() > IMAGE_MAX {
        return Err(AppError::TooLarge(format!("{} is too large", shown(rel))));
    }
    let (bytes, _) = read_at_most(file, IMAGE_MAX, rel)?;
    if bytes.len() as u64 > IMAGE_MAX {
        return Err(AppError::TooLarge(format!("{} is too large", shown(rel))));
    }
    Ok(bytes)
}

/// Links resolved, inside the root only.
pub fn stat(root: &Path, rel: &Path) -> AppResult<FileStat> {
    let path = resolve_in_root(root, rel)?;
    let meta = super::beneath::open_file(root, &path, super::beneath::O_PATH)
        .and_then(|f| f.metadata())
        .map_err(|e| beneath_error(rel, e))?;
    let t = meta.file_type();
    Ok(FileStat {
        kind: if t.is_dir() {
            super::list::EntryKind::Dir
        } else if t.is_file() {
            super::list::EntryKind::File
        } else {
            super::list::EntryKind::Other
        },
        size: meta.len(),
        mtime_ns: mtime_ns(&meta),
    })
}

pub fn baseline_of(bytes: &[u8], meta: &Metadata) -> Baseline {
    Baseline {
        mtime_ns: mtime_ns(meta),
        size: bytes.len() as u64,
        sha256: sha256_hex(bytes),
    }
}

fn mtime_ns(meta: &Metadata) -> String {
    meta.modified()
        .map_or(0, kodare_core::time::nanos)
        .to_string()
}

/// From the mode bits as the kernel checks them; ACLs and attributes are not read.
#[cfg(unix)]
pub fn may_write(meta: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: geteuid / getegid have no preconditions.
    let (uid, gid) = unsafe { (libc::geteuid(), libc::getegid()) };
    if uid == 0 {
        return true;
    }
    let mode = meta.mode();
    if meta.uid() == uid {
        return mode & 0o200 != 0;
    }
    if meta.gid() == gid || in_groups(meta.gid()) {
        return mode & 0o020 != 0;
    }
    mode & 0o002 != 0
}

/// The read-only attribute; ACLs are not read, as on Unix.
#[cfg(windows)]
pub fn may_write(meta: &Metadata) -> bool {
    !meta.permissions().readonly()
}

/// Supplementary groups only.
#[cfg(unix)]
fn in_groups(gid: u32) -> bool {
    // SAFETY: a first call with size 0 returns the count; the buffer is sized to it.
    let n = unsafe { libc::getgroups(0, std::ptr::null_mut()) };
    if n <= 0 {
        return false;
    }
    let mut groups = vec![0 as libc::gid_t; n as usize];
    // SAFETY: `groups` has room for the `n` it is told of.
    let got = unsafe { libc::getgroups(n, groups.as_mut_ptr()) };
    got > 0 && groups[..got as usize].contains(&gid)
}

fn open_regular(root: &Path, rel: &Path) -> AppResult<(File, Metadata)> {
    let path = resolve_in_root(root, rel)?;
    // The path is canonical, so its last component is no link; O_NOFOLLOW keeps it so if it is
    // swapped meanwhile.
    let file = super::beneath::open_file(
        root,
        &path,
        sys::O_RDONLY | sys::O_NONBLOCK | sys::O_NOFOLLOW,
    )
    .map_err(|e| beneath_error(rel, e))?;
    let meta = file.metadata().map_err(|e| io(rel, e))?;
    if meta.is_dir() {
        return Err(AppError::Invalid(format!("{} is a directory", shown(rel))));
    }
    if !meta.is_file() {
        return Err(AppError::Invalid(format!(
            "{} is not a regular file",
            shown(rel)
        )));
    }
    Ok((file, meta))
}

/// `TooLarge` over `max`. Opened through the guard without blocking and checked on the open
/// descriptor.
pub fn read_regular(root: &Path, rel: &Path, max: u64) -> AppResult<Vec<u8>> {
    let (file, meta) = open_regular(root, rel)?;
    if meta.len() > max {
        return Err(AppError::TooLarge(shown(rel)));
    }
    let (bytes, _) = read_at_most(file, max, rel)?;
    if bytes.len() as u64 > max {
        return Err(AppError::TooLarge(shown(rel)));
    }
    Ok(bytes)
}

/// Up to `max + 1` bytes, so the caller can tell that the file is larger; the file is handed back
/// for a second `fstat`.
fn read_at_most(file: File, max: u64, rel: &Path) -> AppResult<(Vec<u8>, File)> {
    let mut bytes = Vec::new();
    let mut limited = file.take(max + 1);
    limited.read_to_end(&mut bytes).map_err(|e| io(rel, e))?;
    Ok((bytes, limited.into_inner()))
}

pub(crate) fn io(rel: &Path, e: std::io::Error) -> AppError {
    match e.kind() {
        std::io::ErrorKind::NotFound => AppError::NotFound(shown(rel)),
        _ => AppError::Io(format!("{}: {e}", shown(rel))),
    }
}
