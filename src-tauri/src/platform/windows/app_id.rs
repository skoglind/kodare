//! The process's AppUserModelID: the taskbar groups the windows by it and matches them to the Start
//! menu shortcut, which carries the same id, and toasts are shown under it.

use super::win::{hresult, wide};

/// Call before the first window: before Tauri, and before a native dialog. On a failure the taskbar
/// groups by the executable's path.
pub fn set(id: &str) {
    let id = wide(id);
    // SAFETY: a NUL-terminated wide string that lives for the call (the system copies it).
    let hr = unsafe {
        windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(id.as_ptr())
    };
    if hr < 0 {
        eprintln!("kodare: could not set the application id: {}", hresult(hr));
    }
}
