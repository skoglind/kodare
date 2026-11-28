//! The one way a file comes into being in `decisions/` (T-M6-03, REQ-DEC-07, AC-M6-07, ADR-0009): created
//! exclusively, complete, and never in place of anything.
//!
//! [`create_exclusive`] writes the bytes to a temporary file in the same folder (`O_CREAT | O_EXCL | O_NOFOLLOW`,
//! named `.<name>.tmp-<random>`), sets mode 0644, `fsync`s it, then gives it its name with `linkat` — which fails with
//! `EEXIST` when anything is at the name (a file, a folder, a link, also a dangling one) — removes the temporary name
//! and `fsync`s the folder. A reader therefore sees the name only once the file is complete, and two creators of one
//! name cannot both succeed: exactly one `linkat` wins. On any failure the temporary file is removed and nothing is
//! at the name that was not there before.
//!
//! Every step is an `*at` call on the folder's descriptor, which the caller opened beneath its root (`fs::beneath`,
//! REQ-SEC-01/02, J16): a folder swapped for a link after it was opened cannot redirect the write. A file system
//! without hard links (`EPERM` / `EOPNOTSUPP` / `ENOSYS` from `linkat`, some FUSE mounts) is a clear error and
//! nothing is written: there is no fallback (`rename` would replace, and `renameat2(RENAME_NOREPLACE)` is missing on
//! exactly those file systems).

use std::ffi::{OsStr, OsString};
use std::io::{self, Write};
use std::os::fd::{AsFd, BorrowedFd};
use std::os::unix::ffi::OsStrExt;

use crate::fs::beneath;

/// The mode of every file created here (set explicitly, whatever the umask).
pub const FILE_MODE: libc::mode_t = 0o644;
/// The temporary name's marker between the final name and the random part.
const TEMP_MARK: &str = ".tmp-";
/// The longest final name taken (the temporary name adds 38 bytes; `NAME_MAX` is 255).
const MAX_NAME: usize = 200;
/// Temporary names tried when one is taken (random 128 bits: practically never more than one).
const TEMP_TRIES: u32 = 4;

/// Why [`create_exclusive`] created nothing.
#[derive(Debug, thiserror::Error)]
pub enum CreateError {
    /// Not one plain name (empty, `.`, `..`, a `/`, a NUL, a leading `.`, or too long).
    #[error("\"{0}\" is not a usable file name")]
    InvalidName(String),
    /// Something is at the name already (a file, a folder or a link): it is left as it is.
    #[error("{0} already exists; nothing was written")]
    Exists(String),
    /// The folder's file system cannot make hard links, so the file cannot be created without risking a replace.
    #[error(
        "{0} was not written: the file system of its folder does not support hard links ({1}), which Kodare needs to \
         create a file without ever replacing one"
    )]
    NoHardLinks(String, io::Error),
    #[error("{0} could not be written: {1}")]
    Io(String, io::Error),
}

impl CreateError {
    /// The OS error behind it, when there is one.
    pub fn raw_os_error(&self) -> Option<i32> {
        match self {
            CreateError::NoHardLinks(_, e) | CreateError::Io(_, e) => e.raw_os_error(),
            CreateError::Exists(_) => Some(libc::EEXIST),
            CreateError::InvalidName(_) => None,
        }
    }
}

/// Whether `name` is one plain name a file can be created under (and no temporary name of this module).
fn plain(name: &OsStr) -> bool {
    let b = name.as_bytes();
    !b.is_empty() && b.len() <= MAX_NAME && b[0] != b'.' && !b.contains(&b'/') && !b.contains(&0)
}

/// Whether `name` is one of this module's temporary names (`.<name>.tmp-<32 hex digits>`): a reader listing the
/// folder skips it (it is either about to be removed or left by a crash, never a protocol file).
pub fn is_temp_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix('.') else {
        return false;
    };
    let Some(at) = rest.rfind(TEMP_MARK) else {
        return false;
    };
    let rand = &rest[at + TEMP_MARK.len()..];
    at > 0 && rand.len() == 32 && rand.bytes().all(|c| c.is_ascii_hexdigit())
}

fn temp_name(name: &OsStr) -> OsString {
    let mut t = OsString::from(".");
    t.push(name);
    t.push(TEMP_MARK);
    t.push(uuid::Uuid::new_v4().simple().to_string());
    t
}

/// The error of a failed `linkat`.
fn link_error(shown: String, e: io::Error) -> CreateError {
    match e.raw_os_error() {
        Some(libc::EEXIST) => CreateError::Exists(shown),
        Some(libc::EPERM | libc::EOPNOTSUPP | libc::ENOSYS) => CreateError::NoHardLinks(shown, e),
        _ => CreateError::Io(shown, e),
    }
}

/// Creates `name` in the folder `dir` (a descriptor opened beneath its root, `O_PATH` is enough) with exactly
/// `bytes`, never replacing anything (see the module documentation). Ok means the file is there, complete, with mode
/// 0644 and `fsync`ed; the folder's `fsync` after it is best effort (some FUSE file systems refuse it; the file is
/// created either way, so it is not reported as a failed create).
pub fn create_exclusive(dir: BorrowedFd, name: &OsStr, bytes: &[u8]) -> Result<(), CreateError> {
    let shown = name.to_string_lossy().into_owned();
    if !plain(name) {
        return Err(CreateError::InvalidName(shown));
    }
    // Taken already: say so before writing anything (`linkat` checks again, atomically).
    match beneath::lstat_at(dir, name) {
        Ok(_) => return Err(CreateError::Exists(shown)),
        Err(e) if e.raw_os_error() == Some(libc::ENOENT) => {}
        Err(e) => return Err(CreateError::Io(shown, e)),
    }
    let mut tries = 0;
    let (temp, mut file) = loop {
        let temp = temp_name(name);
        match beneath::create_new(dir, &temp, libc::O_WRONLY, 0o600) {
            Ok(file) => break (temp, file),
            Err(e) if e.raw_os_error() == Some(libc::EEXIST) && tries + 1 < TEMP_TRIES => {
                tries += 1
            }
            Err(e) => return Err(CreateError::Io(shown, e)),
        }
    };
    let written = (|| {
        file.write_all(bytes)?;
        beneath::fchmod(file.as_fd(), FILE_MODE)?;
        file.sync_all()
    })();
    drop(file);
    let linked = match written {
        Ok(()) => beneath::link_at(dir, &temp, dir, name).map_err(|e| link_error(shown, e)),
        Err(e) => Err(CreateError::Io(shown, e)),
    };
    // The temporary name goes in every case; after a successful link the file keeps its final name. A failure to
    // remove it leaves a second name of the complete file, which readers skip (`is_temp_name`).
    let _ = beneath::unlink_at(dir, &temp);
    linked?;
    let _ = beneath::sync_dir(dir);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_errors_are_told_apart() {
        let of = |code| link_error("f".into(), io::Error::from_raw_os_error(code));
        assert!(matches!(of(libc::EEXIST), CreateError::Exists(_)));
        for code in [libc::EPERM, libc::EOPNOTSUPP, libc::ENOSYS] {
            let e = of(code);
            assert!(matches!(e, CreateError::NoHardLinks(..)), "{code}");
            assert!(e.to_string().contains("hard links"), "{e}");
        }
        assert!(matches!(of(libc::ENOSPC), CreateError::Io(..)));
    }

    #[test]
    fn names() {
        for bad in ["", ".", "..", "a/b", ".hidden", "a\0b"] {
            assert!(!plain(OsStr::new(bad)), "{bad:?}");
        }
        assert!(!plain(OsStr::new(&"x".repeat(MAX_NAME + 1))));
        assert!(plain(OsStr::new("DEC-000012.answer.2.yaml")));
        let t = temp_name(OsStr::new("DEC-000012.answer.yaml"));
        assert!(t.len() <= MAX_NAME + 38);
        assert!(is_temp_name(t.to_str().unwrap()), "{t:?}");
        for not in [
            "DEC-000012.answer.yaml",
            ".tmp-0123456789abcdef0123456789abcdef",
            ".x.tmp-short",
            ".x.tmp-0123456789abcdef0123456789abcdeg",
        ] {
            assert!(!is_temp_name(not), "{not}");
        }
    }
}
