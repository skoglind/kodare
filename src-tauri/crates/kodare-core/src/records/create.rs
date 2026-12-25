//! The one way a file comes into being in `decisions/`: complete, and never in place of anything. A
//! temporary file gets its final name with `linkat`, which fails when anything is there, so of two
//! creators one wins. A file system without hard links is a clear error without a fallback:
//! `rename` would replace, and `renameat2(RENAME_NOREPLACE)` is missing on those same file systems.

use crate::platform::sys;
use crate::platform::sys::{AsFd, BorrowedFd};
use std::ffi::{OsStr, OsString};
use std::io::{self, Write};

use crate::fs::beneath;

/// Set explicitly, whatever the umask.
pub const FILE_MODE: sys::mode_t = 0o644;
/// Between the final name and the random part of a temporary name.
const TEMP_MARK: &str = ".tmp-";
/// The temporary name adds 38 bytes; `NAME_MAX` is 255.
const MAX_NAME: usize = 200;
const TEMP_TRIES: u32 = 4;

#[derive(Debug, thiserror::Error)]
pub enum CreateError {
    /// Empty, `.`, `..`, with a `/` or a NUL, a leading `.`, or too long.
    #[error("\"{0}\" is not a usable file name")]
    InvalidName(String),
    /// Left as it is.
    #[error("{0} already exists; nothing was written")]
    Exists(String),
    /// The file cannot be created there without risking a replace.
    #[error(
        "{0} was not written: the file system of its folder does not support hard links ({1}), which Kodare needs to \
         create a file without ever replacing one"
    )]
    NoHardLinks(String, io::Error),
    #[error("{0} could not be written: {1}")]
    Io(String, io::Error),
}

impl CreateError {
    pub fn raw_os_error(&self) -> Option<i32> {
        match self {
            CreateError::NoHardLinks(_, e) | CreateError::Io(_, e) => e.raw_os_error(),
            CreateError::Exists(_) => Some(sys::EEXIST),
            CreateError::InvalidName(_) => None,
        }
    }
}

/// One plain name, and no temporary name of this module.
fn plain(name: &OsStr) -> bool {
    let b = crate::platform::os::bytes::bytes(name);
    !b.is_empty() && b.len() <= MAX_NAME && b[0] != b'.' && !b.contains(&b'/') && !b.contains(&0)
}

/// `.<name>.tmp-<32 hex digits>`: about to be removed or left by a crash, so a reader of the folder
/// skips it.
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

fn link_error(shown: String, e: io::Error) -> CreateError {
    match e.raw_os_error() {
        Some(sys::EEXIST) => CreateError::Exists(shown),
        Some(sys::EPERM | sys::EOPNOTSUPP | sys::ENOSYS) => CreateError::NoHardLinks(shown, e),
        _ => CreateError::Io(shown, e),
    }
}

/// `dir`: a descriptor opened beneath its root; `O_PATH` is enough. Ok: the file is there, complete
/// and `fsync`ed. The folder's `fsync` is best effort, as some FUSE file systems refuse it.
pub fn create_exclusive(dir: BorrowedFd, name: &OsStr, bytes: &[u8]) -> Result<(), CreateError> {
    let shown = name.to_string_lossy().into_owned();
    if !plain(name) {
        return Err(CreateError::InvalidName(shown));
    }
    // Say so before writing anything; `linkat` checks again, atomically.
    match beneath::lstat_at(dir, name) {
        Ok(_) => return Err(CreateError::Exists(shown)),
        Err(e) if e.raw_os_error() == Some(sys::ENOENT) => {}
        Err(e) => return Err(CreateError::Io(shown, e)),
    }
    let mut tries = 0;
    let (temp, mut file) = loop {
        let temp = temp_name(name);
        match beneath::create_new(dir, &temp, sys::O_WRONLY, 0o600) {
            Ok(file) => break (temp, file),
            Err(e) if e.raw_os_error() == Some(sys::EEXIST) && tries + 1 < TEMP_TRIES => tries += 1,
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
    // In every case. A failure to remove it leaves a second name of the complete file, which
    // readers skip.
    let _ = beneath::unlink_at(dir, &temp);
    linked?;
    let _ = beneath::sync_dir(dir);
    Ok(())
}
