//! The system's light/dark preference on macOS (TASK-000023, TASK-000122, PLAT-13): `AppleInterfaceStyle` in the
//! global defaults domain ("Dark" in dark mode, absent in light mode; with "Auto" it follows the current mode), read
//! through `NSUserDefaults`, and passed on in the portal's numbers (1 prefer dark, 2 prefer light), so
//! `appearance.rs` resolves the theme unchanged.
//!
//! A change is heard at once: the system posts `AppleInterfaceThemeChangedNotification` on the distributed
//! notification centre when the mode changes; an observer on the main queue (the app's run loop delivers it) wakes
//! this thread, which reads the preference then and once more a moment later (the defaults may lag behind the
//! notification). A slow poll stays as the fallback, should the notification not arrive (it is not documented API).
//!
//! Not run on a Mac yet (built and checked without one).

use std::ptr::NonNull;
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2_foundation::{
    NSDistributedNotificationCenter, NSNotification, NSOperationQueue, NSString, NSUserDefaults,
};

/// How often the preference is read when no notification comes.
const POLL: Duration = Duration::from_secs(10);
/// The second read after a notification.
const SETTLE: Duration = Duration::from_millis(500);
/// The notification macOS posts when the light/dark mode changes.
const THEME_CHANGED: &str = "AppleInterfaceThemeChangedNotification";

/// The portal's number for an `AppleInterfaceStyle` value.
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

/// Wakes `wake` on each `AppleInterfaceThemeChangedNotification`; the observer stays for the app's life.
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

/// Follows the preference for the app's life (blocking: run it on a thread of its own): `on_value` gets the value now
/// and every change; `answered` hears once the first read is done. Never returns an error on macOS.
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
            // The observer's sender is kept by the leaked block, so this does not happen; the poll goes on.
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                std::thread::sleep(POLL);
                check(&mut last);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dark_is_one_and_anything_else_is_light() {
        assert_eq!(color_scheme_of_style(Some("Dark")), 1);
        assert_eq!(color_scheme_of_style(None), 2);
        assert_eq!(color_scheme_of_style(Some("Light")), 2);
    }
}
