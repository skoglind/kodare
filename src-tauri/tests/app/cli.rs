//! `kodare [dir]`: the folders' way to the page.

use std::path::{Path, PathBuf};

use kodare_lib::cli::OpenRequests;

use crate::support;
use support::{failing_channel, recorder};

#[test]
fn a_failing_listener_keeps_directories_for_the_next_one() {
    // It fails while it is given what waited, and again for what comes later.
    let r = OpenRequests::default();
    r.start(&[]);
    r.push(Path::new("/a"));
    r.push(Path::new("/b"));
    r.listen(failing_channel());
    r.push(Path::new("/c"));
    let (channel, seen) = recorder();
    r.listen(channel);
    assert_eq!(*seen.lock().unwrap(), ["/a", "/b", "/c"]);
}

#[test]
fn first_start_folders_come_before_hand_overs_that_arrived_during_startup() {
    // A hand-over can be accepted before `setup` records the own arguments.
    let r = OpenRequests::default();
    r.push(Path::new("/second"));
    assert!(!r.started());
    r.start(&[PathBuf::from("/first")]);
    assert!(r.started());
    r.push(Path::new("/third"));
    let (channel, seen) = recorder();
    r.listen(channel);
    assert_eq!(*seen.lock().unwrap(), ["/first", "/second", "/third"]);
}

#[test]
fn folders_arriving_while_the_page_reloads_wait_for_the_new_page() {
    // A send to the old page's channel reports success although nobody receives it.
    let r = OpenRequests::default();
    r.start(&[]);
    let (old, old_seen) = recorder();
    r.listen(old);
    r.page_loading();
    r.push(Path::new("/during-reload"));
    assert!(old_seen.lock().unwrap().is_empty());
    let (new, new_seen) = recorder();
    r.listen(new);
    assert_eq!(*new_seen.lock().unwrap(), ["/during-reload"]);
}
