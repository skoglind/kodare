//! The light/dark preference: `AppleInterfaceStyle` ("Dark", or absent in light mode), in the
//! portal's numbers. `AppleInterfaceThemeChangedNotification` tells of a change; the defaults may
//! lag behind it, so the value is read then and once more a moment later. The notification is not
//! documented API, so a slow poll stays.

use std::ptr::NonNull;
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2_foundation::{
    NSDistributedNotificationCenter, NSNotification, NSOperationQueue, NSString, NSUserDefaults,
};

/// When no notification comes.
const POLL: Duration = Duration::from_secs(10);
/// The second read after a notification.
const SETTLE: Duration = Duration::from_millis(500);
/// Posted when the light/dark mode changes.
const THEME_CHANGED: &str = "AppleInterfaceThemeChangedNotification";

/// `style`: `AppleInterfaceStyle`'s value.
pub fn color_scheme_of_style(style: Option<&str>) -> u32 {
    match style {
        Some(s) if s.eq_ignore_ascii_case("dark") => 1,
        _ => 2,
    }
}

fn read() -> u32 {
    let defaults = NSUserDefaults::standardUserDefaults();
    let style = defaults
        .stringForKey(&NSString::from_str("AppleInterfaceStyle"))
        .map(|s| s.to_string());
    color_scheme_of_style(style.as_deref())
}

/// The observer stays for the app's life.
fn observe_theme_changes(wake: mpsc::Sender<()>) {
    let block = RcBlock::new(move |_note: NonNull<NSNotification>| {
        let _ = wake.send(());
    });
    let center = NSDistributedNotificationCenter::defaultCenter();
    let name = NSString::from_str(THEME_CHANGED);
    // SAFETY: a notification name, no object filter, the main queue and a block that only sends on a channel.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(&name),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &block,
        )
    };
    // Kept for the app's life: the observer is removed only when the token goes.
    std::mem::forget(token);
}

/// Blocking, for the app's life. `on_value` gets the value now and every change; `answered` hears
/// once the first read is done. Never returns an error on macOS.
pub fn watch_color_scheme(
    on_value: impl Fn(Option<u32>),
    answered: mpsc::Sender<()>,
) -> Result<(), String> {
    let mut last = read();
    on_value(Some(last));
    let _ = answered.send(());
    drop(answered);
    let (wake, woken) = mpsc::channel();
    observe_theme_changes(wake);
    let check = |last: &mut u32| {
        let now = read();
        if now != *last {
            *last = now;
            on_value(Some(now));
        }
    };
    loop {
        match woken.recv_timeout(POLL) {
            Ok(()) => {
                check(&mut last);
                std::thread::sleep(SETTLE);
                // Notifications that came meanwhile are covered by this read.
                while woken.try_recv().is_ok() {}
                check(&mut last);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => check(&mut last),
            // The observer's sender is kept by the leaked block, so this does not happen; the poll
            // goes on.
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                std::thread::sleep(POLL);
                check(&mut last);
            }
        }
    }
}
