//! Handles as Rust owns them.

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

use windows_sys::Win32::Foundation::HANDLE;

/// Owns `h` when it is a real handle (not null, not `INVALID_HANDLE_VALUE`).
///
/// # Safety
/// `h` is null, `INVALID_HANDLE_VALUE`, or a handle the caller owns and hands over (nothing else closes it).
pub unsafe fn owned(h: HANDLE) -> Option<OwnedHandle> {
    if h.is_null() || h == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: the caller's contract.
    Some(unsafe { OwnedHandle::from_raw_handle(h) })
}

pub fn raw(h: &OwnedHandle) -> HANDLE {
    h.as_raw_handle()
}
