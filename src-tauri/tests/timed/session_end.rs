//! A signal reaches the close path instead of ending the process. SIGUSR1 stands in for SIGTERM:
//! the handling is the same, and the test runner is not at risk should the handler not be installed.
//!
//! Unix: Windows has no signals (its session end is `platform::shutdown`'s window messages).
#![cfg(unix)]

use std::sync::mpsc;
use std::time::Duration;

use kodare_lib::session_end::watch_signals;

#[test]
fn a_signal_is_handed_to_the_close_path_and_the_process_lives_on() {
    let (tx, rx) = mpsc::channel();
    watch_signals(&[libc::SIGUSR1], move |s| {
        let _ = tx.send(s);
    })
    .unwrap();
    // The second means "close now".
    for _ in 0..2 {
        // SAFETY: raise only delivers a signal to this process, whose handler is installed above.
        assert_eq!(unsafe { libc::raise(libc::SIGUSR1) }, 0);
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(5)).unwrap(),
            libc::SIGUSR1
        );
    }
}
