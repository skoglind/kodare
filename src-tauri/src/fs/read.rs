//! `fs_read_file`, `fs_read_image`, `fs_stat` (AC-M3-07, REQ-DOC-10, REQ-DOC-13).
//!
//! Files are opened non-blocking and checked on the open handle, so a FIFO or device in a project can neither hang
//! a read nor be read, and the type cannot change between check and read.
//!
//! Text that is not UTF-8 is decoded and shown read-only with its encoding named (T-INV-63, DOC-08, DEC-000015
//! `encodings`, D-266): see [`decode_other`]. Kodare writes UTF-8 only, so such a file is never saved.
//!
//! Text over [`READ_MAX`] is shown by its head (T-INV-71, STAB-20, D-277): the first [`HEAD_MAX`] bytes, ending on a
//! whole line, read-only, with the file's size (`truncated`); only those bytes are read.

use std::fs::{File, Metadata};
use std::io::Read;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use kodare_core::platform::sys;
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::guard::{beneath_error, resolve_in_root, shown};
use crate::error::{AppError, AppResult};

const MIB: u64 = 1024 * 1024;
/// Text up to this size is editable (AC-M3-07: "5 MB"; MiB throughout, D-028).
pub const EDITABLE_MAX: u64 = 5 * MIB;
/// Text up to this size is shown whole, read-only; above it only its head is shown ([`HEAD_MAX`]).
pub const READ_MAX: u64 = 50 * MIB;
/// How much of a text file over [`READ_MAX`] is read and shown (T-INV-71, STAB-20).
pub const HEAD_MAX: u64 = 5 * MIB;
/// Images up to this size are displayed.
pub const IMAGE_MAX: u64 = 50 * MIB;
/// A NUL byte within this many leading bytes makes a file binary.
pub const BINARY_SNIFF: usize = 8 * 1024;

/// What a document was read as: the save model compares it before writing (ADR-0004).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Baseline {
    /// Nanoseconds since the epoch, as a decimal string (does not fit a JavaScript number).
    pub mtime_ns: String,
    pub size: u64,
    /// Lower-case hex SHA-256 of the content.
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileContent {
    #[serde(rename_all = "camelCase")]
    Text {
        text: String,
        /// False for text between [`EDITABLE_MAX`] and [`READ_MAX`], and for a decision protocol file: shown
        /// read-only.
        editable: bool,
        baseline: Baseline,
        /// The decision ID when the file is a protocol file in the AI workspace's `decisions/` (T-M6-08, F-M6-03):
        /// shown read-only with a way to its decision view. Absent otherwise.
        #[serde(skip_serializing_if = "Option::is_none")]
        decision: Option<String>,
        /// True when the user may not write the file (its mode bits; ACLs are not read, D-029): the tab asks once
        /// before the first change (T-INV-04, DOC-15, DEC-000015). Absent when writable.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        read_only: bool,
        /// The encoding the text was decoded from when the file is not UTF-8 (T-INV-63, DOC-08): then `editable` is
        /// false and the baseline is of the file's bytes. Absent for UTF-8.
        #[serde(skip_serializing_if = "Option::is_none")]
        encoding: Option<Encoding>,
        /// Set when the file is over [`READ_MAX`] and only its head is shown (T-INV-71, STAB-20): the file's size.
        /// Then `editable` is false and the baseline is of the head. Absent for a file shown whole.
        #[serde(skip_serializing_if = "Option::is_none")]
        truncated: Option<u64>,
    },
    /// Shown with `fs_read_image`.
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

/// A text encoding other than UTF-8 that a file was decoded from (T-INV-63, DOC-08, D-266).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Encoding {
    /// UTF-16, little-endian, by its byte-order mark `FF FE`.
    #[serde(rename = "utf-16le")]
    Utf16Le,
    /// UTF-16, big-endian, by its byte-order mark `FE FF`.
    #[serde(rename = "utf-16be")]
    Utf16Be,
    /// UTF-8 with invalid bytes, each invalid sequence shown as U+FFFD (saving would replace them).
    #[serde(rename = "utf-8-invalid")]
    Utf8Invalid,
    /// The single-byte fallback: Windows-1252, the superset of ISO-8859-1's printable characters.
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

/// The type of `rel` by extension when Documents shows it from its bytes (AC-M3-07): images, and PDF (REQ-DOC-23,
/// T-M4-14, shown with pdf.js). Read with `fs_read_image`, at most [`IMAGE_MAX`].
pub fn image_mime(rel: &Path) -> Option<&'static str> {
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

/// Reads `rel` of `root` for Documents.
pub fn read_file(root: &Path, rel: &Path) -> AppResult<FileContent> {
    read_file_as(root, rel, false)
}

/// The file `rel` of `root` read for Documents, marked as the decision protocol file it is when `protected` says so
/// (T-M6-08, F-M6-03): read-only, with its decision ID.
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
    // Protected: a protocol file of the folder, or anything in its archive (T-INV-50); its decision ID when it is
    // a protocol file.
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

/// Reads `rel` of `root` for Documents; with `as_text` an image type that is text (SVG) is read as text, for its
/// View / Edit modes and search hits (D-044).
pub fn read_file_as(root: &Path, rel: &Path, as_text: bool) -> AppResult<FileContent> {
    // A file rewritten in place while it is read would give a baseline that matches neither version
    // (F-T-M3-01-06): the read is repeated when size or mtime changed meanwhile.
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
            // It grew past the limit while read: read again, its head this time.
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
            // Read-only: Kodare writes UTF-8 only (DEC-000015 `encodings`).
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

/// How often a read is repeated while the file changes underneath.
const READ_ATTEMPTS: usize = 3;

/// The head of a text file over [`READ_MAX`] (T-INV-71, STAB-20, D-277): its first [`HEAD_MAX`] bytes, read-only,
/// decoded as a whole file would be (binary from the first [`BINARY_SNIFF`] bytes, another encoding named). Only those
/// bytes are read. A file appended to meanwhile (a log) is no reason to read again: the head is a snapshot, read again
/// when the watcher reports a change.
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

/// Cuts the head of a file (`bytes`) after its last line break when that is in its second half, else at the start of
/// a character it cuts in two: the shown text never ends inside a character. UTF-16 (by its byte-order mark) is cut
/// by its own units.
pub fn cut_to_whole_lines(bytes: &mut Vec<u8>) {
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
    // The last character's lead byte (at most three continuation bytes back) and the length it announces.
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
    /// UTF-8.
    Text(String),
    /// Text in another encoding (T-INV-63), decoded; `bytes` are the file's, for its baseline.
    Decoded {
        text: String,
        encoding: Encoding,
        bytes: Vec<u8>,
    },
    /// A NUL within the first [`BINARY_SNIFF`] bytes (without a UTF-16 byte-order mark), or neither UTF-8 nor text
    /// that [`decode_other`] recognizes.
    Binary,
    /// More than the limit.
    TooLarge,
}

/// The text of an open file, read at most to `max` bytes: "binary" is decided from the first [`BINARY_SNIFF`] bytes
/// before anything else is read, so a large binary file is not read in full. Shared by Documents and search, so a
/// search hit is always in a file Documents shows as text (F-M3-A-07).
pub fn bounded_text(file: &mut File, max: u64) -> std::io::Result<Bounded> {
    let mut bytes = Vec::new();
    file.take(BINARY_SNIFF as u64).read_to_end(&mut bytes)?;
    // UTF-16 text has NULs (the other byte of every ASCII character); its byte-order mark is never UTF-8.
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

/// Bytes that are not UTF-8, decoded when they are text (T-INV-63, DOC-08, D-266), else [`Bounded::Binary`]:
/// - a UTF-16 byte-order mark (`FF FE`, `FE FF`): UTF-16 of that order, without the mark; an even length, no
///   unpaired surrogate and no control character (as below);
/// - else, when no byte is a control character other than tab, line feed, vertical tab, form feed, carriage return
///   and escape (an ANSI log): UTF-8 with invalid bytes when it has more valid non-ASCII characters than invalid
///   sequences (a UTF-8 file with a stray Latin-1 byte), else Windows-1252 (ISO-8859-1 / -15 text reads the same but
///   for a few signs), whose five undefined bytes mean "binary".
///
/// UTF-16 without a byte-order mark and the multi-byte legacy encodings (Shift JIS, GB 18030, …) are not guessed.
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

/// `Some(big_endian)` when `bytes` start with a UTF-16 byte-order mark.
fn utf16_bom(bytes: &[u8]) -> Option<bool> {
    match bytes {
        [0xFF, 0xFE, ..] => Some(false),
        [0xFE, 0xFF, ..] => Some(true),
        _ => None,
    }
}

/// A control character that text does not hold (NUL among them): C0 but tab, LF, VT, FF, CR and ESC.
fn binary_control(c: u32) -> bool {
    c < 0x20 && !matches!(c, 0x09..=0x0D | 0x1B)
}

/// UTF-16 of the given byte order as text; `None` for an odd length, an unpaired surrogate or a control character.
fn decode_utf16(bytes: &[u8], big_endian: bool) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units = bytes.chunks_exact(2).map(|p| {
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

/// Whether `bytes` read as UTF-8 with a few invalid bytes: more valid non-ASCII characters than invalid sequences.
fn mostly_utf8(bytes: &[u8]) -> bool {
    let (mut valid, mut invalid) = (0usize, 0usize);
    for chunk in bytes.utf8_chunks() {
        valid += chunk.valid().chars().filter(|c| !c.is_ascii()).count();
        invalid += usize::from(!chunk.invalid().is_empty());
    }
    valid > invalid
}

/// Windows-1252's characters for 0x80..=0x9F (0: undefined); every other byte is the code point of its value.
const WINDOWS_1252_HIGH: [u16; 32] = [
    0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039,
    0x0152, 0, 0x017D, 0, 0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC,
    0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178,
];

/// `bytes` as Windows-1252; `None` when one is undefined there (0x81, 0x8D, 0x8F, 0x90, 0x9D).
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

/// The bytes of image `rel` (by extension, at most [`IMAGE_MAX`]).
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

/// Kind, size and modification time of `rel` (links resolved, inside the root only).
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

/// The baseline of `bytes` read from a file with metadata `meta`.
pub fn baseline_of(bytes: &[u8], meta: &Metadata) -> Baseline {
    let digest = Sha256::digest(bytes);
    Baseline {
        mtime_ns: mtime_ns(meta),
        size: bytes.len() as u64,
        sha256: digest.iter().map(|b| format!("{b:02x}")).collect(),
    }
}

#[cfg(unix)]
fn mtime_ns(meta: &Metadata) -> String {
    (i128::from(meta.mtime()) * 1_000_000_000 + i128::from(meta.mtime_nsec())).to_string()
}

/// Windows: the last write time (100 ns steps) in nanoseconds since the Unix epoch, negative before it.
#[cfg(windows)]
fn mtime_ns(meta: &Metadata) -> String {
    let ns = match meta.modified() {
        Ok(t) => match t.duration_since(std::time::UNIX_EPOCH) {
            Ok(d) => d.as_nanos() as i128,
            Err(e) => -(e.duration().as_nanos() as i128),
        },
        Err(_) => 0,
    };
    ns.to_string()
}

/// Opens `rel` (after the guard) without blocking and requires a regular file.
/// Whether this user may write a file with these metadata, from its mode bits as the kernel checks them (owner, then
/// group — the effective and supplementary groups —, then others; root always). ACLs and attributes are not read.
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

/// Whether this user may write a file with these metadata (Windows, TASK-000132): its read-only attribute. ACLs are
/// not read, as on Unix.
#[cfg(windows)]
pub fn may_write(meta: &Metadata) -> bool {
    !meta.permissions().readonly()
}

/// Whether `gid` is one of this process's supplementary groups.
#[cfg(unix)]
fn in_groups(gid: u32) -> bool {
    // SAFETY: a first call with size 0 returns the count; the buffer is sized to it.
    let n = unsafe { libc::getgroups(0, std::ptr::null_mut()) };
    if n <= 0 {
        return false;
    }
    let mut groups = vec![0 as libc::gid_t; n as usize];
    let got = unsafe { libc::getgroups(n, groups.as_mut_ptr()) };
    got > 0 && groups[..got as usize].contains(&gid)
}

fn open_regular(root: &Path, rel: &Path) -> AppResult<(File, Metadata)> {
    let path = resolve_in_root(root, rel)?;
    // Opened beneath the root (J16): a directory on the way swapped for a link since the check fails the open. The
    // path is canonical, so its last component is no link; O_NOFOLLOW keeps it so if it is swapped meanwhile.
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

/// A regular file's bytes, at most `max` (else `TooLarge`): opened through the guard without blocking (a FIFO swapped
/// in cannot hold the reader) and checked on the open descriptor. For readers outside this module, such as the page
/// protocol (F-M4-A-04).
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

/// Up to `max + 1` bytes, so a caller can tell that the file is larger than `max`; the file is handed back for a
/// second `fstat`.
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
