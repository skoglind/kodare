//! The desktop's own handlers on Windows (TASK-000132): opening a URI with its default application
//! (`ShellExecuteExW`, the "open" verb — what a double click in Explorer does) and showing an entry selected in an
//! Explorer window (`SHOpenFolderAndSelectItems`). Both are shell calls Kodare makes itself; no process is spawned by
//! Kodare. A `file://` URI is opened as its path.
//!
//! The handler inherits Kodare's environment: the shell takes no environment of the caller's, so
//! [`crate::child_env`]'s changes are not applied — on Windows they are always empty (they undo an AppImage's, a
//! snap's and WebKitGTK's variables, none of which Kodare has there).
//!
//! Blocking calls run on a thread of their own; the caller waits at most `timeout`.

use std::path::PathBuf;
use std::time::Duration;

use super::win::{hresult, wide, Com};

/// The path a `file://` URI names (`reveal::file_uri` percent-encodes every byte outside `A-Za-z0-9-_.~/`): the
/// drive form (`file:///C:/a%20b` or `file://C:%5Ca`) and a share (`file:////server/share/a`, or with encoded
/// backslashes), with `/` read as `\`. None for any other URI, or a path that is not absolute.
pub fn uri_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let text = String::from_utf8(out).ok()?.replace('/', "\\");
    // `\C:\…` (from `file:///C:/…`): the drive form without its leading separator.
    let b = text.as_bytes();
    let text = if b.len() >= 3 && b[0] == b'\\' && b[1].is_ascii_alphabetic() && b[2] == b':' {
        text[1..].to_owned()
    } else {
        text
    };
    let path = PathBuf::from(text);
    path.is_absolute().then_some(path)
}

/// Runs `work` on a thread of its own with COM, waiting at most `timeout` for its answer.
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

/// Shows the entry at `uri` (a `file://` URI) selected in an Explorer window. Blocking: call it on the blocking pool.
pub fn show_items(uri: &str) -> Result<(), String> {
    let path = uri_path(uri).ok_or_else(|| format!("not a file URI: {uri}"))?;
    on_thread(move || select_in_explorer(&path), Duration::from_secs(10))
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

/// Opens `uri` with its default application; the error text names what went wrong.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_uri_names_its_path() {
        assert_eq!(
            uri_path("file:///C:/Users/a/My%20Project/x%C3%A5.md"),
            Some(PathBuf::from(r"C:\Users\a\My Project\xå.md"))
        );
        assert_eq!(
            uri_path("file://C:%5CUsers%5Ca"),
            Some(PathBuf::from(r"C:\Users\a"))
        );
        assert_eq!(
            uri_path("file:////server/share/a"),
            Some(PathBuf::from(r"\\server\share\a"))
        );
        assert_eq!(uri_path("https://example.com"), None);
        assert_eq!(uri_path("file://rel"), None);
        assert_eq!(uri_path("file:///a%2"), None);
    }
}
