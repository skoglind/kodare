//! A second start against a Kodare that does not respond (STAB-22): the hand-over's time limit and the user's choice.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use kodare_lib::handover::{hand_over_with, names, Choice, Outcome};

const SHORT: Duration = Duration::from_millis(30);

#[test]
fn the_plugins_names_for_a_dbus_id() {
    assert_eq!(
        names("app.kodare.Kodare"),
        (
            "app.kodare.Kodare.SingleInstance".to_string(),
            "/app/kodare/Kodare/SingleInstance".to_string()
        )
    );
    // The old identity's (TASK-000043: a release build hands over to it too).
    assert_eq!(
        names("se.kodare.app"),
        (
            "se.kodare.app.SingleInstance".to_string(),
            "/se/kodare/app/SingleInstance".to_string()
        )
    );
    assert_eq!(
        names("app.kodare-e2e.x").1,
        "/app/kodare_e2e/x/SingleInstance"
    );
}

#[test]
fn an_answer_in_time_hands_over_without_asking() {
    let out = hand_over_with(
        || Ok(()),
        Duration::from_secs(5),
        || panic!("must not ask"),
        || panic!("must not end"),
    );
    assert_eq!(out, Outcome::HandedOver);
}

#[test]
fn a_refused_call_starts_normally() {
    let out = hand_over_with(
        || Err("refused".into()),
        Duration::from_secs(5),
        || panic!("must not ask"),
        || panic!("must not end"),
    );
    assert_eq!(out, Outcome::Start);
}

#[test]
fn no_answer_asks_wait_keeps_waiting_and_a_late_answer_still_hands_over() {
    // The late answer comes only after the user was asked: no race with the time limit on a busy machine (a 100 ms
    // sleep against the 30 ms limit lost on a macOS runner, TASK-000023).
    let asked = Arc::new(AtomicU32::new(0));
    let counted = asked.clone();
    let (was_asked, wait_for_ask) = std::sync::mpsc::channel::<()>();
    let out = hand_over_with(
        move || {
            wait_for_ask.recv().unwrap();
            Ok(())
        },
        SHORT,
        move || {
            counted.fetch_add(1, Ordering::SeqCst);
            let _ = was_asked.send(());
            Choice::Wait
        },
        || panic!("must not end"),
    );
    assert_eq!(out, Outcome::HandedOver);
    assert!(asked.load(Ordering::SeqCst) >= 1);
}

#[test]
fn end_it_ends_the_other_and_starts_normally() {
    let out = hand_over_with(
        || {
            std::thread::sleep(Duration::from_secs(5));
            Ok(())
        },
        SHORT,
        || Choice::End,
        || true,
    );
    assert_eq!(out, Outcome::Start);
}

#[test]
fn a_second_process_of_the_same_build_is_refused_by_the_instance_lock() {
    // STAB-13: the lock is the other process's here (an open file description with the flock held).
    use std::os::unix::io::AsRawFd;
    let t = tempfile::tempdir().unwrap();
    let other = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(t.path().join("instance.app.kodare.e2e.lock"))
        .unwrap();
    // SAFETY: flock on our own descriptor.
    assert_eq!(
        unsafe { libc::flock(other.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
        0
    );
    let refused = kodare_lib::handover::hold_instance_lock(t.path(), "app.kodare.e2e").unwrap_err();
    assert!(refused.contains("already running"), "{refused}");
    // Another build (another D-Bus name) is not held up.
    drop(other);
    kodare_lib::handover::hold_instance_lock(t.path(), "app.kodare.Kodare.dev").unwrap();
    assert!(t
        .path()
        .join("instance.app.kodare.Kodare.dev.lock")
        .exists());
}

#[test]
fn a_held_lock_of_another_name_is_seen_without_taking_it() {
    // TASK-000043: a Kodare of the old identity holds `instance.se.kodare.app.lock`.
    use kodare_lib::handover::instance_lock_held;
    use std::os::unix::io::AsRawFd;
    let t = tempfile::tempdir().unwrap();
    assert!(!instance_lock_held(t.path(), "se.kodare.app"), "no file");
    let path = t.path().join("instance.se.kodare.app.lock");
    let other = std::fs::File::create(&path).unwrap();
    assert!(!instance_lock_held(t.path(), "se.kodare.app"), "not locked");
    // SAFETY: flock on our own descriptor.
    assert_eq!(
        unsafe { libc::flock(other.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
        0
    );
    assert!(instance_lock_held(t.path(), "se.kodare.app"));
    assert!(instance_lock_held(t.path(), "se.kodare.app"), "still held");
    drop(other);
    assert!(!instance_lock_held(t.path(), "se.kodare.app"), "released");
}

// TASK-000056: the second start's activation token travels with its command line, so the running Kodare can raise its
// window where the desktop asks for a token (GNOME).

use kodare_lib::handover::{launch_token, take_token, valid_token, with_token, TOKEN_ARG};

fn argv(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

#[test]
fn the_launch_token_is_xdg_activation_tokens_then_desktop_startup_ids() {
    let s = |v: &str| Some(v.to_string());
    assert_eq!(launch_token(s("kwin-108"), s("gnome_TIME1")), s("kwin-108"));
    assert_eq!(launch_token(None, s("gnome_TIME1")), s("gnome_TIME1"));
    // An empty or broken one counts as none, and the other is used.
    assert_eq!(launch_token(s(""), s("gnome_TIME1")), s("gnome_TIME1"));
    assert_eq!(launch_token(s("a\nb"), None), None);
    assert_eq!(launch_token(None, None), None);
}

#[test]
fn a_token_is_not_empty_short_and_without_control_characters() {
    assert!(valid_token("64d1d357-3069-4b72-b2e4-525320417ccc"));
    assert!(valid_token("nautilus/kodare/4242-0-host_TIME81934114"));
    assert!(!valid_token(""));
    assert!(!valid_token("a\0b"));
    assert!(!valid_token("a\u{1b}[31m"));
    assert!(!valid_token(&"x".repeat(1025)));
    assert!(valid_token(&"x".repeat(1024)));
}

#[test]
fn the_hand_over_carries_the_token_and_the_receiver_gets_the_command_line_back() {
    let given = argv(&["/usr/bin/kodare", "--tasks", "--", "-dir", "two"]);
    let mut sent = with_token(given.clone(), Some("kwin-108"));
    assert_eq!(sent[1], format!("{TOKEN_ARG}kwin-108"));
    // Before `--`: a folder named like the argument after it stays a folder.
    assert_eq!(&sent[2..], &given[1..]);
    assert_eq!(take_token(&mut sent), Some("kwin-108".to_string()));
    assert_eq!(sent, given);
}

#[test]
fn without_a_token_the_command_line_is_sent_as_it_is() {
    let given = argv(&["kodare", "dir"]);
    assert_eq!(with_token(given.clone(), None), given);
    assert_eq!(with_token(given.clone(), Some("")), given);
    assert_eq!(with_token(given.clone(), Some("bad\ntoken")), given);
    let mut received = given.clone();
    assert_eq!(take_token(&mut received), None);
    assert_eq!(received, given);
    // Even an empty command line (no program name) gets it, first.
    assert_eq!(
        with_token(Vec::new(), Some("t")),
        argv(&["--activation-token=t"])
    );
}

#[test]
fn only_the_hand_overs_own_place_counts_as_a_token() {
    // A folder or option elsewhere that looks like it is left as the user gave it.
    let given = argv(&["kodare", "--", "--activation-token=x"]);
    let mut received = given.clone();
    assert_eq!(take_token(&mut received), None);
    assert_eq!(received, given);
    let given = argv(&["kodare", "dir", "--activation-token=x"]);
    let mut received = given.clone();
    assert_eq!(take_token(&mut received), None);
    assert_eq!(received, given);
    // A broken token in its place is dropped, not opened as a folder.
    let mut received = argv(&["kodare", "--activation-token=", "dir"]);
    assert_eq!(take_token(&mut received), None);
    assert_eq!(received, argv(&["kodare", "dir"]));
}

#[test]
fn an_older_running_kodare_ignores_the_token_like_any_option() {
    // A running Kodare without TASK-000056 reads the folders of the command line as it arrives.
    let sent = with_token(argv(&["kodare", "two"]), Some("kwin-108"));
    let dirs = kodare_lib::cli::dirs_to_open(sent.iter().cloned(), std::path::Path::new("/p"));
    assert_eq!(dirs, vec![std::path::PathBuf::from("/p/two")]);
    assert!(!kodare_lib::inbox::wants_inbox(&sent));
}
