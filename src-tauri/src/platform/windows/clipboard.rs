//! The system clipboard on Windows (TASK-000132): the Win32 clipboard (`OpenClipboard`, text as `CF_UNICODETEXT`).
//! Windows has no primary selection: reading it gives no text and writing it does nothing, which is what
//! select-to-copy and middle-click paste amount to there (as on macOS). Both run on the main thread (`clipboard.rs`
//! posts them there). The clipboard is opened by one program at a time: a busy one is tried again for a moment.

use std::time::Duration;

use windows_sys::Win32::Foundation::{GlobalFree, HGLOBAL};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    SetClipboardData,
};
use windows_sys::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows_sys::Win32::System::Ole::CF_UNICODETEXT;

use crate::clipboard::Selection;

/// How often, and how far apart, a clipboard another program holds is tried again.
const TRIES: u32 = 10;
const RETRY: Duration = Duration::from_millis(10);

/// The clipboard, open for as long as this lives.
struct Open;

impl Open {
    fn new() -> Option<Open> {
        for _ in 0..TRIES {
            // SAFETY: no owner window; closed again on drop.
            if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
                return Some(Open);
            }
            std::thread::sleep(RETRY);
        }
        None
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: this thread opened the clipboard.
        unsafe { CloseClipboard() };
    }
}

/// The text of `which` to `done` (None: no text, the clipboard is busy, or the primary selection). On the main thread.
pub fn request_text(which: Selection, done: impl FnOnce(Option<String>) + 'static) {
    let text = match which {
        Selection::Clipboard => read(),
        Selection::Primary => None,
    };
    done(text);
}

fn read() -> Option<String> {
    let format = u32::from(CF_UNICODETEXT);
    // SAFETY: a plain query.
    if unsafe { IsClipboardFormatAvailable(format) } == 0 {
        return None;
    }
    let _open = Open::new()?;
    // SAFETY: the clipboard is open; the handle stays the clipboard's (never freed here).
    let data: HGLOBAL = unsafe { GetClipboardData(format) };
    if data.is_null() {
        return None;
    }
    // SAFETY: a global memory handle of the clipboard; locked for the copy, unlocked below.
    let ptr = unsafe { GlobalLock(data) }.cast::<u16>();
    if ptr.is_null() {
        return None;
    }
    // SAFETY: a locked clipboard block; its size in bytes.
    let units = unsafe { GlobalSize(data) } / 2;
    // SAFETY: the block holds `units` UTF-16 units; the text ends at its NUL or the block's end.
    let slice = unsafe { std::slice::from_raw_parts(ptr, units) };
    let end = slice.iter().position(|c| *c == 0).unwrap_or(units);
    let text = String::from_utf16_lossy(&slice[..end]);
    // SAFETY: balances the GlobalLock above.
    unsafe { GlobalUnlock(data) };
    Some(text)
}

/// Puts `text` into the clipboard (the primary selection: nothing, see the module). On the main thread. A clipboard
/// another program keeps busy leaves the text uncopied.
pub fn set_text(which: Selection, text: &str) {
    if let Selection::Clipboard = which {
        write(text);
    }
}

fn write(text: &str) -> bool {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = wide.len() * 2;
    // SAFETY: a plain allocation; owned by the clipboard after SetClipboardData succeeds, freed here otherwise.
    let mem = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes) };
    if mem.is_null() {
        return false;
    }
    // SAFETY: a fresh block of `bytes` bytes, locked for the copy.
    let ptr = unsafe { GlobalLock(mem) }.cast::<u16>();
    if ptr.is_null() {
        // SAFETY: our own block, not handed over.
        unsafe { GlobalFree(mem) };
        return false;
    }
    // SAFETY: the block holds `wide.len()` units.
    unsafe {
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        GlobalUnlock(mem);
    }
    let Some(_open) = Open::new() else {
        // SAFETY: our own block, not handed over.
        unsafe { GlobalFree(mem) };
        return false;
    };
    // SAFETY: the clipboard is open; on success the system owns `mem`.
    let ok = unsafe { EmptyClipboard() } != 0
        && !unsafe { SetClipboardData(u32::from(CF_UNICODETEXT), mem) }.is_null();
    if !ok {
        // SAFETY: not handed over.
        unsafe { GlobalFree(mem) };
    }
    ok
}
