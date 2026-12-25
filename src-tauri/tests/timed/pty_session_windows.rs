//! `cmd.exe` in a real ConPTY: what comes out and goes in, its size, how it ends, and what a kill ends.
#![cfg(windows)]

use std::ffi::OsString;
use std::path::PathBuf;
use std::time::Duration;

use kodare_core::platform::os::process_alive;
use kodare_lib::pty::session::{Session, SpawnSpec};

use crate::support::term::{eventually, Collector};

const LIMIT: Duration = Duration::from_secs(20);

fn system(program: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").expect("SystemRoot");
    PathBuf::from(root).join("System32").join(program)
}

/// `/d`: without the user's AutoRun. The console asks where the cursor is and shows nothing until it is told.
fn cmd(args: &[&str]) -> (Session, Collector) {
    let c = Collector::default();
    let spec = SpawnSpec {
        agent: Default::default(),
        program: system("cmd.exe"),
        args: ["/d"].iter().chain(args).map(OsString::from).collect(),
        cwd: std::env::temp_dir(),
        env: vec![("PROMPT".into(), "ready$G".into())],
        env_remove: vec![],
        cols: 80,
        rows: 24,
    };
    let session = Session::spawn(spec, c.sink()).unwrap();
    c.wait_output("\x1b[6n");
    session.write(b"\x1b[1;1R").unwrap();
    (session, c)
}

fn alive(pid: i32) -> bool {
    u32::try_from(pid).is_ok_and(process_alive)
}

#[test]
fn a_kill_ends_the_shell_and_the_program_in_front() {
    let (s, c) = cmd(&["/k"]);
    c.wait_output("ready>");
    let shell = s.pid();
    assert_eq!(s.foreground_group(), Some(shell));
    s.write(b"ping -n 60 127.0.0.1\r").unwrap();
    eventually("ping is in front", LIMIT, || {
        s.foreground_group().is_some_and(|pid| pid != shell)
    });
    let ping = s.foreground_group().unwrap();
    let members = s.members();
    assert!(members.contains(&shell) && members.contains(&ping));
    s.kill();
    c.wait_exit();
    eventually("both have ended", LIMIT, || !alive(shell) && !alive(ping));
}
