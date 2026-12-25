//! PTY sessions with a real PTY and `/bin/sh`: signals, sessions and controlling terminals. Windows has
//! `pty_session_windows.rs`.
#![cfg(unix)]

use std::time::{Duration, Instant};

use kodare_lib::pty::session::{
    claude_session_vars, session_members, terminal_members, Session, SpawnSpec,
};

use crate::support::term::{eventually, sh, Collector};

fn spawn(spec: SpawnSpec) -> (Session, Collector) {
    let c = Collector::default();
    let s = Session::spawn(spec, c.sink()).expect("spawn");
    (s, c)
}

/// Running, not a zombie: in a container without an init (CI's), nothing reaps the killed jobs, which then stay in
/// /proc as zombies (state Z) — ended all the same. Through the platform seam, so macOS reads it too.
fn alive(pid: i32) -> bool {
    kodare_lib::platform::process::session_tty(pid).is_some_and(|s| !s.zombie)
}

#[test]
fn killing_ends_the_shell_and_its_jobs_even_one_that_ignores_sighup() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh(dir.path()));
    // A background job that ignores SIGHUP (so only the SIGKILL step can end it) and a foreground job.
    s.write(b"sh -c 'trap \"\" HUP; exec sleep 1000' & sleep 1001\n")
        .unwrap();
    eventually("the jobs start", Duration::from_secs(5), || {
        s.members().len() >= 3
    });
    let members = s.members();
    assert_eq!(members.len(), session_members(s.pid()).len());
    s.kill();
    eventually("they all end", Duration::from_secs(3), || {
        !members.iter().any(|&p| alive(p))
    });
    let info = c.wait_exit();
    assert!(
        info.signal.is_some(),
        "the shell must end by a signal: {info:?}"
    );
}

#[test]
fn processes_of_another_terminal_are_never_matched() {
    // Same session id, different controlling terminal (or none): the scan must not pick them up. This is what
    // protects a reused pid from being signalled.
    // SAFETY: it only tells this process's session.
    let own_sid = unsafe { libc::getsid(0) };
    assert!(!session_members(own_sid).is_empty());
    assert!(terminal_members(own_sid, 0).is_empty());
    assert!(terminal_members(own_sid, -12345).is_empty());
}

#[test]
fn the_exit_arrives_promptly_although_a_left_over_job_holds_the_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh(dir.path()));
    s.write(b"(trap '' HUP; while :; do echo noise; sleep 0.01; done) & echo started\n")
        .unwrap();
    c.wait_output("started");
    eventually("the job starts", Duration::from_secs(5), || {
        s.members().len() >= 2
    });
    // Recorded while the job still has the terminal: after the shell exits it has none and cannot be identified.
    let plan = s.kill_plan();
    s.write(b"echo early; exit 3\n").unwrap();
    c.wait(Duration::from_secs(3), "exit", |seen| {
        !seen.exits.is_empty()
    });
    assert!(String::from_utf8_lossy(&c.output()).contains("early"));
    end(&plan);
    let seen = c.0 .0.lock().unwrap();
    assert_eq!((seen.exits.len(), seen.events_after_exit), (1, 0));
}

/// Ends the recorded processes synchronously, so none outlives the test (the asynchronous SIGKILL of `kill` would die
/// with the test process).
fn end(plan: &kodare_lib::pty::session::KillPlan) {
    plan.hangup();
    std::thread::sleep(kodare_lib::pty::session::KILL_GRACE);
    plan.finish();
    eventually("nothing is left over", Duration::from_secs(3), || {
        plan.remaining().is_empty()
    });
}

// Input that is never read is refused, not buffered without bound.
#[test]
fn writing_never_blocks_when_the_program_does_not_read_input() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh(dir.path()));
    // Raw: a terminal that collects lines throws away what does not fit in one, so it would take input for ever, and
    // the queue filled only when the writer thread was slower than this loop.
    s.write(b"stty raw -echo; echo go$((1+1)); sleep 1000\n")
        .unwrap();
    c.wait_output("go2");
    let chunk = vec![b'a'; 4096];
    // A write that waited for the program would never return, so the loop runs beside the test.
    let (done, writes) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let refused = (0..2000).any(|_| s.write(&chunk).is_err());
        // The queue is full now. The quickest of several: a single write also measures how long a busy machine kept
        // this thread from running.
        let quickest = (0..10)
            .map(|_| {
                let t = Instant::now();
                let _ = s.write(&chunk);
                t.elapsed()
            })
            .min();
        let _ = done.send((refused, quickest));
    });
    let (refused, quickest) = writes
        .recv_timeout(Duration::from_secs(30))
        .expect("a write blocked");
    assert!(
        refused,
        "input that is never read must eventually be refused, not queued without bound"
    );
    assert!(
        quickest < Some(Duration::from_millis(50)),
        "write blocked for {quickest:?}"
    );
}

#[test]
fn dropping_a_session_never_types_into_the_terminal() {
    // portable-pty's writer would send "\n" + EOF on drop, completing a half-typed line.
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("got");
    let (s, c) = spawn(sh(dir.path()));
    s.write(b"trap '' HUP; echo wait$((1+1)); read l && echo \"[$l]\" > got\n")
        .unwrap();
    // The shell has reached `read` once it has printed what comes before it ("wait2", not the echo of the typed line).
    c.wait_output("wait2");
    s.write(b"half-typed").unwrap();
    // The terminal echoes what the shell's `read` was given.
    c.wait_output("half-typed");
    // Record the processes first: the shell ignores SIGHUP, so the test must end it itself.
    let plan = s.kill_plan();
    drop(s);
    // An absence check: nothing is there to wait for when a line is not completed, so a fixed wait stays (the fault
    // would act within milliseconds of the drop; the rest is room for a loaded machine).
    std::thread::sleep(Duration::from_millis(500));
    assert!(
        !out.exists(),
        "a line was completed: {:?}",
        std::fs::read_to_string(&out)
    );
    end(&plan);
}

#[test]
fn long_output_arrives_completely_and_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let mut spec = sh(dir.path());
    spec.args = vec!["-c".into(), "seq 200000; exit 7".into()];
    let (_s, c) = spawn(spec);
    assert_eq!(c.wait_exit().code, Some(7));
    // macOS's terminal repeats the CR now and then when its queue fills.
    let out = String::from_utf8(c.output()).unwrap().replace('\r', "");
    let mut lines = out.lines();
    for n in 1..=200_000 {
        assert_eq!(lines.next(), Some(n.to_string().as_str()));
    }
    assert_eq!(lines.next(), None);
}

#[test]
fn claude_session_variables_are_removed_only_when_started_inside_claude_code() {
    let removed = |names: &[&str]| {
        let env: Vec<_> = names.iter().map(|n| (n.into(), "x".into())).collect();
        claude_session_vars(env)
    };
    let session = [
        "CLAUDECODE",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_MESSAGING_TOKEN",
        "CLAUDE_PID",
    ];
    let users = ["HOME", "CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY"];
    assert_eq!(removed(&[&session[..], &users].concat()), session);
    // Any one session marker is enough.
    assert_eq!(removed(&["CLAUDE_CODE_MESSAGING_TOKEN"]).len(), 1);
    assert!(removed(&["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_PID", "HOME"]).is_empty());
}
