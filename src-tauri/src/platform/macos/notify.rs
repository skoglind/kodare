//! Desktop notifications on macOS (TASK-000023, TASK-000122, PLAT-13).
//!
//! - In Kodare.app (a bundle with an identifier): the user notification centre (`UNUserNotificationCenter`). The
//!   first notification asks for permission (macOS asks the user once; System Settings › Notifications › Kodare
//!   holds the answer); the notification shows as Kodare's, with its title and text, no sound. A click calls the
//!   notification's `on_click` (the centre's delegate, `didReceiveNotificationResponse`), so it opens the decision as
//!   on Linux; one posted while Kodare is in front shows too (`willPresentNotification`: banner and list).
//! - Elsewhere (a development binary outside a bundle: the centre needs one), or when the centre refuses the app
//!   (the authorisation fails with an error rather than the user's "no" — e.g. a signature it does not accept):
//!   AppleScript's `display notification` through `/usr/bin/osascript`, as in stage 1. That one shows under
//!   "Script Editor" and its click does not reach Kodare. The text is passed as arguments, never spliced into the
//!   script.
//!
//! The user's "no" is respected: nothing is shown and no fallback is tried. Focus modes apply as for any app.
//!
//! Not run on a Mac yet (built and checked without one).

use std::collections::HashMap;
use std::process::{Command, Stdio};

use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

const OSASCRIPT: &str = "/usr/bin/osascript";
/// The script: the title and the text are its arguments.
const SCRIPT: [&str; 3] = [
    "on run argv",
    "display notification (item 2 of argv) with title \"Kodare\" subtitle (item 1 of argv)",
    "end run",
];
/// How many notifications' click handlers are kept (older ones are forgotten; the notification centre keeps at most
/// a few per app on screen anyway).
const KEEP_CLICKS: usize = 64;

type OnClick = Box<dyn Fn(u32) + Send>;

/// The click handlers of the notifications posted through the centre, by id.
static CLICKS: Mutex<Option<HashMap<u32, OnClick>>> = Mutex::new(None);

/// The centre's state for this process.
const UNKNOWN: u8 = 0;
const ASKING: u8 = 1;
const ALLOWED: u8 = 2;
const DENIED: u8 = 3;
const UNAVAILABLE: u8 = 4;
static STATE: AtomicU8 = AtomicU8::new(UNKNOWN);

/// Notifications that wait for the answer to the permission request.
static WAITING: Mutex<Vec<(u32, String, String)>> = Mutex::new(Vec::new());

/// How a notification is posted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// The user notification centre.
    Centre,
    /// AppleScript (no click).
    Script,
    /// Nothing: the user turned Kodare's notifications off.
    Nothing,
}

/// The route for a bundle with `identifier` (None outside one) and the centre's `state`.
fn route(identifier: Option<&str>, state: u8) -> Route {
    match (identifier, state) {
        (None, _) | (_, UNAVAILABLE) => Route::Script,
        (_, DENIED) => Route::Nothing,
        _ => Route::Centre,
    }
}

/// The main bundle's identifier when Kodare runs as an app bundle (`….app`).
fn bundle_identifier() -> Option<String> {
    static ID: OnceLock<Option<String>> = OnceLock::new();
    ID.get_or_init(|| {
        let bundle = NSBundle::mainBundle();
        let in_app = bundle.bundlePath().to_string().ends_with(".app");
        let id = bundle.bundleIdentifier().map(|s| s.to_string());
        id.filter(|id| in_app && !id.is_empty())
    })
    .clone()
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; the class has no instance variables and is used from any
    // thread (the centre calls its delegate on a queue of its own).
    #[unsafe(super(NSObject))]
    #[thread_kind = AllocAnyThread]
    #[name = "KodareNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            handler: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            handler
                .call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            handler: &DynBlock<dyn Fn()>,
        ) {
            let identifier = response.notification().request().identifier().to_string();
            if let Ok(id) = identifier.parse::<u32>() {
                clicked(id);
            }
            handler.call(());
        }
    }
);

impl Delegate {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(());
        // SAFETY: NSObject's init.
        unsafe { msg_send![super(this), init] }
    }
}

/// Calls the click handler of notification `id` (once).
fn clicked(id: u32) {
    let handler = CLICKS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_mut()
        .and_then(|m| m.remove(&id));
    if let Some(on_click) = handler {
        on_click(id);
    }
}

/// The centre, with Kodare's delegate set (once).
fn centre() -> Retained<UNUserNotificationCenter> {
    let centre = UNUserNotificationCenter::currentNotificationCenter();
    static DELEGATE: OnceLock<()> = OnceLock::new();
    DELEGATE.get_or_init(|| {
        let delegate = Delegate::new();
        centre.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The centre holds its delegate weakly: this one lives as long as the app.
        std::mem::forget(delegate);
    });
    centre
}

/// Posts one notification through the centre.
fn post(id: u32, summary: &str, body: &str) {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(summary));
    content.setBody(&NSString::from_str(body));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&id.to_string()),
        &content,
        None,
    );
    let summary = summary.to_owned();
    let body = body.to_owned();
    let done = RcBlock::new(move |error: *mut NSError| {
        if !error.is_null() {
            // Refused after all (e.g. the user turned notifications off meanwhile): logged; not shown twice.
            // SAFETY: a non-null NSError from the centre.
            let text = unsafe { &*error }.localizedDescription().to_string();
            crate::diag_warn!(
                "notify",
                "kodare: the notification centre did not show \"{summary}\" ({text}); {} characters of text",
                body.len()
            );
        }
    });
    centre().addNotificationRequest_withCompletionHandler(&request, Some(&done));
}

/// Asks for permission once; the notifications posted meanwhile wait for the answer.
fn ask_permission() {
    let done = RcBlock::new(move |granted: Bool, error: *mut NSError| {
        let state = if granted.as_bool() {
            ALLOWED
        } else if error.is_null() {
            DENIED
        } else {
            UNAVAILABLE
        };
        STATE.store(state, Ordering::SeqCst);
        if state == UNAVAILABLE {
            // SAFETY: a non-null NSError from the centre.
            let text = unsafe { &*error }.localizedDescription().to_string();
            crate::diag_warn!(
                "notify",
                "kodare: the notification centre refused Kodare ({text}); notifications go through AppleScript"
            );
        }
        flush_waiting(state);
    });
    centre()
        .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &done);
}

/// Posts the notifications that waited for the permission's answer `state` (each once, whoever drains first).
fn flush_waiting(state: u8) {
    let waiting = std::mem::take(&mut *WAITING.lock().unwrap_or_else(PoisonError::into_inner));
    for (id, summary, body) in waiting {
        match state {
            ALLOWED => post(id, &summary, &body),
            UNAVAILABLE => {
                let _ = script(&summary, &body);
            }
            _ => {}
        }
    }
}

/// AppleScript's notification (see the module).
fn script(summary: &str, body: &str) -> Result<(), String> {
    let mut command = Command::new(OSASCRIPT);
    for line in SCRIPT {
        command.arg("-e").arg(line);
    }
    command
        .arg("--")
        .arg(summary)
        .arg(body)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (key, value) in crate::child_env::current() {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    let mut child = command.spawn().map_err(|e| format!("{OSASCRIPT}: {e}"))?;
    // Reaped off the caller's thread: osascript takes a moment to start.
    let _ = std::thread::Builder::new()
        .name("kodare-notify".into())
        .spawn(move || {
            let _ = child.wait();
        });
    Ok(())
}

/// Posts notifications; one counter for their ids.
#[derive(Default)]
pub struct Notifier {
    next: AtomicU32,
}

impl Notifier {
    /// Shows one notification; its id (a counter). `on_click` is called when the user clicks it — through the
    /// centre only (see the module). The error says why it could not be posted.
    pub fn send(
        &self,
        summary: &str,
        body: &str,
        on_click: impl Fn(u32) + Send + 'static,
    ) -> Result<u32, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let identifier = bundle_identifier();
        match route(identifier.as_deref(), STATE.load(Ordering::SeqCst)) {
            Route::Script => script(summary, body)?,
            Route::Nothing => {
                return Err(
                    "Kodare's notifications are off in System Settings › Notifications".into(),
                )
            }
            Route::Centre => {
                {
                    let mut clicks = CLICKS.lock().unwrap_or_else(PoisonError::into_inner);
                    let map = clicks.get_or_insert_with(HashMap::new);
                    if map.len() >= KEEP_CLICKS {
                        let oldest = map.keys().min().copied();
                        if let Some(oldest) = oldest {
                            map.remove(&oldest);
                        }
                    }
                    map.insert(id, Box::new(on_click));
                }
                match STATE.compare_exchange(UNKNOWN, ASKING, Ordering::SeqCst, Ordering::SeqCst) {
                    // The first notification: ask, and post it with the answer.
                    Ok(_) => {
                        WAITING
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner)
                            .push((id, summary.to_owned(), body.to_owned()));
                        ask_permission();
                    }
                    Err(ASKING) => {
                        WAITING
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner)
                            .push((id, summary.to_owned(), body.to_owned()));
                        // The answer may have come between the look and the push.
                        let now = STATE.load(Ordering::SeqCst);
                        if now != ASKING {
                            flush_waiting(now);
                        }
                    }
                    Err(_) => post(id, summary, body),
                }
            }
        }
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_centre_in_a_bundle_unless_it_refused_and_nothing_after_the_users_no() {
        assert_eq!(route(None, UNKNOWN), Route::Script);
        assert_eq!(route(Some("app.kodare.Kodare"), UNKNOWN), Route::Centre);
        assert_eq!(route(Some("app.kodare.Kodare"), ALLOWED), Route::Centre);
        assert_eq!(route(Some("app.kodare.Kodare"), DENIED), Route::Nothing);
        assert_eq!(route(Some("app.kodare.Kodare"), UNAVAILABLE), Route::Script);
    }
}
