//! A second start against a Kodare that does not respond: the hand-over's time limit and the user's
//! choice.

use std::time::Duration;

use kodare_lib::platform::handover::{self, hand_over_with, Choice, Outcome};

const SHORT: Duration = Duration::from_millis(30);

#[test]
fn no_answer_asks_wait_keeps_waiting_and_a_late_answer_still_hands_over() {
    // The late answer comes only after the user was asked, so a busy machine cannot make it race the time limit.
    let (was_asked, wait_for_ask) = std::sync::mpsc::channel::<()>();
    let out = hand_over_with(
        move || {
            wait_for_ask.recv().unwrap();
            Ok(())
        },
        SHORT,
        move || {
            let _ = was_asked.send(());
            Choice::Wait
        },
        || panic!("must not end"),
    );
    assert_eq!(out, Outcome::HandedOver);
}

#[test]
fn end_it_ends_the_other_and_starts_or_says_that_it_could_not() {
    for (ended, then) in [(true, Outcome::Start), (false, Outcome::NotEnded)] {
        let silent = || {
            std::thread::sleep(Duration::from_secs(2));
            Ok(())
        };
        let out = hand_over_with(silent, SHORT, || Choice::End, || ended);
        assert_eq!(out, then);
    }
}

#[test]
fn a_start_right_after_a_close_waits_for_the_lock_of_the_kodare_that_ends() {
    let t = tempfile::tempdir().unwrap();
    let take = |within| handover::take_instance_lock(t.path(), "app.kodare.e2e", within);
    let ending = take(Duration::ZERO).unwrap().expect("a lock");
    // One that goes on running is refused when the time is up.
    let refused = take(SHORT).unwrap_err();
    assert!(refused.contains("already running"), "{refused}");
    // Another build is not held up.
    let other = handover::take_instance_lock(t.path(), "app.kodare.dev", Duration::ZERO);
    assert!(other.unwrap().is_some());
    let end = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        drop(ending);
    });
    assert!(take(Duration::from_secs(30)).unwrap().is_some());
    end.join().unwrap();
}

/// The token lets the running Kodare raise its window. What else looks like one is a folder of the user's.
#[test]
fn a_token_travels_only_in_its_own_place_and_not_with_control_characters() {
    let argv = |args: &[&str]| args.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>();
    let given = argv(&["kodare", "--", "--activation-token=x"]);
    for token in [None, Some("bad\ntoken")] {
        assert_eq!(handover::with_token(given.clone(), token), given);
    }
    let mut sent = given.clone();
    assert_eq!(handover::take_token(&mut sent), None);
    assert_eq!(sent, given);
    let mut sent = handover::with_token(given.clone(), Some("kwin-108"));
    assert_eq!(handover::take_token(&mut sent).as_deref(), Some("kwin-108"));
    assert_eq!(sent, given);
}

/// A Kodare of another version reads it.
#[test]
fn the_message_keeps_its_form() {
    let args = vec!["kodare".to_owned(), "/p".to_owned()];
    let bytes = handover::message("/Users/a", &args);
    assert_eq!(bytes, b"/Users/a\0\0kodare\0/p");
    assert_eq!(handover::parse(&bytes), ("/Users/a".into(), args));
}
