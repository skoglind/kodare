//! The close handshake's state machine. The Tauri glue in `window.rs` only maps these steps to
//! `prevent_close`, the timeout thread and `finish`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use kodare_lib::window::{CloseCoordinator, CloseReason, CloseStep, SessionEndStep};
use tauri::ipc::Channel;

use crate::support;
use support::failing_channel;

fn counting_channel() -> (Channel<CloseReason>, Arc<AtomicUsize>) {
    let count = Arc::new(AtomicUsize::new(0));
    let c = count.clone();
    let channel = Channel::new(move |_| {
        c.fetch_add(1, Ordering::SeqCst);
        Ok(())
    });
    (channel, count)
}

#[test]
fn when_no_page_can_answer_the_window_closes_at_once() {
    // The channel of a page that is gone would take the message, and nobody would receive it.
    type Page = fn(&CloseCoordinator);
    let cases: [(&str, Page); 4] = [
        ("no page yet", |_| {}),
        ("it cannot be reached", |c| c.listen(failing_channel())),
        ("it reloads", |c| {
            c.listen(counting_channel().0);
            c.page_loading();
        }),
        ("it reloads while it asks the user", |c| {
            c.listen(counting_channel().0);
            assert_eq!(c.on_close_requested(), CloseStep::Wait);
            assert!(c.hold());
            c.page_loading();
        }),
    ];
    for (why, page) in cases {
        let of_user = CloseCoordinator::default();
        page(&of_user);
        assert_eq!(of_user.on_close_requested(), CloseStep::FinishNow, "{why}");
        let of_session = CloseCoordinator::default();
        page(&of_session);
        let end = of_session.on_session_end();
        assert_eq!(end, SessionEndStep::FinishNow, "{why}");
    }
}

// The page asks the user: the timeout waits, Cancel starts over, a hung page cannot block the
// close.
#[test]
fn a_held_close_has_no_timeout_and_cancel_starts_over() {
    let c = CloseCoordinator::default();
    let (channel, count) = counting_channel();
    c.listen(channel);
    assert!(!c.hold(), "nothing to hold before a close request");
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    let round = c.round();
    assert!(c.timeout_closes(round));
    assert!(c.hold());
    assert!(!c.timeout_closes(round));
    c.cancel();
    assert!(!c.ready_closes());
    assert!(!c.timeout_closes(round));
    // The next close asks again; the old round's timeout stays without effect.
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert_eq!(count.load(Ordering::SeqCst), 2);
    assert!(!c.timeout_closes(round));
    // The hold of the cancelled close is gone too.
    assert!(c.timeout_closes(c.round()));

    // Asked and answered: what is left to save has the timeout again, the timer from before the hold has not.
    let asked = c.round();
    assert!(c.hold());
    c.release();
    assert!(c.timeout_closes(c.round()));
    assert!(!c.timeout_closes(asked));
}

// Only a page silent for 10 s gets the native confirmation, and only its "Close without saving"
// closes.
#[test]
fn extra_presses_while_the_page_responds_never_close() {
    let c = CloseCoordinator::default();
    let t0 = Instant::now();
    c.listen_at(counting_channel().0, t0);
    assert_eq!(c.on_close_requested_at(t0), CloseStep::Wait);
    assert!(c.hold());
    for s in 1..=60 {
        let now = t0 + Duration::from_secs(s);
        c.heartbeat_at(now);
        for _ in 0..5 {
            assert_eq!(c.on_close_requested_at(now), CloseStep::Ignore);
        }
    }
    assert!(!c.is_finished());
}

#[test]
fn a_silent_page_gets_the_native_confirmation_once_and_only_its_yes_closes() {
    let c = CloseCoordinator::default();
    let t0 = Instant::now();
    c.listen_at(counting_channel().0, t0);
    assert_eq!(c.on_close_requested_at(t0), CloseStep::Wait);
    assert!(c.hold());
    c.heartbeat_at(t0 + Duration::from_secs(1));
    // 9.9 s after the last heartbeat: still responding.
    let almost = t0 + Duration::from_millis(10_900);
    assert_eq!(c.on_close_requested_at(almost), CloseStep::Ignore);
    let stale = t0 + Duration::from_secs(11);
    assert_eq!(c.on_close_requested_at(stale), CloseStep::ConfirmForce);
    // The confirmation is open: more presses do nothing.
    assert_eq!(c.on_close_requested_at(stale), CloseStep::Ignore);
    let round = c.round();
    // "Keep waiting": nothing closes; a later press asks again.
    assert!(!c.force_answered(round, false));
    assert_eq!(c.on_close_requested_at(stale), CloseStep::ConfirmForce);
    assert!(c.force_answered(round, true));
}

#[test]
fn a_session_end_cannot_be_held_or_cancelled_and_closes_when_ready() {
    let c = CloseCoordinator::default();
    c.listen(counting_channel().0);
    // A user close is being asked about when the session ends: its hold is dropped.
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert!(c.hold());
    assert_eq!(c.on_session_end(), SessionEndStep::Wait);
    assert!(c.is_session_ending());
    assert!(!c.hold(), "nobody can answer: no hold");
    c.cancel();
    c.page_loading();
    assert!(c.ready_closes(), "a cancel does not stop a session end");
    assert!(c.timeout_closes(c.round()));
    // A second signal: close now.
    assert_eq!(c.on_session_end(), SessionEndStep::Again);
    assert!(c.begin_finish());
    assert_eq!(c.on_session_end(), SessionEndStep::Finished);
}
