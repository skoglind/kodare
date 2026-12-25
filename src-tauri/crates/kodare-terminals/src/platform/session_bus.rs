//! The user's session bus, for calls that end: a program on it may hang and never answer.
//!
//! zbus is async only; `zbus::block_on` runs a call to its end. The thread that made a connection also does the
//! connection's work while it is inside `block_on`. So nothing that Kodare calls back runs inside one, where a call of
//! its own would panic; and a method that Kodare serves never blocks, nor is a lock it takes held over a call.

use std::time::Duration;

use zbus::connection::Builder;
use zbus::export::futures_core::Stream;

/// For what another program does at once, such as showing a notification.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(10);

/// Each call on the connection fails after `limit`. Signals are waited for without one.
pub fn within(limit: Duration) -> Builder<'static> {
    Builder::session().method_timeout(limit)
}

/// The next message; None when the connection has ended.
pub fn next<S: Stream + Unpin>(messages: &mut S) -> Option<S::Item> {
    zbus::block_on(std::future::poll_fn(|cx| {
        std::pin::Pin::new(&mut *messages).poll_next(cx)
    }))
}
