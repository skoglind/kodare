//! A close-on-exec pipe in one call (`pipe2`, T-INV-84, PLAT-01): the PTY's wake-up pipe and the signal pipe of the
//! session end. macOS has no `pipe2`: a port uses `pipe` and `fcntl` before any child can be started.

use std::os::fd::{FromRawFd, OwnedFd, RawFd};

/// A new pipe (read end, write end), both close-on-exec, and both non-blocking when `nonblocking`.
pub fn cloexec_pipe(nonblocking: bool) -> std::io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as RawFd; 2];
    let flags = if nonblocking {
        libc::O_CLOEXEC | libc::O_NONBLOCK
    } else {
        libc::O_CLOEXEC
    };
    // SAFETY: `fds` has room for the two descriptors pipe2 writes.
    if unsafe { libc::pipe2(fds.as_mut_ptr(), flags) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: pipe2 succeeded; each descriptor is owned exactly once.
    Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}
