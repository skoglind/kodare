//! The macOS application around the windows (TASK-000122, PLAT-13; macOS only, no Linux counterpart): the menu bar
//! and the quit path.
//!
//! - [`menu`]: Kodare's own menu bar instead of Tauri's default one. The app menu (About, Services, Hide, Quit), Edit
//!   (undo, cut, copy, paste, select all: WKWebView's text fields and the terminals' native copy and paste need these
//!   key equivalents) and Window (minimize, zoom). Left out on purpose: Tauri's "Close Window" (Cmd+W, the Documents
//!   tab's key in Kodare) and "Enter Full Screen" (Ctrl+Cmd+F, Kodare's own fullscreen key); the page's shortcuts
//!   (`src/ui/shortcuts.ts`) handle those.
//! - [`watch_quit`]: Cmd+Q, the app menu's and the Dock's Quit, AppleScript's `quit` and a logout all end in
//!   `NSApp terminate:`, which asks the application delegate's `applicationShouldTerminate:`. tao's delegate has no
//!   such method (only `applicationWillTerminate:`, where it is too late to ask), so the app would end without the
//!   close handshake: no flush, no questions about unsaved documents. The method is added to tao's delegate class at
//!   start and answers through [`crate::window::quit_requested`]: a user's quit becomes the main window's close
//!   request (the handshake; its end quits the app) and the quit is cancelled for now; a logout, restart or shutdown
//!   (the quit event's `kAEQuitReason`) runs the session-end close and answers "later", then "yes" once the close has
//!   finished — or the session-end watchdog ends the process. Once the close has run, the answer is "now".
//!
//! Not run on a Mac yet (built and checked without one): the selector's type encoding, the Apple event attribute and
//! the "later" reply are from Apple's documentation (QA1134 for the quit reason).

use std::sync::OnceLock;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::NSApplication;
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime};

use crate::window::{CloseCoordinator, QuitReply};

/// Kodare's menu bar on macOS (see the module).
pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let about = AboutMetadata {
        name: Some("Kodare".into()),
        version: Some(crate::KODARE_VERSION.into()),
        ..Default::default()
    };
    let app_menu = Submenu::with_items(
        app,
        "Kodare",
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}

/// `NSApplicationTerminateReply`'s values.
const TERMINATE_CANCEL: usize = 0;
const TERMINATE_NOW: usize = 1;
const TERMINATE_LATER: usize = 2;

/// A four-character code as the Apple Event Manager keeps it.
const fn four_cc(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

/// `kAEQuitReason`: the quit event's attribute that says why (absent for Cmd+Q and the menus).
const QUIT_REASON: u32 = four_cc(b"why?");

/// The quit reasons of a session end: `kAELogOut`, `kAEReallyLogOut`, `kAEShowRestartDialog`, `kAERestart`,
/// `kAEShowShutdownDialog`, `kAEShutDown`.
const SESSION_END_REASONS: [u32; 6] = [
    four_cc(b"logo"),
    four_cc(b"rlgo"),
    four_cc(b"rrst"),
    four_cc(b"rest"),
    four_cc(b"rsdn"),
    four_cc(b"shut"),
];

/// Whether a quit with `reason` (the quit event's `kAEQuitReason`, None without one) ends the session.
pub fn is_session_end(reason: Option<u32>) -> bool {
    reason.is_some_and(|r| SESSION_END_REASONS.contains(&r))
}

/// The quit reason of the Apple event being handled now, if any.
fn current_quit_reason() -> Option<u32> {
    let event: Retained<NSAppleEventDescriptor> =
        NSAppleEventManager::sharedAppleEventManager().currentAppleEvent()?;
    // SAFETY: `attributeDescriptorForKeyword:` takes an `AEKeyword` (a four-character code, UInt32) and returns an
    // autoreleased descriptor or nil.
    let reason: Option<Retained<NSAppleEventDescriptor>> =
        unsafe { msg_send![&*event, attributeDescriptorForKeyword: QUIT_REASON] };
    reason.map(|r| r.enumCodeValue())
}

type Handler = Box<dyn Fn(bool) -> QuitReply + Send + Sync>;

/// What `applicationShouldTerminate:` asks (set once by [`watch_quit`]).
static HANDLER: OnceLock<Handler> = OnceLock::new();

/// `-[TaoAppDelegate applicationShouldTerminate:]`, added by [`watch_quit`].
extern "C-unwind" fn should_terminate(
    _this: *mut AnyObject,
    _cmd: Sel,
    _sender: *mut AnyObject,
) -> usize {
    let Some(handler) = HANDLER.get() else {
        return TERMINATE_NOW;
    };
    match handler(is_session_end(current_quit_reason())) {
        QuitReply::Now => TERMINATE_NOW,
        QuitReply::Cancel => TERMINATE_CANCEL,
        QuitReply::Later => TERMINATE_LATER,
    }
}

/// How long a "later" answer waits for the session-end close before answering "yes" anyway (the window module's
/// deadline, with room for the final save).
const LATER_WITHIN: Duration = Duration::from_secs(5);

/// Routes the app's quit through the close handshake (see the module). Call once on the main thread, after the event
/// loop is up (in `setup`). The error says why the quit still bypasses the handshake.
pub fn watch_quit<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let delegate = NSApplication::sharedApplication(mtm)
        .delegate()
        .ok_or("the application has no delegate")?;
    let object: &AnyObject = delegate.as_ref();
    let class: &AnyClass = object.class();
    let handle = app.clone();
    let handler: Handler = Box::new(move |session_end| {
        let reply = crate::window::quit_requested(&handle, session_end);
        if reply == QuitReply::Later {
            answer_when_closed(handle.clone());
        }
        reply
    });
    if HANDLER.set(handler).is_err() {
        return Err("already installed".into());
    }
    let method: extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize =
        should_terminate;
    // SAFETY: the function has the selector's signature (`- (NSApplicationTerminateReply)
    // applicationShouldTerminate:(NSApplication *)sender`: an NSUInteger, encoded "Q", from self, _cmd and an
    // object); the runtime calls it through a pointer of that type only.
    let added = unsafe {
        objc2::ffi::class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<
                extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize,
                Imp,
            >(method),
            c"Q@:@".as_ptr(),
        )
    };
    if added.as_bool() {
        Ok(())
    } else {
        Err(format!(
            "{} already answers applicationShouldTerminate:",
            class.name().to_string_lossy()
        ))
    }
}

/// After a "later" answer: "yes" once the session-end close has finished (or [`LATER_WITHIN`] has passed), so AppKit
/// goes on with the logout. Waits on a thread of its own; answers on the main thread.
fn answer_when_closed<R: Runtime>(app: AppHandle<R>) {
    let _ = std::thread::Builder::new()
        .name("kodare-quit".into())
        .spawn(move || {
            let start = Instant::now();
            while !app.state::<CloseCoordinator>().is_finished() && start.elapsed() < LATER_WITHIN {
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = app.run_on_main_thread(|| {
                if let Some(mtm) = MainThreadMarker::new() {
                    NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(true);
                }
            });
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_logout_restart_or_shutdown_ends_the_session_and_cmd_q_does_not() {
        assert_eq!(QUIT_REASON, 0x7768_793f);
        assert!(is_session_end(Some(four_cc(b"logo"))));
        assert!(is_session_end(Some(four_cc(b"shut"))));
        assert!(!is_session_end(None));
        assert!(!is_session_end(Some(four_cc(b"quit"))));
    }
}
