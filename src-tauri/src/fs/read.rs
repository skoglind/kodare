//! `fs_read_file`, `fs_read_image`, `fs_stat` (AC-M3-07, REQ-DOC-10, REQ-DOC-13).
//!
//! Files are opened non-blocking and checked on the open handle, so a FIFO or device in a project can neither hang
//! a read nor be read, and the type cannot change between check and read.

use std::fs::{File, Metadata};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::guard::{beneath_error, resolve_in_root, shown};
use crate::error::{AppError, AppResult};

const MIB: u64 = 1024 * 1024;
/// Text up to this size is editable (AC-M3-07: "5 MB"; MiB throughout, D-028).
pub const EDITABLE_MAX: u64 = 5 * MIB;
/// Text up to this size is shown read-only; above it the file is `tooLarge`.
pub const READ_MAX: u64 = 50 * MIB;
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
    } = content
    else {
        return content;
    };
    let id = resolve_in_root(root, rel).ok().and_then(|path| {
        let (dir, name) = (path.parent()?, path.file_name()?);
        if !protected.is_protocol_in(dir, name) {
            return None;
        }
        let name = name.to_str()?;
        Some(name[..name.find('.')?].to_owned())
    });
    FileContent::Text {
        text,
        editable: editable && id.is_none(),
        baseline,
        decision: id.or(decision),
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
            return Ok(FileContent::TooLarge { size });
        }
        let found = bounded_text(&mut file, READ_MAX).map_err(|e| io(rel, e))?;
        let after = file.metadata().map_err(|e| io(rel, e))?;
        let stable = after.len() == meta.len() && mtime_ns(&after) == mtime_ns(&meta);
        match found {
            Bounded::TooLarge => {
                return Ok(FileContent::TooLarge {
                    size: after.len().max(READ_MAX + 1),
                })
            }
            Bounded::Binary if stable => return Ok(FileContent::Binary { size: after.len() }),
            Bounded::Text(text) if stable && after.len() == text.len() as u64 => {
                let baseline = baseline_of(text.as_bytes(), &meta);
                return Ok(FileContent::Text {
                    editable: text.len() as u64 <= EDITABLE_MAX,
                    text,
                    baseline,
                    decision: None,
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

/// What [`bounded_text`] found.
#[derive(Debug, PartialEq, Eq)]
pub enum Bounded {
    Text(String),
    /// A NUL within the first [`BINARY_SNIFF`] bytes, or not UTF-8.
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
    if bytes.contains(&0) {
        return Ok(Bounded::Binary);
    }
    let rest = (max + 1).saturating_sub(bytes.len() as u64);
    file.take(rest).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Ok(Bounded::TooLarge);
    }
    Ok(String::from_utf8(bytes).map_or(Bounded::Binary, Bounded::Text))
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
    let meta = super::beneath::open_file(root, &path, libc::O_PATH)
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

fn mtime_ns(meta: &Metadata) -> String {
    (i128::from(meta.mtime()) * 1_000_000_000 + i128::from(meta.mtime_nsec())).to_string()
}

/// Opens `rel` (after the guard) without blocking and requires a regular file.
fn open_regular(root: &Path, rel: &Path) -> AppResult<(File, Metadata)> {
    let path = resolve_in_root(root, rel)?;
    // Opened beneath the root (J16): a directory on the way swapped for a link since the check fails the open. The
    // path is canonical, so its last component is no link; O_NOFOLLOW keeps it so if it is swapped meanwhile.
    let file = super::beneath::open_file(
        root,
        &path,
        libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOFOLLOW,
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

fn io(rel: &Path, e: std::io::Error) -> AppError {
    match e.kind() {
        std::io::ErrorKind::NotFound => AppError::NotFound(shown(rel)),
        _ => AppError::Io(format!("{}: {e}", shown(rel))),
    }
}
