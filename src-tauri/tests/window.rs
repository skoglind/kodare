//! T-M1-07 — close handshake state machine (AC-M1-20). The Tauri glue in `window.rs` only maps these steps to
//! `prevent_close`, the timeout thread and `finish`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use kodare_lib::window::{
    CloseCoordinator, CloseReason, CloseStep, SessionEndStep, CONFIRM_DEADLINE, HEARTBEAT_STALE,
};
use tauri::ipc::Channel;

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
fn without_a_listener_the_window_closes_at_once() {
    let c = CloseCoordinator::default();
    assert_eq!(c.on_close_requested(), CloseStep::FinishNow);
}

#[test]
fn a_listener_is_notified_once_and_the_close_waits_for_it() {
    let c = CloseCoordinator::default();
    let (channel, count) = counting_channel();
    c.listen(channel);
    assert!(
        !c.ready_closes(),
        "ready before a close request must not close"
    );
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert_eq!(c.on_close_requested(), CloseStep::Ignore);
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(c.ready_closes());
}

#[test]
fn a_listener_that_cannot_be_reached_does_not_block_the_close() {
    let c = CloseCoordinator::default();
    c.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    assert_eq!(c.on_close_requested(), CloseStep::FinishNow);
}

#[test]
fn a_later_listener_replaces_the_earlier_one() {
    let c = CloseCoordinator::default();
    let (old, old_count) = counting_channel();
    let (new, new_count) = counting_channel();
    c.listen(old);
    c.listen(new);
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert_eq!(old_count.load(Ordering::SeqCst), 0);
    assert_eq!(new_count.load(Ordering::SeqCst), 1);
}

#[test]
fn finishing_happens_once_and_later_close_requests_pass_through() {
    let c = CloseCoordinator::default();
    c.listen(counting_channel().0);
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    // Frontend ready and timeout race: only one of them performs the final save and destroy.
    assert!(c.begin_finish());
    assert!(!c.begin_finish());
    assert!(c.is_finished());
    // If the window survived (destroy failed), the user can still close it natively.
    assert_eq!(c.on_close_requested(), CloseStep::Allow);
}

#[test]
fn after_a_page_reload_starts_the_old_listener_is_not_used() {
    // F-T-M1-08-01: the old page's channel would accept the send without anyone receiving it.
    let c = CloseCoordinator::default();
    let (old, old_count) = counting_channel();
    c.listen(old);
    c.page_loading();
    assert_eq!(c.on_close_requested(), CloseStep::FinishNow);
    assert_eq!(old_count.load(Ordering::SeqCst), 0);
}

// T-M4-06: the frontend asks the user; the timeout waits, Cancel starts over, a hung page cannot block the close.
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
    assert!(c.timeout_closes(c.round()));
}

// J2, AC-M4-25 (T-SAFE-01): extra presses while the page responds never close; only a page silent for 10 s gets
// the native confirmation, and only its "Close without saving" closes.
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

// RV-10: a confirmation whose answer never arrives does not block later forces for good.
#[test]
fn a_lost_confirmation_answer_blocks_further_forces_only_until_the_deadline() {
    let c = CloseCoordinator::default();
    let t0 = Instant::now();
    c.listen_at(counting_channel().0, t0);
    assert_eq!(c.on_close_requested_at(t0), CloseStep::Wait);
    assert!(c.hold());
    let stale = t0 + HEARTBEAT_STALE;
    assert_eq!(c.on_close_requested_at(stale), CloseStep::ConfirmForce);
    // No answer ever comes (force_answered is never called).
    let almost = stale + CONFIRM_DEADLINE - Duration::from_millis(1);
    assert_eq!(c.on_close_requested_at(almost), CloseStep::Ignore);
    let late = stale + CONFIRM_DEADLINE;
    assert_eq!(c.on_close_requested_at(late), CloseStep::ConfirmForce);
    assert_eq!(c.on_close_requested_at(late), CloseStep::Ignore);
    assert!(c.force_answered(c.round(), true));
}

#[test]
fn a_heartbeat_ends_the_confirmation_latch() {
    let c = CloseCoordinator::default();
    let t0 = Instant::now();
    c.listen_at(counting_channel().0, t0);
    assert_eq!(c.on_close_requested_at(t0), CloseStep::Wait);
    assert!(c.hold());
    let stale = t0 + HEARTBEAT_STALE;
    assert_eq!(c.on_close_requested_at(stale), CloseStep::ConfirmForce);
    // The answer is lost, but the page beats once more: while it responds, presses are ignored...
    let beat = stale + Duration::from_secs(1);
    c.heartbeat_at(beat);
    assert_eq!(c.on_close_requested_at(beat), CloseStep::Ignore);
    // ...and once it is silent again, a press asks again without waiting for the deadline.
    let silent = beat + HEARTBEAT_STALE;
    assert!(silent < stale + CONFIRM_DEADLINE);
    assert_eq!(c.on_close_requested_at(silent), CloseStep::ConfirmForce);
}

#[test]
fn a_page_that_comes_back_ends_the_force() {
    let c = CloseCoordinator::default();
    let t0 = Instant::now();
    c.listen_at(counting_channel().0, t0);
    assert_eq!(c.on_close_requested_at(t0), CloseStep::Wait);
    assert!(c.hold());
    let stale = t0 + HEARTBEAT_STALE;
    assert_eq!(c.on_close_requested_at(stale), CloseStep::ConfirmForce);
    let round = c.round();
    // The page answers again and the user cancels there before the native dialog is answered.
    c.heartbeat_at(stale);
    c.cancel();
    assert!(
        !c.force_answered(round, true),
        "a cancelled close must not be forced"
    );
    assert!(!c.is_finished());
    // Responding again: presses are ignored.
    assert_eq!(c.on_close_requested_at(stale), CloseStep::Wait);
    assert!(c.hold());
    assert_eq!(c.on_close_requested_at(stale), CloseStep::Ignore);
}

#[test]
fn an_unheld_close_is_never_forced() {
    // Not held: the frontend's 5 s timeout closes after its flush; extra presses wait for that.
    let c = CloseCoordinator::default();
    let t0 = Instant::now();
    c.listen_at(counting_channel().0, t0);
    assert_eq!(c.on_close_requested_at(t0), CloseStep::Wait);
    assert_eq!(
        c.on_close_requested_at(t0 + Duration::from_secs(60)),
        CloseStep::Ignore
    );
}

#[test]
fn a_page_reload_ends_a_held_close() {
    let c = CloseCoordinator::default();
    c.listen(counting_channel().0);
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert!(c.hold());
    c.page_loading();
    assert_eq!(c.on_close_requested(), CloseStep::FinishNow);
}

// F-T-M4-06-04: after the answers the flush has the timeout again.
#[test]
fn a_released_close_times_out_again() {
    let c = CloseCoordinator::default();
    c.listen(counting_channel().0);
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert!(c.hold());
    assert!(!c.timeout_closes(c.round()));
    c.release();
    assert!(c.timeout_closes(c.round()));
}

// F-T-M4-06-11: a hold left over from a cancelled close does not carry into the next one.
#[test]
fn a_new_close_request_starts_unheld() {
    let c = CloseCoordinator::default();
    c.listen(counting_channel().0);
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert!(c.hold());
    c.cancel();
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert!(c.timeout_closes(c.round()));
}

// --- T-P10-02: the session ends (logout, shutdown, SIGTERM; S-B5) ---

/// A channel recording what it was sent (the JSON text of each message).
fn recording_channel() -> (Channel<CloseReason>, Arc<std::sync::Mutex<Vec<String>>>) {
    let sent = Arc::new(std::sync::Mutex::new(Vec::new()));
    let s = sent.clone();
    let channel = Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = body {
            s.lock().unwrap().push(json);
        }
        Ok(())
    });
    (channel, sent)
}

#[test]
fn a_user_close_and_a_session_end_tell_the_frontend_which_it_is() {
    let c = CloseCoordinator::default();
    let (channel, sent) = recording_channel();
    c.listen(channel);
    assert_eq!(c.on_close_requested(), CloseStep::Wait);
    assert_eq!(c.on_session_end(), SessionEndStep::Wait);
    assert_eq!(*sent.lock().unwrap(), ["\"user\"", "\"sessionEnd\""]);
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

#[test]
fn a_session_end_without_a_frontend_closes_at_once() {
    let c = CloseCoordinator::default();
    assert_eq!(c.on_session_end(), SessionEndStep::FinishNow);
    let c = CloseCoordinator::default();
    c.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    assert_eq!(c.on_session_end(), SessionEndStep::FinishNow);
}

// T-INV-57 (UX-17): the main window's title names the active project.
#[test]
fn main_title_names_the_active_project() {
    use kodare_lib::inbox::InboxProject;
    use kodare_lib::window::{main_title, MAIN_TITLE};
    let p = |id: &str, name: &str| InboxProject {
        id: id.into(),
        name: name.into(),
        root: format!("/srv/{name}"),
    };
    let projects = [p("s1", "alpha"), p("s2", "beta\u{1b}[31m")];
    assert_eq!(main_title(&projects, Some("s1")), "alpha — Kodare");
    // Control characters never reach the title bar.
    assert!(!main_title(&projects, Some("s2")).contains('\u{1b}'));
    assert!(main_title(&projects, Some("s2")).ends_with(" — Kodare"));
    // No project, or an id that is not open: Kodare alone.
    assert_eq!(main_title(&projects, None), MAIN_TITLE);
    assert_eq!(main_title(&projects, Some("gone")), "Kodare");
    assert_eq!(main_title(&[], None), "Kodare");
}

// TASK-000122 (macOS's quit path): a quit of the whole app is the user's close (questions asked, quit cancelled for
// now) or the session end's (answered later); once the close has run, the app quits at once.
#[test]
fn a_quit_runs_the_close_first() {
    use kodare_lib::window::{quit_reply, QuitReply};
    assert_eq!(quit_reply(false, false), QuitReply::Cancel);
    assert_eq!(quit_reply(false, true), QuitReply::Later);
    assert_eq!(quit_reply(true, false), QuitReply::Now);
    assert_eq!(quit_reply(true, true), QuitReply::Now);
}
