//! The session end on Windows (TASK-000132; the Linux module is `platform/shutdown.rs`). There is no logind and no
//! SIGTERM at a logout: Windows asks every top-level window first (`WM_QUERYENDSESSION`), then tells it the session
//! ends (`WM_ENDSESSION`), and ends the process once the window has returned from that message. So Kodare keeps a
//! hidden top-level window of its own on this thread (a message-only window would not get these broadcasts):
//!
//! - At `WM_QUERYENDSESSION` it agrees (Kodare never vetoes a logout) and sets its block reason
//!   (`ShutdownBlockReasonCreate`, "Saving the open projects' state"), which Windows shows should the save take
//!   longer than it waits.
//! - At `WM_ENDSESSION` with the session ending it runs Kodare's session-end close (`on_shutdown`) and does not return
//!   until that close has ended the process (it exits by itself; at most [`ENDING_WAIT`]): Windows holds the logout
//!   while the message is being handled — the delay inhibitor of Linux.
//! - A logout that is cancelled (`WM_ENDSESSION` with the session going on) takes the block reason back.
//!
//! Runs until the window's message loop ends (never, in practice). The error says why there is no window.

use std::cell::Cell;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Shutdown::{ShutdownBlockReasonCreate, ShutdownBlockReasonDestroy};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, MSG, WM_ENDSESSION, WM_QUERYENDSESSION, WNDCLASSW,
};

use super::win::wide;

/// The reason Windows shows for Kodare while it saves.
pub const BLOCK_REASON: &str = "Saving the open projects' state";
/// The longest the session end is held for Kodare's close (its own deadline and exit grace are shorter).
pub const ENDING_WAIT: Duration = Duration::from_secs(30);
/// The hidden window's class name.
const CLASS: &str = "KodareSessionEnd";

thread_local! {
    /// `on_shutdown` of the running [`inhibit_shutdown`] on this thread (its window procedure runs here).
    static ON_SHUTDOWN: Cell<Option<*const (dyn Fn() + 'static)>> = const { Cell::new(None) };
}

/// Clears [`ON_SHUTDOWN`] when [`inhibit_shutdown`] returns, so its window procedure never calls a dropped closure.
struct Registered;

impl Drop for Registered {
    fn drop(&mut self) {
        ON_SHUTDOWN.with(|c| c.set(None));
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_QUERYENDSESSION => {
            let reason = wide(BLOCK_REASON);
            // SAFETY: our own window and a NUL-terminated reason the system copies.
            unsafe { ShutdownBlockReasonCreate(hwnd, reason.as_ptr()) };
            1
        }
        WM_ENDSESSION if wparam != 0 => {
            if let Some(on_shutdown) = ON_SHUTDOWN.with(Cell::get) {
                // SAFETY: set by `inhibit_shutdown`, whose closure outlives its message loop (cleared on return).
                unsafe { (*on_shutdown)() };
            }
            // The close exits the process; until then the session end waits here.
            let start = Instant::now();
            while start.elapsed() < ENDING_WAIT {
                std::thread::sleep(Duration::from_millis(100));
            }
            0
        }
        WM_ENDSESSION => {
            // SAFETY: our own window.
            unsafe { ShutdownBlockReasonDestroy(hwnd) };
            0
        }
        // SAFETY: the default handling for every other message.
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

/// Keeps the hidden session-end window and calls `on_shutdown` when the session ends (see the module). Runs until the
/// message loop ends; the error says why there is no window.
pub fn inhibit_shutdown(on_shutdown: impl Fn()) -> Result<(), String> {
    let callback: &dyn Fn() = &on_shutdown;
    // SAFETY: only the lifetime is erased; the pointer is cleared (by `Registered`) before `on_shutdown` is dropped.
    let callback: *const (dyn Fn() + 'static) = unsafe { std::mem::transmute(callback) };
    ON_SHUTDOWN.with(|c| c.set(Some(callback)));
    let _registered = Registered;
    let class = wide(CLASS);
    // SAFETY: this module's own executable.
    let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
    // SAFETY: an all-zero WNDCLASSW is valid plain data; the fields used are set below.
    let mut wc: WNDCLASSW = unsafe { std::mem::zeroed() };
    wc.lpfnWndProc = Some(window_proc);
    wc.hInstance = instance;
    wc.lpszClassName = class.as_ptr();
    // SAFETY: a filled class whose strings live for the process (the class name is copied).
    if unsafe { RegisterClassW(&wc) } == 0 {
        return Err(format!(
            "cannot register the session-end window: {}",
            std::io::Error::last_os_error()
        ));
    }
    let title = wide("Kodare session end");
    // SAFETY: the class registered above; a hidden top-level window (no WS_VISIBLE, no parent).
    let hwnd = unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            title.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        )
    };
    if hwnd.is_null() {
        return Err(format!(
            "cannot create the session-end window: {}",
            std::io::Error::last_os_error()
        ));
    }
    // SAFETY: an all-zero MSG is valid plain data.
    let mut msg: MSG = unsafe { std::mem::zeroed() };
    // SAFETY: this thread's message loop; GetMessageW returns 0 at WM_QUIT and -1 on an error.
    while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
        // SAFETY: a message GetMessageW filled.
        unsafe {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}
