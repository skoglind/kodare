//! The windows beside the main one: the close question of a page that does not answer.

use std::time::{Duration, Instant};

use kodare_lib::side_window::CloseQuestions;
use kodare_lib::window::CONFIRM_DEADLINE;

#[test]
fn a_silent_page_is_asked_about_natively_and_only_a_yes_closes() {
    let q = CloseQuestions::default();
    let now = Instant::now();
    let round = q.asked("documents", now).unwrap();
    // Clicking × again and again does not put the question off.
    assert_eq!(q.asked("documents", now + Duration::from_secs(1)), None);
    assert!(q.silent("documents", round));
    assert!(!q.silent("decisions", round), "each window on its own");
    assert!(!q.answered("documents", round, false), "keep waiting");
    // The next × asks again; the wait of the first one is over.
    let next = q.asked("documents", now + Duration::from_secs(2)).unwrap();
    assert!(!q.silent("documents", round));
    assert!(q.answered("documents", next, true));
    assert!(!q.answered("documents", next, true), "once");
}

#[test]
fn a_page_that_comes_back_while_the_native_question_stands_keeps_its_window() {
    let q = CloseQuestions::default();
    let round = q.asked("tasks", Instant::now()).unwrap();
    assert!(q.silent("tasks", round));
    q.heard("tasks");
    assert!(!q.answered("tasks", round, true));
}

#[test]
fn a_native_question_that_is_never_answered_does_not_block_the_window_for_good() {
    let q = CloseQuestions::default();
    let now = Instant::now();
    let lost = q.asked("tasks", now).unwrap();
    let again = q.asked("tasks", now + CONFIRM_DEADLINE).unwrap();
    assert!(!q.answered("tasks", lost, true), "an answer to the old one");
    assert!(q.answered("tasks", again, true));
}
