//! A close-on-exec pipe on macOS (TASK-000023, PLAT-13): macOS has no `pipe2`, so `pipe` and then `fcntl` on each end.
//! Not atomic: a child forked by another thread between the two calls could inherit an end. The callers make these
//! pipes at start-up before any child is started (the PTY's wake-up pipe, the session end's signal pipe), so that
//! window is closed in practice.

use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

/// A new pipe (read end, write end), both close-on-exec, and both non-blocking when `nonblocking`.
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

/// Adds `flag` to the descriptor's flags read with `get` and written with `put`.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_ends_are_close_on_exec_and_non_blocking_when_asked() {
        let (r, w) = cloexec_pipe(true).unwrap();
        for fd in [r.as_raw_fd(), w.as_raw_fd()] {
            // SAFETY: fcntl reads the flags of our own descriptor.
            let (fd_flags, fl_flags) = unsafe {
                (
                    libc::fcntl(fd, libc::F_GETFD),
                    libc::fcntl(fd, libc::F_GETFL),
                )
            };
            assert_ne!(fd_flags & libc::FD_CLOEXEC, 0);
            assert_ne!(fl_flags & libc::O_NONBLOCK, 0);
        }
        let (r, _w) = cloexec_pipe(false).unwrap();
        // SAFETY: as above.
        assert_eq!(
            unsafe { libc::fcntl(r.as_raw_fd(), libc::F_GETFL) } & libc::O_NONBLOCK,
            0
        );
    }
}
