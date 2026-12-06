//! The Unix primitives of [`super::beneath`] (Linux and macOS): `openat`, `openat2`, `fstat`, the `*at` calls and
//! `readdir` over raw descriptors. The resolution itself — the walk that keeps every step beneath the root — is
//! `beneath`'s, shared with Windows (TASK-000132); moved here unchanged otherwise.

use std::ffi::{CStr, CString, OsStr, OsString};
use std::fs::File;
use std::io;
#[cfg(target_os = "linux")]
use std::os::fd::AsFd;
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, IntoRawFd, OwnedFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;

use super::beneath::{Entries, Entry, O_PATH};

/// `openat2` answers `EAGAIN` when a rename raced a `..` step; it is retried this many times.
#[cfg(target_os = "linux")]
const MAX_EAGAIN: u32 = 16;

/// Opens `/` and then `.` beneath it with the flags the module uses.
#[cfg(target_os = "linux")]
pub(super) fn probe_openat2() -> io::Result<()> {
    let root = open_path(Path::new("/"), O_PATH | libc::O_DIRECTORY)?;
    openat2(root.as_fd(), OsStr::new("."), O_PATH | libc::O_DIRECTORY, 0).map(drop)
}

/// macOS has no `openat2`.
#[cfg(target_os = "macos")]
pub(super) fn probe_openat2() -> io::Result<()> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

/// The `cwd` pseudo-descriptor, for the absolute side of a rename that leaves the root on purpose (the trash).
pub fn cwd() -> BorrowedFd<'static> {
    // SAFETY: AT_FDCWD is the kernel's name for the working directory, valid for the whole process; it is never
    // closed (a BorrowedFd does not close).
    unsafe { BorrowedFd::borrow_raw(libc::AT_FDCWD) }
}

fn cstr(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))
}

fn check(rc: libc::c_int) -> io::Result<libc::c_int> {
    if rc < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(rc)
    }
}

/// Opens an absolute or working-directory path as it is (the root itself, a dropped item's folder).
pub fn open_path(path: &Path, flags: libc::c_int) -> io::Result<OwnedFd> {
    let c = cstr(path.as_os_str())?;
    #[cfg(target_os = "macos")]
    if flags & O_PATH != 0 {
        return super::beneath_macos::open_path_like(libc::AT_FDCWD, &c, flags);
    }
    // SAFETY: a valid NUL-terminated path; the result is a new descriptor we own.
    let fd = check(unsafe { libc::open(c.as_ptr(), flags | libc::O_CLOEXEC) })?;
    // SAFETY: `fd` was just returned by open(2) and is owned by nobody else.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

/// `openat(dir, name)`: `name` is one component, `.` or (macOS, `O_PATH`) as the walk passes it.
pub(super) fn openat(
    dir: BorrowedFd,
    name: &OsStr,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    let name = cstr(name)?;
    let name = name.as_c_str();
    #[cfg(target_os = "macos")]
    if flags & O_PATH != 0 {
        return super::beneath_macos::open_path_like(dir.as_raw_fd(), name, flags);
    }
    loop {
        // SAFETY: valid descriptor and NUL-terminated name; mode is read only with O_CREAT / O_TMPFILE.
        let rc = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_CLOEXEC,
                libc::c_uint::from(mode),
            )
        };
        match check(rc) {
            // SAFETY: a new descriptor owned by nobody else.
            Ok(fd) => return Ok(unsafe { OwnedFd::from_raw_fd(fd) }),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

#[cfg(target_os = "linux")]
pub(super) fn creates(flags: libc::c_int) -> bool {
    flags & libc::O_CREAT != 0 || flags & libc::O_TMPFILE == libc::O_TMPFILE
}

/// macOS has no `O_TMPFILE`.
#[cfg(target_os = "macos")]
pub(super) fn creates(flags: libc::c_int) -> bool {
    flags & libc::O_CREAT != 0
}

/// macOS has no `openat2` ([`resolver`] never selects it there; a test forcing it gets `ENOSYS`).
#[cfg(target_os = "macos")]
pub(super) fn openat2(
    _: BorrowedFd,
    _: &OsStr,
    _: libc::c_int,
    _: libc::mode_t,
) -> io::Result<OwnedFd> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

#[cfg(target_os = "linux")]
pub(super) fn openat2(
    dir: BorrowedFd,
    path: &OsStr,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    let path = if path.is_empty() {
        c".".to_owned()
    } else {
        cstr(path)?
    };
    // SAFETY: open_how is plain data; all-zero is its documented "nothing set".
    let mut how: libc::open_how = unsafe { std::mem::zeroed() };
    how.flags = (flags | libc::O_CLOEXEC) as u64;
    // openat2 refuses a mode without O_CREAT / O_TMPFILE.
    how.mode = if creates(flags) { u64::from(mode) } else { 0 };
    how.resolve = libc::RESOLVE_BENEATH | libc::RESOLVE_NO_MAGICLINKS;
    let mut again = 0;
    loop {
        // SAFETY: valid descriptor, NUL-terminated path, `how` lives across the call and its size is passed.
        let rc = unsafe {
            libc::syscall(
                libc::SYS_openat2,
                dir.as_raw_fd(),
                path.as_ptr(),
                &how as *const libc::open_how,
                std::mem::size_of::<libc::open_how>(),
            )
        };
        if rc >= 0 {
            // SAFETY: a new descriptor owned by nobody else.
            return Ok(unsafe { OwnedFd::from_raw_fd(rc as libc::c_int) });
        }
        let e = io::Error::last_os_error();
        match e.raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(libc::EAGAIN) if again < MAX_EAGAIN => again += 1,
            _ => return Err(e),
        }
    }
}

/// `fstat` of an open descriptor (also an `O_PATH` one).
pub fn fstat(fd: BorrowedFd) -> io::Result<libc::stat> {
    // SAFETY: plain data; filled by fstat.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: valid descriptor and a valid out pointer.
    check(unsafe { libc::fstat(fd.as_raw_fd(), &mut st) })?;
    Ok(st)
}

/// `lstat` of `name` in directory `dir` (a link is described itself).
pub fn lstat_at(dir: BorrowedFd, name: &OsStr) -> io::Result<libc::stat> {
    let c = cstr(name)?;
    // SAFETY: plain data; filled by fstatat.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: valid descriptor, NUL-terminated name, valid out pointer.
    check(unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            c.as_ptr(),
            &mut st,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    })?;
    Ok(st)
}

/// Opens `name` in `dir` without following a link there (a child of a directory already held).
pub fn open_child(dir: BorrowedFd, name: &OsStr, flags: libc::c_int) -> io::Result<OwnedFd> {
    openat(dir, name, flags | libc::O_NOFOLLOW, 0)
}

/// Creates file `name` in `dir` exclusively (never through a link), with `flags` (e.g. `O_WRONLY`) and `mode` (the
/// umask applies).
pub fn create_new(
    dir: BorrowedFd,
    name: &OsStr,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<File> {
    openat(
        dir,
        name,
        flags | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW,
        mode,
    )
    .map(File::from)
}

/// `mkdirat(dir, name, mode)`.
pub fn mkdir_at(dir: BorrowedFd, name: &OsStr, mode: libc::mode_t) -> io::Result<()> {
    let c = cstr(name)?;
    // SAFETY: valid descriptor and NUL-terminated name.
    check(unsafe { libc::mkdirat(dir.as_raw_fd(), c.as_ptr(), mode) }).map(drop)
}

/// Renames `from` in `from_dir` to `to` in `to_dir`; `noreplace` never replaces an existing `to`
/// (`RENAME_NOREPLACE`; `EINVAL` where the file system lacks it). `to` may be absolute with [`cwd`].
pub fn rename_at(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
    noreplace: bool,
) -> io::Result<()> {
    let (from, to) = (cstr(from)?, cstr(to)?);
    #[cfg(target_os = "macos")]
    return super::beneath_macos::rename(from_dir, &from, to_dir, &to, noreplace);
    #[cfg(target_os = "linux")]
    let flags = if noreplace { libc::RENAME_NOREPLACE } else { 0 };
    #[cfg(target_os = "linux")]
    // SAFETY: valid descriptors and NUL-terminated names.
    check(unsafe {
        libc::renameat2(
            from_dir.as_raw_fd(),
            from.as_ptr(),
            to_dir.as_raw_fd(),
            to.as_ptr(),
            flags,
        )
    })
    .map(drop)
}

/// Makes `to` in `to_dir` a hard link to `from` in `from_dir` (`linkat` without `AT_SYMLINK_FOLLOW`: a link at
/// `from` is linked itself). Never replaces: an existing `to` — a file, a folder, also a dangling link — is `EEXIST`.
/// A file system without hard links answers `EPERM`, `EOPNOTSUPP` or `ENOSYS`.
pub fn link_at(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
) -> io::Result<()> {
    let (from, to) = (cstr(from)?, cstr(to)?);
    // SAFETY: valid descriptors and NUL-terminated names.
    check(unsafe {
        libc::linkat(
            from_dir.as_raw_fd(),
            from.as_ptr(),
            to_dir.as_raw_fd(),
            to.as_ptr(),
            0,
        )
    })
    .map(drop)
}

/// Removes `name` in `dir`: an empty directory when `is_dir`, else a file or link.
pub fn remove_at(dir: BorrowedFd, name: &OsStr, is_dir: bool) -> io::Result<()> {
    let c = cstr(name)?;
    let flags = if is_dir { libc::AT_REMOVEDIR } else { 0 };
    // SAFETY: valid descriptor and NUL-terminated name.
    check(unsafe { libc::unlinkat(dir.as_raw_fd(), c.as_ptr(), flags) }).map(drop)
}

/// Creates link `name` in `dir` with the text `target`.
pub fn symlink_at(target: &Path, dir: BorrowedFd, name: &OsStr) -> io::Result<()> {
    let (t, n) = (cstr(target.as_os_str())?, cstr(name)?);
    // SAFETY: valid descriptor and NUL-terminated strings.
    check(unsafe { libc::symlinkat(t.as_ptr(), dir.as_raw_fd(), n.as_ptr()) }).map(drop)
}

/// The text of link `name` in `dir` (`""` with the link's own `O_PATH` descriptor).
pub fn readlink_at(dir: BorrowedFd, name: &OsStr) -> io::Result<std::path::PathBuf> {
    let c = cstr(name)?;
    let mut buf = vec![0u8; 256];
    loop {
        // macOS cannot read a link through `readlinkat(fd, "")`: the link's own descriptor (`O_SYMLINK`) is read.
        #[cfg(target_os = "macos")]
        let n = if name.is_empty() {
            super::beneath_macos::freadlink(dir, &mut buf)
        } else {
            // SAFETY: valid descriptor, NUL-terminated name, `buf` writable for its length.
            unsafe {
                libc::readlinkat(
                    dir.as_raw_fd(),
                    c.as_ptr(),
                    buf.as_mut_ptr().cast(),
                    buf.len(),
                )
            }
        };
        #[cfg(target_os = "linux")]
        // SAFETY: valid descriptor, NUL-terminated name, `buf` writable for its length.
        let n = unsafe {
            libc::readlinkat(
                dir.as_raw_fd(),
                c.as_ptr(),
                buf.as_mut_ptr().cast(),
                buf.len(),
            )
        };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        let n = n as usize;
        if n < buf.len() {
            buf.truncate(n);
            return Ok(OsString::from_vec(buf).into());
        }
        if buf.len() >= 1 << 16 {
            return Err(io::Error::from_raw_os_error(libc::ENAMETOOLONG));
        }
        buf.resize(buf.len() * 2, 0);
    }
}

/// The type bits a `d_type` stands for.
fn kind_of_dtype(d_type: u8) -> Option<libc::mode_t> {
    Some(match d_type {
        libc::DT_DIR => libc::S_IFDIR,
        libc::DT_REG => libc::S_IFREG,
        libc::DT_LNK => libc::S_IFLNK,
        libc::DT_FIFO => libc::S_IFIFO,
        libc::DT_SOCK => libc::S_IFSOCK,
        libc::DT_CHR => libc::S_IFCHR,
        libc::DT_BLK => libc::S_IFBLK,
        _ => return None,
    })
}

/// At most `max` entries of directory `dir` (a descriptor opened beneath the root; without `.` and `..`), in the
/// directory's order, with their types. `stop` is polled every 1024 names (cancellation of a long listing).
pub fn entries(dir: BorrowedFd, max: usize, stop: &dyn Fn() -> bool) -> io::Result<Entries> {
    let fd = openat(dir, OsStr::new("."), libc::O_RDONLY | libc::O_DIRECTORY, 0)?.into_raw_fd();
    // SAFETY: fdopendir takes over `fd` on success (released below by closedir).
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        let e = io::Error::last_os_error();
        // SAFETY: `fd` is ours and still open (fdopendir failed).
        unsafe { libc::close(fd) };
        return Err(e);
    }
    let mut out = Entries::default();
    let mut read = 0usize;
    let result = loop {
        if read % 1024 == 1023 && stop() {
            out.stopped = true;
            break Ok(());
        }
        // readdir signals the end and errors both with NULL; errno tells them apart.
        // SAFETY: errno location of this thread.
        #[cfg(target_os = "linux")]
        unsafe {
            *libc::__errno_location() = 0
        };
        #[cfg(target_os = "macos")]
        // SAFETY: as above (`__error` is macOS's errno location).
        unsafe {
            *super::beneath_macos::errno() = 0
        };
        // SAFETY: `stream` is a valid open directory stream.
        let item = unsafe { libc::readdir(stream) };
        if item.is_null() {
            let e = io::Error::last_os_error();
            break if e.raw_os_error() == Some(0) {
                Ok(())
            } else {
                Err(e)
            };
        }
        read += 1;
        // SAFETY: d_name is NUL-terminated inside the entry readdir returned.
        let name = unsafe { CStr::from_ptr((*item).d_name.as_ptr()) }.to_bytes();
        if name == b"." || name == b".." {
            continue;
        }
        if out.entries.len() == max {
            out.more = true;
            break Ok(());
        }
        out.entries.push(Entry {
            name: OsString::from_vec(name.to_vec()),
            // SAFETY: the entry readdir returned stays valid until the next readdir on `stream`.
            kind: kind_of_dtype(unsafe { (*item).d_type }),
        });
    };
    // SAFETY: `stream` is open and closed exactly once (this closes the descriptor too).
    unsafe { libc::closedir(stream) };
    result.map(|()| out)
}

/// `fsync` of directory `dir` (after a rename in it); errors are the caller's to ignore.
pub fn sync_dir(dir: BorrowedFd) -> io::Result<()> {
    File::from(openat(
        dir,
        OsStr::new("."),
        libc::O_RDONLY | libc::O_DIRECTORY,
        0,
    )?)
    .sync_all()
}

/// `fchmod` of an open (not `O_PATH`) descriptor.
pub fn fchmod(fd: BorrowedFd, mode: libc::mode_t) -> io::Result<()> {
    // SAFETY: valid descriptor.
    check(unsafe { libc::fchmod(fd.as_raw_fd(), mode) }).map(drop)
}
