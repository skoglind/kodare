//! T-P10-02 — a signal reaches the close path instead of ending the process (S-B5). SIGUSR1 stands in for SIGTERM:
//! the handling is the same, and the test runner is not at risk should the handler not be installed.
//!
//! Unix: Windows has no signals (its session end is `platform::shutdown`'s window messages, TASK-000132).
#![cfg(unix)]

use std::sync::mpsc;
use std::time::Duration;

#[cfg(target_os = "linux")]
use kodare_lib::platform::shutdown::inhibit_args;
use kodare_lib::session_end::{signal_name, watch_signals, SIGNALS};

#[test]
fn a_signal_is_handed_to_the_close_path_and_the_process_lives_on() {
    let (tx, rx) = mpsc::channel();
    watch_signals(&[libc::SIGUSR1], move |s| {
        let _ = tx.send(s);
    })
    .unwrap();
    for _ in 0..2 {
        // A second one arrives too (the close path takes it as "close now").
        // SAFETY: raise only delivers a signal to this process, whose handler is installed above.
        assert_eq!(unsafe { libc::raise(libc::SIGUSR1) }, 0);
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(5)).unwrap(),
            libc::SIGUSR1
        );
    }
}

#[test]
fn the_handled_signals_and_the_inhibitor_are_the_intended_ones() {
    assert_eq!(SIGNALS, [libc::SIGTERM, libc::SIGHUP, libc::SIGINT]);
    assert_eq!(signal_name(libc::SIGTERM), "SIGTERM");
    // Only shutdown, only delayed: logind never blocks a shutdown for Kodare (Linux; macOS has no inhibitor).
    #[cfg(target_os = "linux")]
    {
        let (what, _, _, mode) = inhibit_args();
        assert_eq!((what, mode), ("shutdown", "delay"));
    }
}
