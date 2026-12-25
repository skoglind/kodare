//! Desktop notifications.
//! - In Kodare.app the user notification centre, which asks the user for permission once; a "no" is
//!   respected, without a fallback.
//! - Outside a bundle, or when the centre refuses the app with an error (a signature it does not
//!   accept), AppleScript through `osascript`: shown under "Script Editor", and a click does not
//!   reach Kodare. The text is passed as arguments, never spliced into the script.
//! - Neither way has been tried on a Mac.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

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

use crate::proc::{self, Spec};

const OSASCRIPT: &str = "/usr/bin/osascript";
const SCRIPT_WITHIN: Duration = Duration::from_secs(60);
/// The title and the text are its arguments.
const SCRIPT: [&str; 3] = [
    "on run argv",
    "display notification (item 2 of argv) with title \"Kodare\" subtitle (item 1 of argv)",
    "end run",
];
/// Click handlers kept; older ones are forgotten.
const KEEP_CLICKS: usize = 64;

type OnClick = Box<dyn Fn(u32) + Send>;

/// By notification id.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    Centre,
    /// Without a click.
    Script,
    Nothing,
}

/// `identifier`: None outside a bundle.
fn route(identifier: Option<&str>, state: u8) -> Route {
    match (identifier, state) {
        (None, _) | (_, UNAVAILABLE) => Route::Script,
        (_, DENIED) => Route::Nothing,
        _ => Route::Centre,
    }
}

/// Set when Kodare runs as an app bundle (`….app`).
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

/// Calls the click handler, once.
fn clicked(id: u32) {
    let handler = lock(&CLICKS).as_mut().and_then(|m| m.remove(&id));
    if let Some(on_click) = handler {
        on_click(id);
    }
}

/// With Kodare's delegate, set once.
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

/// Through the centre.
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

/// Once; the notifications posted meanwhile wait for the answer.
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

/// Each once, whoever drains first.
fn flush_waiting(state: u8) {
    let waiting = std::mem::take(&mut *lock(&WAITING));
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

/// Without a click.
fn script(summary: &str, body: &str) -> Result<(), String> {
    let options: Vec<&str> = SCRIPT.iter().flat_map(|line| ["-e", *line]).collect();
    let args = proc::args(&options, &[summary.as_ref(), body.as_ref()]);
    // Not waited for: osascript takes a moment to start.
    proc::start_detached(&Spec::new(OSASCRIPT, args, Path::new(""), SCRIPT_WITHIN, 0))
        .map_err(|e| e.to_string())
}

/// One counter for the ids.
#[derive(Default)]
pub struct Notifier {
    next: AtomicU32,
}

impl Notifier {
    /// Returns the notification's id. `on_click` is called through the centre only. The error says
    /// why it could not be posted.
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
                    let mut clicks = lock(&CLICKS);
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
                        lock(&WAITING).push((id, summary.to_owned(), body.to_owned()));
                        ask_permission();
                    }
                    Err(ASKING) => {
                        lock(&WAITING).push((id, summary.to_owned(), body.to_owned()));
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
