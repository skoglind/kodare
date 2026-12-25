//! Files read by their path outside the project guard ([`crate::fs`]), and the folders and new
//! files only the user may use. The open never waits (a FIFO, a device), the open file is checked
//! and not the path, and at most the caller's limit is read, also while the file grows.
//! `tests/rust-layers.test.ts` keeps other modules from opening files themselves.

use std::fs::{self, DirBuilder, File, Metadata, OpenOptions};
use std::io::{self, Error, ErrorKind, Read, Write};
use std::path::Path;

use crate::platform::os::{self, DirBuilderExt, OpenOptionsExt};
use crate::platform::sys;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Links {
    /// The user's own files, often links into a dotfile repository, and files the user names.
    Follow,
    /// Everything a project holds, and the files only Kodare writes.
    Refuse,
}

/// `InvalidData`: it is not a regular file, or a link that is refused.
pub fn open(path: &Path, links: Links) -> io::Result<File> {
    let refused = |what: &str| Err(Error::new(ErrorKind::InvalidData, what));
    let mut flags = sys::O_NONBLOCK | sys::O_NOCTTY;
    if links == Links::Refuse {
        flags |= sys::O_NOFOLLOW;
    }
    let file = match OpenOptions::new().read(true).custom_flags(flags).open(path) {
        Err(e) if e.raw_os_error() == Some(sys::ELOOP) => return refused("it is a symbolic link"),
        got => got?,
    };
    let kind = file.metadata()?.file_type();
    // Windows opens the link itself, which Unix refuses above.
    if kind.is_symlink() {
        return refused("it is a symbolic link");
    }
    if !kind.is_file() {
        return refused("it is not a regular file");
    }
    Ok(file)
}

/// `FileTooLarge`: more than `max` bytes.
pub fn read(path: &Path, links: Links, max: u64) -> io::Result<Vec<u8>> {
    read_rest(open(path, links)?, max)
}

/// `FileTooLarge`: more than `max` bytes.
pub fn read_rest(from: impl Read, max: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    from.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        let limit = match max >> 20 {
            0 => format!("{} KiB", max >> 10),
            mib => format!("{mib} MiB"),
        };
        return Err(Error::new(
            ErrorKind::FileTooLarge,
            format!("it is larger than {limit}"),
        ));
    }
    Ok(bytes)
}

pub const OTHERS: u32 = 0o077;

/// By the effective user, whose the files are that Kodare makes. Windows: always, the user's
/// profile being private by its ACL.
pub fn is_own(meta: &Metadata, forbidden: u32) -> bool {
    os::private_owner_ok(meta) && os::mode_of(meta) & forbidden == 0
}

/// Never through a link. `InvalidData` also when it is not this user's own.
pub fn read_own(path: &Path, forbidden: u32, max: u64) -> io::Result<Vec<u8>> {
    let file = open(path, Links::Refuse)?;
    if !is_own(&file.metadata()?, forbidden) {
        return Err(Error::new(
            ErrorKind::InvalidData,
            "it is not this user's own",
        ));
    }
    read_rest(file, max)
}

/// Mode 0700. A folder that is there already is left as it is, also through a link: refusing it
/// would break existing installations.
pub fn create_private_dir(dir: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(dir)
}

/// 0700 whatever the umask, for folders that hold copies of the user's text or lie within others'
/// reach (`/tmp`).
pub fn require_private_dir(dir: &Path) -> io::Result<()> {
    match DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => os::set_mode(dir, 0o700)?,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    check_private_dir(dir)
}

/// `InvalidData` unless it is a real folder (not a link) of this user's, closed to others.
pub fn check_private_dir(dir: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if meta.is_dir() && is_own(&meta, OTHERS) {
        return Ok(());
    }
    let what = "it is not a private folder of this user";
    Err(Error::new(ErrorKind::InvalidData, what))
}

/// Never over a file or through a link that is there. With `mode` exactly, and no more open than
/// 0600 before that; None: the umask's.
pub fn write_new(path: &Path, bytes: &[u8], mode: Option<u32>) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    options.custom_flags(sys::O_NOFOLLOW);
    let mut file = options.mode(mode.map_or(0o666, |m| m & 0o600)).open(path)?;
    if let Some(mode) = mode {
        os::set_file_mode(&file, mode)?;
    }
    file.write_all(bytes)?;
    file.sync_all()
}
