//! macOS's means for [`super::beneath`]: it has neither `openat2` nor `O_PATH`, so the walk is its
//! only resolver and an `O_PATH` open is emulated. An `O_PATH` open never runs a device's or a
//! FIFO's own open, so neither may this one: the entry's type is looked at first and decides the
//! real flags, and the open must then name the same entry.

use std::ffi::CStr;
use std::io;
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, OwnedFd};

/// Stand-in for Linux's `O_PATH`: a bit no `open(2)` flag of macOS uses, cleared before any call.
pub const O_PATH: libc::c_int = 0x1000_0000;

/// How often an entry that changed between the look and the open is looked at again.
const MAX_SWAPS: u32 = 8;

fn check(rc: libc::c_int) -> io::Result<libc::c_int> {
    if rc < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(rc)
    }
}

fn lstat(dir: libc::c_int, name: &CStr) -> io::Result<libc::stat> {
    // SAFETY: plain data; filled by fstatat.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: a valid descriptor (or AT_FDCWD), a NUL-terminated name, a valid out pointer.
    check(unsafe { libc::fstatat(dir, name.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) })?;
    Ok(st)
}

fn raw_openat(dir: libc::c_int, name: &CStr, flags: libc::c_int) -> io::Result<OwnedFd> {
    loop {
        // SAFETY: a valid descriptor (or AT_FDCWD) and a NUL-terminated name; no O_CREAT, so no mode.
        let rc = unsafe { libc::openat(dir, name.as_ptr(), flags | libc::O_CLOEXEC) };
        match check(rc) {
            // SAFETY: a new descriptor owned by nobody else.
            Ok(fd) => return Ok(unsafe { OwnedFd::from_raw_fd(fd) }),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

/// By the entry's `S_IFMT` bits; the second set is tried when the first is refused. A regular file
/// is first opened event-only, the closest to `O_PATH` macOS has. None: no descriptor can be had
/// without opening the entry for real (a socket, a device).
fn flags_for(kind: libc::mode_t) -> Option<(libc::c_int, libc::c_int)> {
    let base = libc::O_NOFOLLOW;
    match kind {
        libc::S_IFDIR => Some((
            base | libc::O_RDONLY | libc::O_DIRECTORY,
            base | libc::O_SEARCH,
        )),
        libc::S_IFLNK => Some((
            libc::O_SYMLINK | libc::O_RDONLY,
            libc::O_SYMLINK | libc::O_EVTONLY,
        )),
        libc::S_IFREG => Some((
            base | libc::O_EVTONLY | libc::O_NONBLOCK,
            base | libc::O_RDONLY | libc::O_NONBLOCK,
        )),
        libc::S_IFIFO => Some((
            base | libc::O_RDONLY | libc::O_NONBLOCK,
            base | libc::O_EVTONLY | libc::O_NONBLOCK,
        )),
        _ => None,
    }
}

/// Refused for its access (`EACCES`, `EPERM`), or for the flags themselves (`EINVAL`, `ENOTSUP`: a
/// file system without event-only opens).
fn fall_back(errno: Option<libc::c_int>) -> bool {
    matches!(
        errno,
        Some(libc::EACCES | libc::EPERM | libc::EINVAL | libc::ENOTSUP)
    )
}

/// Of the caller's `flags` only `O_DIRECTORY` and `O_NOFOLLOW` matter. Without `O_NOFOLLOW` the
/// kernel follows a link at `name`; only [`super::beneath::open_path`] asks that, for a root path.
pub fn open_path_like(dir: libc::c_int, name: &CStr, flags: libc::c_int) -> io::Result<OwnedFd> {
    let nofollow = flags & libc::O_NOFOLLOW != 0;
    for _ in 0..MAX_SWAPS {
        let st = if nofollow {
            lstat(dir, name)?
        } else {
            // SAFETY: plain data; filled by fstatat.
            let mut st: libc::stat = unsafe { std::mem::zeroed() };
            // SAFETY: as in `lstat`, following links.
            check(unsafe { libc::fstatat(dir, name.as_ptr(), &mut st, 0) })?;
            st
        };
        let kind = st.st_mode & libc::S_IFMT;
        if flags & libc::O_DIRECTORY != 0 && kind != libc::S_IFDIR {
            return Err(io::Error::from_raw_os_error(libc::ENOTDIR));
        }
        let Some((first, second)) = flags_for(kind) else {
            return Err(io::Error::from_raw_os_error(libc::EOPNOTSUPP));
        };
        // A link followed is opened through: drop O_NOFOLLOW / O_SYMLINK for it.
        let adjust = |f: libc::c_int| {
            if nofollow {
                f
            } else {
                f & !libc::O_NOFOLLOW & !libc::O_SYMLINK
            }
        };
        let opened = match raw_openat(dir, name, adjust(first)) {
            Err(e) if fall_back(e.raw_os_error()) => raw_openat(dir, name, adjust(second)),
            other => other,
        };
        let fd = match opened {
            Ok(fd) => fd,
            // Swapped for a link (ELOOP), a non-directory (ENOTDIR) or removed and made again: look
            // again.
            Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) => continue,
            Err(e) => return Err(e),
        };
        // SAFETY: plain data; filled by fstat.
        let mut now: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: a valid descriptor and a valid out pointer.
        check(unsafe { libc::fstat(fd.as_raw_fd(), &mut now) })?;
        if now.st_dev == st.st_dev && now.st_ino == st.st_ino && now.st_mode & libc::S_IFMT == kind
        {
            return Ok(fd);
        }
    }
    Err(io::Error::from_raw_os_error(libc::EAGAIN))
}

/// `ENOTSUP` (a file system without `RENAME_EXCL`) becomes `EINVAL`, the answer the callers know
/// from Linux's `renameat2`.
pub fn rename(
    from_dir: BorrowedFd,
    from: &CStr,
    to_dir: BorrowedFd,
    to: &CStr,
    noreplace: bool,
) -> io::Result<()> {
    let flags = if noreplace { libc::RENAME_EXCL } else { 0 };
    // SAFETY: valid descriptors and NUL-terminated names.
    let rc = unsafe {
        libc::renameatx_np(
            from_dir.as_raw_fd(),
            from.as_ptr(),
            to_dir.as_raw_fd(),
            to.as_ptr(),
            flags,
        )
    };
    match check(rc) {
        Ok(_) => Ok(()),
        Err(e) if e.raw_os_error() == Some(libc::ENOTSUP) => {
            Err(io::Error::from_raw_os_error(libc::EINVAL))
        }
        Err(e) => Err(e),
    }
}

/// Of the link `fd` was opened on (`O_SYMLINK`).
pub fn freadlink(fd: BorrowedFd, buf: &mut [u8]) -> isize {
    // SAFETY: a valid descriptor and a buffer writable for its length.
    let n = unsafe { libc::freadlink(fd.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len()) };
    n as isize
}

pub fn errno() -> *mut libc::c_int {
    // SAFETY: `__error` has no preconditions; it returns this thread's errno location.
    unsafe { libc::__error() }
}
