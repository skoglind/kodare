//! PTY sessions with a real PTY and `/bin/sh` (AC-M2-01, -03, -04, -05, -07, -08, -10, -11).
//!
//! Unix: `/bin/sh`, signals, sessions and controlling terminals. The ConPTY session on Windows (TASK-000132) is
//! covered by the unit tests of `pty::session` and `pty::claude`.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::pty::session::{
    claude_session_vars, session_members, terminal_env, terminal_members, ExitInfo, Session,
    SessionEvent, SpawnSpec,
};

#[derive(Default)]
struct Seen {
    output: Vec<u8>,
    exits: Vec<ExitInfo>,
    events_after_exit: usize,
}

#[derive(Clone, Default)]
struct Collector(Arc<(Mutex<Seen>, Condvar)>);

impl Collector {
    fn sink(&self) -> impl Fn(SessionEvent) + Send + 'static {
        let c = self.clone();
        move |event| {
            let (lock, cv) = &*c.0;
            let mut seen = lock.lock().unwrap();
            if !seen.exits.is_empty() {
                seen.events_after_exit += 1;
            }
            match event {
                SessionEvent::Output(bytes) => seen.output.extend_from_slice(&bytes),
                SessionEvent::Exit(info) => seen.exits.push(info),
            }
            cv.notify_all();
        }
    }

    /// Waits until `pred` holds, or panics after `timeout` with the output so far.
    fn wait(&self, timeout: Duration, what: &str, pred: impl Fn(&Seen) -> bool) {
        let (lock, cv) = &*self.0;
        let deadline = Instant::now() + timeout;
        let mut seen = lock.lock().unwrap();
        while !pred(&seen) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                let tail = &seen.output[seen.output.len().saturating_sub(300)..];
                panic!(
                    "timed out waiting for {what}; {} bytes of output, ending with {:?}",
                    seen.output.len(),
                    String::from_utf8_lossy(tail)
                );
            }
            seen = cv.wait_timeout(seen, left).unwrap().0;
        }
    }

    fn wait_output(&self, needle: &str) {
        self.wait(Duration::from_secs(10), needle, |s| {
            String::from_utf8_lossy(&s.output).contains(needle)
        });
    }

    fn wait_exit(&self) -> ExitInfo {
        self.wait(Duration::from_secs(10), "exit", |s| !s.exits.is_empty());
        self.0 .0.lock().unwrap().exits[0].clone()
    }

    fn output(&self) -> Vec<u8> {
        self.0 .0.lock().unwrap().output.clone()
    }
}

fn sh_spec(cwd: &Path) -> SpawnSpec {
    SpawnSpec {
        program: PathBuf::from("/bin/sh"),
        args: vec![],
        cwd: cwd.to_path_buf(),
        // An empty HISTFILE: the interactive shell (bash as `sh`) keeps no history, so the commands typed here never
        // end up in the user's own `~/.bash_history` (TASK-000115).
        env: vec![
            ("PS1".into(), "$ ".into()),
            ("ENV".into(), "".into()),
            ("HISTFILE".into(), "".into()),
        ],
        env_remove: vec![],
        cols: 80,
        rows: 24,
    }
}

fn spawn(spec: SpawnSpec) -> (Session, Collector) {
    let c = Collector::default();
    let s = Session::spawn(spec, c.sink()).expect("spawn");
    (s, c)
}

/// Running, not a zombie: in a container without an init (CI's), nothing reaps the killed jobs, which then stay in
/// /proc as zombies (state Z) — ended all the same. Through the platform seam, so macOS reads it too (TASK-000023).
fn alive(pid: i32) -> bool {
    kodare_lib::platform::process::session_tty(pid).is_some_and(|s| !s.zombie)
}

// AC-M2-01
#[test]
fn a_session_starts_in_the_given_directory() {
    let dir = tempfile::tempdir().unwrap();
    let canonical = dir.path().canonical().unwrap();
    let (s, c) = spawn(sh_spec(&canonical));
    s.write(b"echo \"[$(pwd)]\"\n").unwrap();
    c.wait_output(&format!("[{}]", canonical.display()));
}

// AC-M2-03
#[test]
fn resizing_changes_the_size_the_shell_sees() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh_spec(dir.path()));
    s.resize(101, 33).unwrap();
    s.write(b"stty size\n").unwrap();
    c.wait_output("33 101");
}

// AC-M2-04
#[test]
fn the_exit_code_is_reported_exactly_once_and_last() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh_spec(dir.path()));
    s.write(b"echo bye; exit 7\n").unwrap();
    let info = c.wait_exit();
    assert_eq!(
        info,
        ExitInfo {
            code: Some(7),
            signal: None
        }
    );
    std::thread::sleep(Duration::from_millis(400));
    let seen = c.0 .0.lock().unwrap();
    assert_eq!(seen.exits.len(), 1);
    assert_eq!(seen.events_after_exit, 0, "nothing may follow the exit");
    assert!(String::from_utf8_lossy(&seen.output).contains("bye"));
}

// AC-M2-05
#[test]
fn killing_ends_the_shell_and_its_jobs_even_one_that_ignores_sighup() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh_spec(dir.path()));
    // A background job that ignores SIGHUP (so only the SIGKILL step can end it) and a foreground job.
    s.write(b"sh -c 'trap \"\" HUP; exec sleep 1000' & sleep 1001\n")
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while s.members().len() < 3 {
        assert!(Instant::now() < deadline, "jobs did not start");
        std::thread::sleep(Duration::from_millis(20));
    }
    let members = s.members();
    assert_eq!(members.len(), session_members(s.pid()).len());
    s.kill();
    let deadline = Instant::now() + Duration::from_secs(3);
    while members.iter().any(|&p| alive(p)) {
        assert!(
            Instant::now() < deadline,
            "still alive after 3 s: {:?}",
            members.iter().filter(|&&p| alive(p)).collect::<Vec<_>>()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    let info = c.wait_exit();
    assert!(
        info.signal.is_some(),
        "the shell must end by a signal: {info:?}"
    );
}

// AC-M2-05: only processes of the session's own terminal are signalled.
#[test]
fn processes_of_another_terminal_are_never_matched() {
    // Same session id, different controlling terminal (or none): the scan must not pick them up. This is what
    // protects a reused pid from being signalled (F-T-M2-01-01).
    let own_sid = unsafe { libc::getsid(0) };
    assert!(!session_members(own_sid).is_empty());
    assert!(terminal_members(own_sid, 0).is_empty());
    assert!(terminal_members(own_sid, -12345).is_empty());
}

// AC-M2-04: the exit is reported promptly and only once, although a left-over job holds the terminal.
#[test]
fn the_exit_arrives_promptly_although_a_left_over_job_holds_the_terminal() {
    // On Linux the terminal is hung up when the session leader exits, so the job's later writes fail; the
    // forwarder's EXIT_DRAIN limit is a second line of defence for terminals that keep delivering output.
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh_spec(dir.path()));
    s.write(b"(trap '' HUP; while :; do echo noise; sleep 0.01; done) & echo started\n")
        .unwrap();
    c.wait_output("started");
    let deadline = Instant::now() + Duration::from_secs(5);
    while s.members().len() < 2 {
        assert!(Instant::now() < deadline, "job did not start");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Recorded while the job still has the terminal: after the shell exits it has none and cannot be identified.
    let plan = s.kill_plan();
    s.write(b"echo early; exit 3\n").unwrap();
    let started = Instant::now();
    c.wait(Duration::from_secs(3), "exit", |seen| {
        !seen.exits.is_empty()
    });
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "exit took {:?}",
        started.elapsed()
    );
    assert_eq!(c.wait_exit().code, Some(3));
    assert!(String::from_utf8_lossy(&c.output()).contains("early"));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(c.0 .0.lock().unwrap().events_after_exit, 0);
    end(&plan);
}

/// Ends the recorded processes synchronously, so none outlives the test (the asynchronous SIGKILL of `kill` would die
/// with the test process).
fn end(plan: &kodare_lib::pty::session::KillPlan) {
    plan.hangup();
    std::thread::sleep(kodare_lib::pty::session::KILL_GRACE);
    plan.finish();
    let deadline = Instant::now() + Duration::from_secs(3);
    while !plan.remaining().is_empty() {
        assert!(
            Instant::now() < deadline,
            "left-over processes: {:?}",
            plan.remaining()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

// AC-M2-11 (input side): input that is never read is refused, not buffered without bound.
#[test]
fn writing_never_blocks_when_the_program_does_not_read_input() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh_spec(dir.path()));
    s.write(b"stty -echo; echo go; sleep 1000\n").unwrap();
    c.wait_output("go");
    let chunk = vec![b'a'; 4096];
    let mut refused = false;
    for _ in 0..2000 {
        let t = Instant::now();
        let r = s.write(&chunk);
        assert!(
            t.elapsed() < Duration::from_millis(50),
            "write blocked for {:?}",
            t.elapsed()
        );
        if r.is_err() {
            refused = true;
            break;
        }
    }
    assert!(
        refused,
        "input that is never read must eventually be refused, not queued without bound"
    );
}

// No AC: review F-T-M2-01-02.
#[test]
fn dropping_a_session_never_types_into_the_terminal() {
    // portable-pty's writer would send "\n" + EOF on drop, completing a half-typed line (F-T-M2-01-02).
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("got");
    let (s, c) = spawn(sh_spec(dir.path()));
    s.write(b"trap '' HUP; read l && echo \"[$l]\" > got; echo waiting\n")
        .unwrap();
    std::thread::sleep(Duration::from_millis(300));
    s.write(b"half-typed").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    let _ = c;
    // Record the processes first: the shell ignores SIGHUP, so the test must end it itself.
    let plan = s.kill_plan();
    drop(s);
    std::thread::sleep(Duration::from_millis(1500));
    assert!(
        !out.exists(),
        "a line was completed: {:?}",
        std::fs::read_to_string(&out)
    );
    end(&plan);
}

// AC-M2-07, AC-M2-08
#[test]
fn ctrl_c_interrupts_the_foreground_job_and_busy_follows_it() {
    let dir = tempfile::tempdir().unwrap();
    let (s, c) = spawn(sh_spec(dir.path()));
    s.write(b"echo ready\n").unwrap();
    c.wait_output("ready");
    // Wait for the prompt after `ready` before sampling the idle state.
    std::thread::sleep(Duration::from_millis(200));
    assert!(!s.busy(), "idle prompt must not be busy");
    s.write(b"sleep 1000\n").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !s.busy() {
        assert!(Instant::now() < deadline, "busy never became true");
        std::thread::sleep(Duration::from_millis(20));
    }
    s.write(b"\x03").unwrap();
    s.write(b"echo after$((1+1))\n").unwrap();
    c.wait_output("after2");
    let deadline = Instant::now() + Duration::from_secs(5);
    while s.busy() {
        assert!(Instant::now() < deadline, "busy stayed true after Ctrl+C");
        std::thread::sleep(Duration::from_millis(20));
    }
}

// AC-M2-10
#[test]
fn a_login_shell_gets_the_terminal_environment() {
    let dir = tempfile::tempdir().unwrap();
    let mut spec =
        SpawnSpec::login_shell(PathBuf::from("/bin/sh"), dir.path().to_path_buf(), 80, 24);
    assert_eq!(spec.args, ["-l"]);
    assert_eq!(spec.env, terminal_env());
    // D-025 wiring: the login shell drops a surrounding Claude Code session's variables (none when not inside one).
    assert_eq!(spec.env_remove, claude_session_vars(std::env::vars_os()));
    // Its home is the test's folder: the shell reads neither the user's own login files nor writes their
    // `~/.bash_history` (TASK-000115).
    spec.env.push(("HOME".into(), dir.path().into()));
    let (s, c) = spawn(spec);
    s.write(b"echo \"<$TERM|$COLORTERM|$TERM_PROGRAM|${HOME:+home}>\"\n")
        .unwrap();
    c.wait_output("<xterm-256color|truecolor|kodare|home>");
}

// AC-M2-11
#[test]
fn fifty_megabytes_of_output_arrive_completely_and_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let mut spec = sh_spec(dir.path());
    spec.args = vec!["-c".into(), "yes | head -c 50000000".into()];
    let (_s, c) = spawn(spec);
    let started = Instant::now();
    c.wait(Duration::from_secs(120), "exit", |s| !s.exits.is_empty());
    eprintln!("50 MB delivered in {:?}", started.elapsed());
    let info = c.wait_exit();
    assert_eq!(info.code, Some(0));
    let out = c.output();
    // macOS's tty repeats the CR of ONLCR now and then when its output queue fills ("y\r\r\n"; TASK-000023): the same
    // on a screen. What this test is about — every byte of the program's output, in order — is checked after it.
    let out = if cfg!(target_os = "macos") {
        collapse_repeated_cr(&out)
    } else {
        out
    };
    // 25 000 000 lines "y\n"; the terminal turns each "\n" into "\r\n". On a mismatch, show where and what.
    let first_bad = out.chunks(3).position(|line| line != b"y\r\n");
    if out.len() != 75_000_000 || first_bad.is_some() {
        let at = first_bad.map_or(out.len().min(75_000_000), |i| i * 3);
        let shown = &out[at.saturating_sub(12)..out.len().min(at + 700)];
        panic!(
            "{} bytes, first difference at byte {at}: {:?}",
            out.len(),
            String::from_utf8_lossy(shown)
        );
    }
}

// D-025: Kodare started from inside a Claude Code session must not hand that session's variables to its terminals.
#[test]
fn claude_session_variables_are_removed_only_when_started_inside_claude_code() {
    let env = |pairs: &[(&str, &str)]| -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
        pairs.iter().map(|(k, v)| (k.into(), v.into())).collect()
    };
    let inside = env(&[
        ("HOME", "/home/u"),
        ("CLAUDECODE", "1"),
        ("CLAUDE_CODE_CHILD_SESSION", "1"),
        ("CLAUDE_CODE_MESSAGING_TOKEN", "secret"),
        ("CLAUDE_PID", "1"),
        ("CLAUDE_EFFORT", "high"),
        ("CLAUDE_AGENT_SDK_VERSION", "1"),
        ("MCP_CONNECTION_NONBLOCKING", "1"),
        ("AI_AGENT", "claude-code"),
        ("COREPACK_ENABLE_AUTO_PIN", "0"),
        ("GIT_EDITOR", "true"),
        ("CLAUDE_CONFIG_DIR", "/c"),
        ("ANTHROPIC_API_KEY", "k"),
        ("MCP_TIMEOUT", "1"),
    ]);
    assert_eq!(
        claude_session_vars(inside),
        [
            "CLAUDECODE",
            "CLAUDE_CODE_CHILD_SESSION",
            "CLAUDE_CODE_MESSAGING_TOKEN",
            "CLAUDE_PID",
            "CLAUDE_EFFORT",
            "CLAUDE_AGENT_SDK_VERSION",
            "MCP_CONNECTION_NONBLOCKING",
            "AI_AGENT",
            "COREPACK_ENABLE_AUTO_PIN",
            "GIT_EDITOR",
        ]
    );
    // A user's own editor is kept; any one session marker is enough.
    assert_eq!(
        claude_session_vars(env(&[
            ("CLAUDE_CODE_MESSAGING_TOKEN", "s"),
            ("GIT_EDITOR", "vim")
        ])),
        ["CLAUDE_CODE_MESSAGING_TOKEN"]
    );
    // Started normally: the user's own Claude Code configuration is left alone.
    assert!(claude_session_vars(env(&[
        ("HOME", "/h"),
        ("CLAUDE_CODE_USE_BEDROCK", "1"),
        ("CLAUDE_PID", "1"),
        ("GIT_EDITOR", "true"),
    ]))
    .is_empty());
}

#[test]
fn removed_variables_are_not_inherited_by_the_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let mut spec = sh_spec(dir.path());
    spec.env_remove = vec!["HOME".into()];
    let (s, c) = spawn(spec);
    s.write(b"echo \"<${HOME:-gone}>\"\n").unwrap();
    c.wait_output("<gone>");
}

/// `bytes` with each run of CRs before a LF cut to one ("\r\r\n" → "\r\n").
fn collapse_repeated_cr(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\r'
            && out.last() == Some(&b'\r')
            && bytes[i..].iter().find(|&&c| c != b'\r') == Some(&b'\n')
        {
            continue;
        }
        out.push(b);
    }
    out
}

#[test]
fn repeated_crs_before_a_newline_collapse_and_nothing_else_changes() {
    assert_eq!(
        collapse_repeated_cr(b"y\r\r\ny\r\ny\r\r\r\n"),
        b"y\r\ny\r\ny\r\n"
    );
    assert_eq!(collapse_repeated_cr(b"a\r\rb\r\n"), b"a\r\rb\r\n");
}
