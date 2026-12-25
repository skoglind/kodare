//! A close-on-exec pipe. macOS has no `pipe2`: a child forked by another thread between `pipe` and `fcntl` inherits both
//! ends. It holds them open until it ends, which nobody has seen do harm.

use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

/// (read end, write end).
pub fn cloexec_pipe(nonblocking: bool) -> std::io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as RawFd; 2];
    // SAFETY: `fds` has room for the two descriptors pipe writes.
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: pipe succeeded; each descriptor is owned exactly once (closed on every error path by the drop).
    let (read, write) = unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    for fd in [&read, &write] {
        add_flag(
            fd.as_raw_fd(),
            libc::F_GETFD,
            libc::F_SETFD,
            libc::FD_CLOEXEC,
        )?;
        if nonblocking {
            add_flag(
                fd.as_raw_fd(),
                libc::F_GETFL,
                libc::F_SETFL,
                libc::O_NONBLOCK,
            )?;
        }
    }
    Ok((read, write))
}

/// Adds `flag` to the flags read with `get` and written with `put`.
fn add_flag(
    fd: RawFd,
    get: libc::c_int,
    put: libc::c_int,
    flag: libc::c_int,
) -> std::io::Result<()> {
    // SAFETY: fcntl on a descriptor we own, with an integer argument.
    let flags = unsafe { libc::fcntl(fd, get) };
    // SAFETY: as above.
    if flags < 0 || unsafe { libc::fcntl(fd, put, flags | flag) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
