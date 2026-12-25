//! Opening a URI (`ShellExecuteExW`) and showing an entry in Explorer. The shell takes no
//! environment of the caller's, so [`crate::child_env`]'s changes are not applied: on Windows they
//! are always empty.

use std::time::Duration;

use super::win::{hresult, wide, Com};
use crate::percent::uri_path;

const SHOW_WITHIN: Duration = Duration::from_secs(10);

/// On a thread of its own with COM; the caller waits at most `timeout`.
fn on_thread(
    work: impl FnOnce() -> Result<(), String> + Send + 'static,
    timeout: Duration,
) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("kodare-shell".into())
        .spawn(move || {
            let _com = Com::init();
            let _ = tx.send(work());
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(timeout)
        .unwrap_or_else(|_| Err("it did not answer in time".into()))
}

/// Selected in an Explorer window. `uri` is a `file://` URI. Blocking.
pub fn show_items(uri: &str) -> Result<(), String> {
    let path = uri_path(uri).ok_or_else(|| format!("not a file URI: {uri}"))?;
    on_thread(move || select_in_explorer(&path), SHOW_WITHIN)
}

fn select_in_explorer(path: &std::path::Path) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems};
    let wide_path = wide(path);
    // SAFETY: a NUL-terminated path; the returned item list is freed below.
    let pidl = unsafe { ILCreateFromPathW(wide_path.as_ptr()) };
    if pidl.is_null() {
        return Err(format!("{}: not found by the shell", path.display()));
    }
    // SAFETY: a valid absolute item list; no child items (the item itself is selected in its folder).
    let hr = unsafe { SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0) };
    // SAFETY: allocated by ILCreateFromPathW above.
    unsafe { ILFree(pidl) };
    if hr < 0 {
        return Err(hresult(hr));
    }
    Ok(())
}

/// The error names what went wrong.
pub async fn launch_uri(uri: String, timeout: Duration) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = match uri_path(&uri) {
            Some(path) => path.into_os_string(),
            None => uri.into(),
        };
        on_thread(move || shell_open(&target), timeout)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn shell_open(target: &std::ffi::OsStr) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let verb = wide("open");
    let file = wide(target);
    // SAFETY: an all-zero SHELLEXECUTEINFOW is valid plain data (null pointers, zero flags).
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.nShow = SW_SHOWNORMAL;
    // SAFETY: `info` is filled as the call wants; the strings live until it returns.
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}
