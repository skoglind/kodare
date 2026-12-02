//! The session-end inhibitor (S-B5, T-P10-02, D-141; moved here in T-INV-84): a logind delay inhibitor
//! (`Inhibit("shutdown", …, "delay")` on the system bus) holds the shutdown until `PrepareForShutdown(true)` has run
//! Kodare's close, at most logind's `InhibitDelayMaxSec` (5 s by default). The signal side is portable and stays in
//! `session_end.rs`; a macOS port would use the application's terminate event instead.

/// The arguments of logind's `Inhibit`: only shutdown, only delayed (never blocked).
pub fn inhibit_args() -> (&'static str, &'static str, &'static str, &'static str) {
    (
        "shutdown",
        "Kodare",
        "Saving the open projects' state",
        "delay",
    )
}

/// Holds a logind delay inhibitor for shutdown and calls `on_shutdown` at `PrepareForShutdown(true)`; takes the
/// inhibitor again when a shutdown is cancelled (`PrepareForShutdown(false)`). Runs until the bus goes away; the error
/// says why there is no inhibitor.
pub fn inhibit_shutdown(on_shutdown: impl Fn()) -> Result<(), String> {
    inhibit(on_shutdown).map_err(|e| e.to_string())
}

fn inhibit(on_shutdown: impl Fn()) -> zbus::Result<()> {
    let bus = zbus::blocking::Connection::system()?;
    let manager = zbus::blocking::Proxy::new(
        &bus,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )?;
    // Subscribed before the inhibitor is taken, so no PrepareForShutdown is missed.
    let signals = manager.receive_signal("PrepareForShutdown")?;
    let take = || {
        manager
            .call::<_, _, zbus::zvariant::OwnedFd>("Inhibit", &inhibit_args())
            .map_err(|e| {
                crate::diag_warn!(
                    "session-end",
                    "kodare: logind refused the shutdown inhibitor: {e}"
                )
            })
            .ok()
    };
    let mut lock = take();
    for message in signals {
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
