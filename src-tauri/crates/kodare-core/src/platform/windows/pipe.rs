//! An anonymous pipe without inheritable handles, Windows' counterpart of close-on-exec.
//! Non-blocking is `PIPE_NOWAIT`, which anonymous pipes accept too: they are named pipes without a
//! name.

use std::os::windows::io::OwnedHandle;

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Pipes::{
    CreatePipe, SetNamedPipeHandleState, PIPE_NOWAIT, PIPE_READMODE_BYTE,
};

use super::handle::{owned, raw};

/// (read end, write end).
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
