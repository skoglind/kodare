//! Kodare's menu bar and the quit path.
//! - The menu leaves out Tauri's "Close Window" (Cmd+W) and "Enter Full Screen" (Ctrl+Cmd+F): both
//!   are the page's own keys.
//! - Every quit (Cmd+Q, the Dock, AppleScript, a logout) ends in `NSApp terminate:`, which asks the
//!   delegate's `applicationShouldTerminate:`. tao's delegate has none, so the app would end
//!   without the close handshake; the method is added to its class at start.
//! - Untried on a Mac: the selector's type encoding, the Apple event attribute and the "later"
//!   reply are from Apple's documentation (QA1134 for the quit reason).

use std::sync::OnceLock;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::NSApplication;
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

use super::{Callbacks, QuitReply};

/// Between two looks at whether the session-end close has finished.
const CLOSE_POLL: Duration = Duration::from_millis(50);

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

/// `kAEQuitReason`: the quit event's attribute that says why; absent for Cmd+Q and the menus.
const QUIT_REASON: u32 = four_cc(b"why?");

/// `kAELogOut`, `kAEReallyLogOut`, `kAEShowRestartDialog`, `kAERestart`, `kAEShowShutdownDialog`,
/// `kAEShutDown`.
const SESSION_END_REASONS: [u32; 6] = [
    four_cc(b"logo"),
    four_cc(b"rlgo"),
    four_cc(b"rrst"),
    four_cc(b"rest"),
    four_cc(b"rsdn"),
    four_cc(b"shut"),
];

/// `reason`: the quit event's `kAEQuitReason`.
pub fn is_session_end(reason: Option<u32>) -> bool {
    reason.is_some_and(|r| SESSION_END_REASONS.contains(&r))
}

/// Of the Apple event being handled now, if any.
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

/// Set once by [`watch_quit`].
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

/// Then "yes" is answered anyway: the window module's deadline, with room for the final save.
const LATER_WITHIN: Duration = Duration::from_secs(5);

/// Call once on the main thread, after the event loop is up. The error says why the quit still
/// bypasses the handshake.
pub fn watch_quit(app: &AppHandle, callbacks: &Callbacks) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let delegate = NSApplication::sharedApplication(mtm)
        .delegate()
        .ok_or("the application has no delegate")?;
    let object: &AnyObject = delegate.as_ref();
    let class: &AnyClass = object.class();
    let handle = app.clone();
    let (quit_requested, close_finished) = (callbacks.quit_requested, callbacks.close_finished);
    let handler: Handler = Box::new(move |session_end| {
        let reply = quit_requested(&handle, session_end);
        if reply == QuitReply::Later {
            answer_when_closed(handle.clone(), close_finished);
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

/// After a "later" answer: "yes" once the session-end close has finished or [`LATER_WITHIN`] has
/// passed, so AppKit goes on with the logout. Waits on a thread of its own, answers on the main
/// thread.
fn answer_when_closed(app: AppHandle, close_finished: fn(&AppHandle) -> bool) {
    let _ = std::thread::Builder::new()
        .name("kodare-quit".into())
        .spawn(move || {
            let start = Instant::now();
            while !close_finished(&app) && start.elapsed() < LATER_WITHIN {
                std::thread::sleep(CLOSE_POLL);
            }
            let _ = app.run_on_main_thread(|| {
                if let Some(mtm) = MainThreadMarker::new() {
                    NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(true);
                }
            });
        });
}
