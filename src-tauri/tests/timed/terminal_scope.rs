//! Terminals in systemd scopes of their own: a program killed for lack of memory ends alone. Every scope here has a
//! memory limit of 64 MB and no swap, so the computer's memory is never short. Skipped where there is no systemd.
//! Units: `kodare-test-…` in `app-kodare_test.slice`.
#![cfg(target_os = "linux")]

use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_lib::platform::process;
use kodare_lib::platform::terminal_scope::{own_unit, Group, Limits};
use kodare_lib::pty::manager::{MemoryKill, PtyManager, Role};
use kodare_testkit::assert_part_passed;

use crate::support;
use support::term::{eventually, eventually_text, sh, sink};

const SLICE: &str = "app-kodare_test.slice";
const NAME: &str = "kodare-test-terminal";
const LIMIT: u64 = 64 << 20;
/// One buffer of 200 MB in a scope of 64. One program alone: a second one that asks for memory while the killed one
/// still ends would have the kernel choose again, the shell perhaps.
const EAT: &str = "dd if=/dev/zero of=/dev/null bs=200M count=1\n";
/// The folder for a copy of this test binary that runs only a part.
const PART: &str = "KODARE_TEST_SCOPE_PART";

/// One for each test: a group takes every terminal with its name for its own. Not bound to the unit the tests run in
/// (it may be a Kodare's); `part_kodare` binds to its own.
fn group(bound: Option<String>) -> Group {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let name = format!("{NAME}{}", COUNT.fetch_add(1, Ordering::Relaxed));
    let limits = vec![("MemoryMax", LIMIT), ("MemorySwapMax", 0)];
    Group::new(SLICE, &name, bound, Limits::DEFAULT, limits)
}

/// Whether there is a user manager. Where systemd runs one is expected: without it the test fails.
fn manager_runs() -> bool {
    let runs = group(None).is_available();
    if Path::new("/run/systemd/system").exists() {
        return support::need_that(runs, "a systemd user manager");
    }
    if !runs {
        eprintln!("skipped: no systemd");
    }
    runs
}

type Kills = Arc<Mutex<Vec<MemoryKill>>>;

fn terminals() -> (PtyManager, Kills) {
    terminals_of(group(None))
}

fn terminals_of(group: Group) -> (PtyManager, Kills) {
    let kills = Kills::default();
    let told = kills.clone();
    let manager = PtyManager::in_scopes(group, move |kill| told.lock().unwrap().push(kill));
    (manager, kills)
}

fn cgroup(pid: impl std::fmt::Display) -> String {
    std::fs::read_to_string(format!("/proc/{pid}/cgroup")).unwrap_or_default()
}

fn systemctl(args: &[&str]) -> String {
    let out = Command::new("systemctl").arg("--user").args(args).output();
    String::from_utf8_lossy(&out.unwrap().stdout)
        .trim()
        .to_owned()
}

#[test]
fn a_program_killed_for_lack_of_memory_ends_alone_and_is_told() {
    if !manager_runs() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let (m, kills) = terminals();
    let (out_a, sink_a) = sink();
    let (out_b, sink_b) = sink();
    let a = m.spawn("p", Role::Claude, sh(dir.path()), sink_a).unwrap();
    let b = m
        .spawn("p", Role::Personal, sh(dir.path()), sink_b)
        .unwrap();
    m.write(&a, EAT.as_bytes()).unwrap();
    m.write(&a, b"echo \"goes on: $((40 + 2))\"\n").unwrap();
    eventually_text("the shell goes on", &out_a, |t| t.contains("goes on: 42"));
    m.write(&b, b"echo \"so does b: $((40 + 2))\"\n").unwrap();
    eventually_text("the other too", &out_b, |t| t.contains("so does b: 42"));

    eventually("the kill is told", Duration::from_secs(20), || {
        !kills.lock().unwrap().is_empty()
    });
    let told = kills.lock().unwrap().clone();
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!((&told[0].session_id, told[0].role), (&a, Role::Claude));
    // The name comes from the kernel's log, which not every user may read.
    let log = Command::new("journalctl")
        .args(["--dmesg", "--quiet", "--lines=1"])
        .output();
    if log.is_ok_and(|l| !l.stdout.is_empty()) {
        assert_eq!(told[0].programs, ["dd"]);
    }
}

#[test]
fn without_a_user_manager_a_terminal_starts_as_before() {
    let dir = tempfile::tempdir().unwrap();
    let out = kodare_testkit::part("terminal_scope::part_without_a_manager")
        .env(PART, dir.path())
        .env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent/bus")
        .output();
    assert_part_passed(&out.unwrap());
}

#[test]
#[ignore = "run by without_a_user_manager_a_terminal_starts_as_before"]
fn part_without_a_manager() {
    let dir = std::env::var_os(PART).unwrap();
    let (m, _) = terminals();
    let (out, sink) = sink();
    let id = m
        .spawn("p", Role::Personal, sh(Path::new(&dir)), sink)
        .unwrap();
    m.write(&id, b"echo \"ready: $((40 + 2))\"\n").unwrap();
    eventually_text("the shell answers", &out, |t| t.contains("ready: 42"));
    assert_eq!(cgroup(m.pid(&id).unwrap()), cgroup("self"));
    m.close(true);
}

/// Kodare as the desktop starts it, in a service that systemd stops when a program in it is killed.
#[test]
fn kodares_unit_outlives_a_killed_program_and_ends_the_terminals_with_itself() {
    if !manager_runs() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let app = format!("kodare-test-app-{}.service", std::process::id());
    // Set up as the desktop does it for Kodare.
    let part = kodare_testkit::part("terminal_scope::part_kodare");
    let started = Command::new("systemd-run")
        .args(["--user", "--quiet", "--collect", "--slice", SLICE])
        .args(["-p", "OOMPolicy=stop", "-p", "ExitType=cgroup"])
        .arg(format!("--unit={app}"))
        .arg(format!("--setenv={PART}={}", dir.path().display()))
        .arg(part.get_program())
        .args(part.get_args())
        .status();
    assert!(started.unwrap().success());
    let read = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap_or_default();
    eventually("a program was killed", Duration::from_secs(20), || {
        !read("killed").is_empty()
    });
    let terminal = read("terminal");
    let unit = terminal.rsplit('/').next().unwrap();
    assert!(unit.starts_with(NAME), "{terminal}");
    // systemd ends a unit at once when it does so.
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(systemctl(&["is-active", &app]), "active");
    assert_eq!(systemctl(&["is-active", unit]), "active");

    // Killed itself, Kodare leaves nothing behind, not even what ignores the hang-up.
    let started = Instant::now();
    systemctl(&["kill", "--signal=KILL", &app]);
    eventually("the terminal's scope ends", Duration::from_secs(5), || {
        systemctl(&["is-active", unit]) != "active"
    });
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
#[ignore = "run by kodares_unit_outlives_a_killed_program_and_ends_the_terminals_with_itself"]
fn part_kodare() {
    let dir = std::env::var_os(PART).unwrap();
    let dir = Path::new(&dir);
    let own = own_unit().filter(|unit| unit.starts_with("kodare-test-app-"));
    let (m, kills) = terminals_of(group(Some(own.expect("a test's own service"))));
    let id = m.spawn("p", Role::Personal, sh(dir), sink().1).unwrap();
    std::fs::write(dir.join("terminal"), cgroup(m.pid(&id).unwrap()).trim()).unwrap();
    m.write(&id, b"setsid sleep 60 &\n").unwrap();
    m.write(&id, EAT.as_bytes()).unwrap();
    eventually("the kill is told", Duration::from_secs(20), || {
        !kills.lock().unwrap().is_empty()
    });
    std::fs::write(dir.join("killed"), "yes").unwrap();
    // The test ends this process.
    std::thread::sleep(Duration::from_secs(60));
}

#[test]
fn what_the_user_detached_goes_on_when_kodare_closes() {
    if !manager_runs() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let (m, _) = terminals();
    let (out, sink) = sink();
    let id = m.spawn("p", Role::Personal, sh(dir.path()), sink).unwrap();
    m.write(&id, b"setsid sh -c 'echo pid=$$.; exec sleep 61' &\n")
        .unwrap();
    let pid_in = |t: &str| {
        // Not the echo of the command.
        let (_, rest) = t.rsplit_once("pid=")?;
        rest.split_once('.')?.0.parse::<i32>().ok()
    };
    eventually_text("the detached program", &out, |t| pid_in(t).is_some());
    let pid = pid_in(&support::term::text(&out)).unwrap();
    eventually("it has left the terminal", Duration::from_secs(5), || {
        process::session_tty(pid).is_some_and(|s| s.session == pid)
    });
    m.close(true);
    let after = cgroup(pid);
    assert!(after.contains("-detached-"), "{after}");
    let unit = after.trim().rsplit('/').next().unwrap();
    assert_eq!(
        systemctl(&["show", unit, "--property=BindsTo", "--value"]),
        ""
    );
    systemctl(&["stop", unit]);
}
