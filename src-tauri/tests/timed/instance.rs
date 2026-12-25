//! A second start and the running Kodare, on a session bus of the test's own.
#![cfg(target_os = "linux")]

use std::sync::{mpsc, Mutex};
use std::time::Duration;

use kodare_lib::platform::handover::{Choice, Outcome};
use kodare_lib::platform::instance::hand_over;
use kodare_lib::platform::instance_name::serve;
use kodare_testkit::bus::session_bus;

const SOON: Duration = Duration::from_secs(5);

/// In a process of its own: the bus's address is the whole process's.
#[test]
fn a_second_start_hands_over_and_is_answered_when_it_has_been_taken() {
    let out = kodare_testkit::part("instance::part_on_a_bus_of_its_own").output();
    kodare_testkit::assert_part_passed(&out.unwrap());
}

#[test]
#[ignore = "run by the test above"]
fn part_on_a_bus_of_its_own() {
    let Some(_bus) = session_bus() else { return };
    let id = "app.kodare.Test";
    let start = move || hand_over(id, || Choice::Wait);
    assert_eq!(start(), Outcome::Start);

    let (told, taken) = mpsc::channel();
    let (go, wait) = mpsc::channel::<()>();
    let wait = Mutex::new(wait);
    let running = serve(id, move |argv, cwd| {
        told.send((argv, cwd)).unwrap();
        let _ = wait.lock().unwrap().recv_timeout(SOON * 2);
    })
    .unwrap();
    assert!(matches!(serve(id, |_, _| {}), Err(zbus::Error::NameTaken)));

    let second = std::thread::spawn(start);
    let (argv, cwd) = taken.recv_timeout(SOON).unwrap();
    assert_eq!(argv.len(), std::env::args().count());
    assert_eq!(cwd, std::env::current_dir().unwrap().to_string_lossy());
    assert!(!second.is_finished());
    go.send(()).unwrap();
    assert_eq!(second.join().unwrap(), Outcome::HandedOver);

    zbus::block_on(running.close()).unwrap();
    assert_eq!(start(), Outcome::Start);
}
