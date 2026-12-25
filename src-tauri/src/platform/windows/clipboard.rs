//! The Win32 clipboard, on the main thread only. One program at a time has it open, so a busy one
//! is tried again for a moment. Windows has no primary selection: reading it gives no text, writing
//! it does nothing.

use std::time::Duration;

use windows_sys::Win32::Foundation::{GlobalFree, HGLOBAL};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows_sys::Win32::System::Ole::CF_UNICODETEXT;

use crate::platform::Selection;

/// For a clipboard another program holds.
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

/// `done` gets None when there is no text or the clipboard is busy.
pub fn request_text(which: Selection, done: impl FnOnce(Option<String>) + 'static) {
    let text = match which {
        Selection::Clipboard => read(),
        Selection::Primary => None,
    };
    done(text);
}

/// `done` gets a PNG, or None when there is none: a picture that is only a bitmap is not taken.
pub fn request_picture(done: impl FnOnce(Option<Vec<u8>>) + 'static) {
    let name: Vec<u16> = "PNG\0".encode_utf16().collect();
    // SAFETY: a NUL-terminated name.
    let format = unsafe { RegisterClipboardFormatW(name.as_ptr()) };
    done(contents::<u8>(format).filter(|bytes| !bytes.is_empty()));
}

fn read() -> Option<String> {
    let units = contents::<u16>(u32::from(CF_UNICODETEXT))?;
    let end = units.iter().position(|c| *c == 0).unwrap_or(units.len());
    Some(String::from_utf16_lossy(&units[..end]))
}

/// A copy of what the clipboard has in that format; None also for a busy one. `T`: plain numbers.
fn contents<T: Copy>(format: u32) -> Option<Vec<T>> {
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
    let ptr = unsafe { GlobalLock(data) }.cast::<T>();
    if ptr.is_null() {
        return None;
    }
    // SAFETY: a locked clipboard block; its size in bytes.
    let units = unsafe { GlobalSize(data) } / std::mem::size_of::<T>();
    // SAFETY: the block holds that many numbers.
    let copy = unsafe { std::slice::from_raw_parts(ptr, units) }.to_vec();
    // SAFETY: balances the GlobalLock above.
    unsafe { GlobalUnlock(data) };
    Some(copy)
}

/// A clipboard another program keeps busy leaves the text uncopied.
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
