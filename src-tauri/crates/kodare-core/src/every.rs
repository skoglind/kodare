//! What a thread looks at again and again.

use std::any::Any;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::Duration;

/// Looks, and then again after each `pause`, while `goes_on`. A look that panics is not the end of the others: the first
/// in a row is logged with `what` it looks at.
pub fn every(what: &str, pause: Duration, goes_on: impl Fn() -> bool, mut look: impl FnMut()) {
    let mut failed = false;
    while goes_on() {
        let seen = catch_unwind(AssertUnwindSafe(&mut look));
        if let (Err(why), false) = (&seen, failed) {
            let why = text(why.as_ref());
            crate::diag_warn!("panic", "kodare: {what} failed, and is tried again: {why}");
        }
        failed = seen.is_err();
        std::thread::sleep(pause);
    }
}

fn text(why: &(dyn Any + Send)) -> &str {
    let owned = || why.downcast_ref::<String>().map(String::as_str);
    why.downcast_ref::<&str>()
        .copied()
        .or_else(owned)
        .unwrap_or("no reason given")
}
