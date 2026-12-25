//! A logind delay inhibitor holds the shutdown until Kodare's close has run, at most logind's
//! `InhibitDelayMaxSec` (5 s by default). A shutdown started outside the session reaches Kodare as
//! SIGTERM (`session_end.rs`).

use kodare_terminals::platform::session_bus::next;

/// Only shutdown, only delayed: never blocked.
pub fn inhibit_args() -> (&'static str, &'static str, &'static str, &'static str) {
    (
        "shutdown",
        "Kodare",
        "Saving the open projects' state",
        "delay",
    )
}

/// Calls `on_shutdown` when the session ends. Runs until the bus goes away; the error says why
/// there is no inhibitor.
pub fn inhibit_shutdown(on_shutdown: impl Fn()) -> Result<(), String> {
    inhibit(on_shutdown).map_err(|e| format!("logind: {e}"))
}

fn inhibit(on_shutdown: impl Fn()) -> zbus::Result<()> {
    let (manager, mut signals) = zbus::block_on(async {
        let bus = zbus::Connection::system().await?;
        let manager = zbus::Proxy::new_owned(
            bus,
            "org.freedesktop.login1",
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
        )
        .await?;
        // Subscribed before the inhibitor is taken, so no PrepareForShutdown is missed.
        let signals = manager.receive_signal("PrepareForShutdown").await?;
        zbus::Result::Ok((manager, signals))
    })?;
    let take = || {
        zbus::block_on(manager.call::<_, _, zbus::OwnedFd>("Inhibit", &inhibit_args()))
            .map_err(|e| {
                crate::diag_warn!(
                    "session-end",
                    "kodare: logind refused the shutdown inhibitor: {e}"
                )
            })
            .ok()
    };
    let mut lock = take();
    while let Some(message) = next(&mut signals) {
        match message.body().deserialize::<bool>() {
            // The inhibitor is kept until the process exits: that releases it, after the close.
            Ok(true) => on_shutdown(),
            Ok(false) if lock.is_none() => lock = take(),
            _ => {}
        }
    }
    drop(lock);
    Ok(())
}
