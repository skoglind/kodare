//! The application id on Windows (TASK-000132): the process's explicit AppUserModelID
//! (`SetCurrentProcessExplicitAppUserModelID`), by which the taskbar groups Kodare's windows, pins them and matches
//! them to the Start menu shortcut the installer makes (which carries the same id), and by which toast notifications
//! are shown as Kodare's (`platform::notify`). Call before any window exists.

use super::win::{hresult, wide};

/// Sets the id; call before the first window (before Tauri, and before a native dialog). A failure is printed (the
/// taskbar then groups the windows by the executable's path instead).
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
