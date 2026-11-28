//! The session ends: logout, shutdown or a signal (gap assessment S-B5, T-P10-02, D-141).
//!
//! SIGTERM (systemd stopping the session, `kill`), SIGHUP (the terminal Kodare was started from is gone) and SIGINT
//! (Ctrl+C there) no longer end Kodare on the spot: they run the close path with a deadline
//! ([`crate::window::session_end`]), so `app.json` and the projects' state are written. The handler only writes the
//! signal's number to a pipe (async-signal-safe); a thread reads it and does the work.
//!
//! Shutdown: a logind delay inhibitor (`Inhibit("shutdown", …, "delay")` on the system bus) holds the shutdown until
//! `PrepareForShutdown(true)` has run the same close, at most logind's `InhibitDelayMaxSec` (5 s by default). Logout
//! has no such signal: KDE either closes the window (the normal close) or systemd sends SIGTERM (manual check S-B6).

use std::io::Read;
use std::os::fd::{FromRawFd, OwnedFd};

use tauri::{AppHandle, Runtime};

/// The signals that end the session gracefully.
pub const SIGNALS: [libc::c_int; 3] = [libc::SIGTERM, libc::SIGHUP, libc::SIGINT];

/// A readable name for `signal`.
pub fn signal_name(signal: libc::c_int) -> &'static str {
    match signal {
        libc::SIGTERM => "SIGTERM",
        libc::SIGHUP => "SIGHUP",
        libc::SIGINT => "SIGINT",
        libc::SIGUSR1 => "SIGUSR1",
        _ => "a signal",
    }
}

/// Installs handlers for `signals` and calls `on_signal` with each one received, on a thread of its own.
pub fn watch_signals(
    signals: &[libc::c_int],
    mut on_signal: impl FnMut(libc::c_int) + Send + 'static,
) -> std::io::Result<()> {
    let mut fds = [0; 2];
    // SAFETY: `fds` has room for the two descriptors pipe2 writes.
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: pipe2 succeeded; each descriptor is owned once.
    let (read_end, write_end) =
        unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    // The write end lives as long as the process: a handler may run at any time.
    let write_fd = std::os::fd::IntoRawFd::into_raw_fd(write_end);
    for &signal in signals {
        let byte = signal as u8;
        // SAFETY: the action only calls write(2) on a descriptor that is never closed: async-signal-safe.
        unsafe {
            signal_hook_registry::register(signal, move || {
                let _ = libc::write(write_fd, std::ptr::addr_of!(byte).cast(), 1);
            })
        }?;
    }
    let mut reader = std::fs::File::from(read_end);
    std::thread::Builder::new()
        .name("kodare-signals".into())
        .spawn(move || {
            let mut byte = [0u8; 1];
            while let Ok(1) = reader.read(&mut byte) {
                on_signal(libc::c_int::from(byte[0]));
            }
        })?;
    Ok(())
}

/// Starts the signal handling and the logind inhibitor for the app (from `setup`). Failures are logged: Kodare then
/// ends on these signals as before.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    if let Err(e) = watch_signals(&SIGNALS, move |signal| {
        crate::window::session_end(&handle, signal_name(signal));
    }) {
        eprintln!("kodare: cannot handle SIGTERM; a logout may lose unsaved state: {e}");
    }
    let handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("kodare-logind".into())
        .spawn(move || {
            if let Err(e) = inhibit_shutdown(|| crate::window::session_end(&handle, "shutdown")) {
                eprintln!("kodare: no shutdown inhibitor (logind): {e}");
            }
        });
}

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
/// inhibitor again when a shutdown is cancelled (`PrepareForShutdown(false)`). Runs until the bus goes away.
fn inhibit_shutdown(on_shutdown: impl Fn()) -> zbus::Result<()> {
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
            .map_err(|e| eprintln!("kodare: logind refused the shutdown inhibitor: {e}"))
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
