//! The session ends: logout, shutdown or a signal (gap assessment S-B5, T-P10-02, D-141).
//!
//! SIGTERM (systemd stopping the session, `kill`), SIGHUP (the terminal Kodare was started from is gone) and SIGINT
//! (Ctrl+C there) no longer end Kodare on the spot: they run the close path with a deadline
//! ([`crate::window::session_end`]), so `app.json` and the projects' state are written. The handler only writes the
//! signal's number to a pipe (async-signal-safe); a thread reads it and does the work.
//!
//! Shutdown: a logind delay inhibitor holds the shutdown until the same close has run ([`crate::platform::shutdown`]).
//! Logout has no such signal natively: KDE either closes the window (the normal close) or systemd sends SIGTERM (manual
//! check S-B6). In a Flatpak the Inhibit portal's session monitor runs the close at logout instead (TASK-000046).
//!
//! Windows (TASK-000132) has no POSIX signals, so nothing here is installed there: a logout or shutdown reaches the
//! app as `WM_QUERYENDSESSION` / `WM_ENDSESSION` ([`crate::platform::shutdown`] runs the same close), `taskkill` without
//! `/F` closes the window (the normal close path), and `taskkill /F` cannot be caught on any system. A console's
//! Ctrl+C (only a development build started from one has a console) still ends the process at once.

#[cfg(unix)]
use std::io::Read;

use tauri::{AppHandle, Runtime};

/// The signals that end the session gracefully.
#[cfg(unix)]
pub const SIGNALS: [libc::c_int; 3] = [libc::SIGTERM, libc::SIGHUP, libc::SIGINT];

/// A readable name for `signal`.
#[cfg(unix)]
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
#[cfg(unix)]
pub fn watch_signals(
    signals: &[libc::c_int],
    mut on_signal: impl FnMut(libc::c_int) + Send + 'static,
) -> std::io::Result<()> {
    let (read_end, write_end) = crate::platform::pipe::cloexec_pipe(false)?;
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

/// Starts the signal handling and the session-end inhibitor (logind, or the portal in a Flatpak) for the app (from `setup`). Failures are logged: Kodare then
/// ends on these signals as before.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(unix)]
    watch_session_signals(app);
    let handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("kodare-session-end".into())
        .spawn(move || {
            let shutdown = || crate::window::session_end(&handle, "shutdown");
            if let Err(e) = crate::platform::shutdown::inhibit_shutdown(shutdown) {
                crate::diag_warn!("session-end", "kodare: no session-end inhibitor ({e})");
            }
        });
}

/// [`SIGNALS`] run the close path with a deadline (Unix: Windows has no signals, see the module's notes).
#[cfg(unix)]
fn watch_session_signals<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    if let Err(e) = watch_signals(&SIGNALS, move |signal| {
        crate::window::session_end(&handle, signal_name(signal));
    }) {
        crate::diag_warn!(
            "session-end",
            "kodare: cannot handle SIGTERM; a logout may lose unsaved state: {e}"
        );
    }
}
