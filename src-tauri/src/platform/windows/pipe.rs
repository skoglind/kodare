//! A pipe whose ends no child inherits, on Windows (TASK-000132; the Linux module is `platform/pipe.rs`): an anonymous
//! pipe (`CreatePipe`) with no inheritable security attributes, so neither handle is passed to a process Kodare starts
//! — Windows' counterpart of close-on-exec, in one call. The ends are handles, not file descriptors
//! (`OwnedHandle`; `std::fs::File::from` reads and writes them). Non-blocking is the pipe's `PIPE_NOWAIT` mode
//! (`SetNamedPipeHandleState`, which anonymous pipes accept: they are named pipes without a name): a read of an
//! empty pipe and a write to a full one then return at once instead of waiting.

use std::os::windows::io::OwnedHandle;

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Pipes::{
    CreatePipe, SetNamedPipeHandleState, PIPE_NOWAIT, PIPE_READMODE_BYTE,
};

use super::win::{owned, raw};

/// A new pipe (read end, write end), neither inherited by children, and both non-blocking when `nonblocking`.
pub fn cloexec_pipe(nonblocking: bool) -> std::io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write): (HANDLE, HANDLE) = (std::ptr::null_mut(), std::ptr::null_mut());
    // SAFETY: two writable handle slots; null security attributes: not inheritable; the default buffer size.
    if unsafe { CreatePipe(&mut read, &mut write, std::ptr::null(), 0) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: two fresh handles that nothing else owns.
    let (Some(read), Some(write)) = (unsafe { owned(read) }, unsafe { owned(write) }) else {
        return Err(std::io::Error::other("CreatePipe returned no handles"));
    };
    if nonblocking {
        let mode = PIPE_READMODE_BYTE | PIPE_NOWAIT;
        for end in [&read, &write] {
            // SAFETY: a pipe handle we own; only the mode is set.
            if unsafe {
                SetNamedPipeHandleState(raw(end), &mode, std::ptr::null(), std::ptr::null())
            } == 0
            {
                return Err(std::io::Error::last_os_error());
            }
        }
    }
    Ok((read, write))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn a_byte_goes_through_and_an_empty_non_blocking_pipe_does_not_wait() {
        let (r, w) = cloexec_pipe(true).unwrap();
        let (mut r, mut w) = (std::fs::File::from(r), std::fs::File::from(w));
        let mut buf = [0u8; 1];
        assert!(r.read(&mut buf).map_or(true, |n| n == 0));
        w.write_all(&[7]).unwrap();
        assert_eq!(r.read(&mut buf).unwrap(), 1);
        assert_eq!(buf[0], 7);
        let (r, w) = cloexec_pipe(false).unwrap();
        std::fs::File::from(w).write_all(&[1]).unwrap();
        assert_eq!(std::fs::File::from(r).read(&mut buf).unwrap(), 1);
    }
}
