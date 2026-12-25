//! PTY manager: what ends with what, what a terminal is given, and `cd` typed into it.
#![cfg(unix)]

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kodare_core::platform::os::Canonical;
use kodare_lib::pty::commands::{decision_bin_dir, decision_env, task_env, DECISION_BIN, TASK_BIN};
use kodare_lib::pty::manager::{Foreground, PtyManager, Role};
use kodare_lib::pty::session::{session_members, SessionEvent};
use kodare_lib::terminals::Terminals;

use crate::support;
use support::term::{eventually, quiet, sh, sink, text};

const SOON: Duration = Duration::from_secs(10);

fn gone(sid: i32) -> bool {
    session_members(sid).is_empty()
}

#[test]
fn closing_a_project_and_starting_again_end_exactly_what_they_replace() {
    let dir = tempfile::tempdir().unwrap();
    let m = PtyManager::default();
    let start = |project: &str, role| {
        let id = m.spawn(project, role, sh(dir.path()), sink().1).unwrap();
        m.pid(&id).unwrap()
    };
    let (upper, lower) = (start("x", Role::Claude), start("x", Role::Personal));
    let other = start("y", Role::Claude);
    let again = start("x", Role::Claude);
    eventually("the old one ends", SOON, || gone(upper));
    assert!(!gone(lower) && !gone(again));
    m.kill_project("x");
    eventually("x's shells end", SOON, || gone(lower) && gone(again));
    assert!(!gone(other) && m.len() == 1);
}

#[test]
fn dropping_the_manager_ends_every_session_and_its_jobs() {
    let dir = tempfile::tempdir().unwrap();
    let m = PtyManager::default();
    let id = m
        .spawn("p", Role::Claude, sh(dir.path()), sink().1)
        .unwrap();
    m.write(&id, b"sleep 1000 & sleep 1001\n").unwrap();
    let session = m.pid(&id).unwrap();
    eventually("jobs start", SOON, || session_members(session).len() >= 3);
    let members = session_members(session);
    drop(m);
    // It has waited for them; a moment for init to reap those with another parent (without an init, as in a container,
    // they stay zombies).
    eventually("all gone", Duration::from_millis(500), || {
        let state = |p: &i32| kodare_lib::platform::process::session_tty(*p);
        members.iter().all(|p| state(p).is_none_or(|s| s.zombie))
    });
}

// The process may end right after, and a window that is not told an exit takes the terminal for lost.
#[test]
fn every_exit_is_told_before_all_are_ended() {
    let dir = tempfile::tempdir().unwrap();
    let m = PtyManager::default();
    let told = Arc::new(Mutex::new(0));
    for project in ["p", "q"] {
        let told = told.clone();
        let slow = move |event| {
            if let SessionEvent::Exit(_) = event {
                std::thread::sleep(Duration::from_millis(100));
                *told.lock().unwrap() += 1;
            }
        };
        m.spawn(project, Role::Personal, sh(dir.path()), slow)
            .unwrap();
    }
    m.kill_all();
    assert_eq!(*told.lock().unwrap(), 2);
}

/// A recorded folder that is gone or leads out of the project: the root, with a notice.
#[test]
fn a_terminal_starts_only_inside_the_project() {
    use kodare_lib::pty::commands::start_dir;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    std::fs::create_dir_all(root.join("a/b")).unwrap();
    std::fs::write(root.join("file"), "").unwrap();
    let outside = tempfile::tempdir().unwrap();
    kodare_core::platform::os::symlink(outside.path(), root.join("link-out")).unwrap();
    assert_eq!(start_dir(&root, Some("a/b")), (root.join("a/b"), None));
    for bad in ["gone", "file", "../x", "/etc", "link-out", "a\0b"] {
        let (dir, notice) = start_dir(&root, Some(bad));
        assert!(dir == root && notice.is_some(), "{bad:?}");
    }
}

/// The user's PATH keeps its order; only a private folder with links to Kodare's own programs is put first.
#[test]
fn a_shell_in_the_terminal_finds_kodares_programs_through_a_private_folder() {
    let [runtime, install] = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    kodare_core::platform::os::set_mode(runtime.path(), 0o700).unwrap();
    for name in [DECISION_BIN, TASK_BIN] {
        support::write_script(&install.path().join(name), &format!("echo {name}-here"));
    }
    let decision = install.path().join(DECISION_BIN);
    let bin = decision_bin_dir(Some(runtime.path()), &decision).expect("private folder");
    let mode = kodare_core::platform::os::mode_of(&std::fs::metadata(&bin).unwrap()) & 0o777;
    assert_eq!(mode, 0o700);
    task_env(Some(&bin), Some(&install.path().join(TASK_BIN)));
    let users = "/usr/local/bin:/usr/bin:/bin";
    let (set, _) = decision_env(None, None, Some((&bin, &decision)), Some(users.into()));
    let path = &set.iter().find(|(name, _)| name == "PATH").unwrap().1;
    assert_eq!(path.to_str(), Some(&*format!("{}:{users}", bin.display())));
    for name in [DECISION_BIN, TASK_BIN] {
        let out = std::process::Command::new("/bin/sh")
            .args(["-c", name])
            .env("PATH", path)
            .output()
            .unwrap();
        assert_eq!(out.stdout, format!("{name}-here\n").as_bytes());
    }
}

#[test]
fn two_terminals_starting_at_once_both_get_the_link() {
    let runtime = tempfile::tempdir().unwrap();
    kodare_core::platform::os::set_mode(runtime.path(), 0o700).unwrap();
    let install = tempfile::tempdir().unwrap();
    // Of two Kodares in turn, so that the link has to be replaced.
    let programs = ["a", "b"].map(|dir| install.path().join(dir).join(DECISION_BIN));
    for program in &programs {
        support::write_script(program, "true");
    }
    for round in 0..100 {
        let barrier = std::sync::Barrier::new(2);
        let start = || {
            barrier.wait();
            decision_bin_dir(Some(runtime.path()), &programs[round % 2])
        };
        let both = std::thread::scope(|s| [s.spawn(start), s.spawn(start)].map(|t| t.join()));
        assert!(both.iter().all(|got| got.as_ref().unwrap().is_some()));
    }
}

#[test]
fn cd_in_terminal_types_only_into_an_idle_lower_shell() {
    use kodare_lib::pty::cd::cd_in_terminal;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    for name in ["it's $(touch ran)", "second"] {
        std::fs::create_dir(root.join(name)).unwrap();
    }
    let m = Arc::new(PtyManager::default());
    let terminals = Terminals::over(m.clone());
    let cd = |to: &str| cd_in_terminal(&terminals, &root, "p", Path::new(to));
    let (out, s) = sink();
    let id = m.spawn("p", Role::Personal, sh(&root), s).unwrap();
    let (upper, s) = sink();
    m.spawn("p", Role::Claude, sh(&root), s).unwrap();
    let is_in = |name: &str| {
        let now = || kodare_lib::platform::process::cwd(m.pid(&id).unwrap());
        eventually(name, SOON, || now() == Some(root.join(name)));
    };
    eventually("prompt", SOON, || text(&out).contains("$ "));
    cd("it's $(touch ran)").unwrap();
    is_in("it's $(touch ran)");
    assert!(!root.join("ran").exists());
    assert_eq!(cd("..").unwrap_err().kind(), "OutsideRoot");
    // A half-typed command is cleared first, never run.
    m.write(&id, b"touch half-typed; ").unwrap();
    cd("second").unwrap();
    is_in("second");
    assert!(!root.join("it's $(touch ran)/half-typed").exists());

    m.write(&id, b"sleep 1000\n").unwrap();
    eventually("busy", SOON, || {
        matches!(m.foreground(&id), Ok(Foreground::Other))
    });
    let before = quiet(&out);
    assert_eq!(cd("").unwrap_err().kind(), "Unavailable");
    assert_eq!(quiet(&out), before, "typed into the busy terminal");
    assert!(!text(&upper).contains("cd --"));
    m.kill_all();
}
