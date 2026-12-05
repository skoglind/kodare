//! The host execution layer from inside a Flatpak sandbox (T-PUB-07a/b, TASK-000041/42): a program run with
//! `proc::run`, a terminal (PTY) and the host process queries, against the real host. Natively there is no host to
//! reach: every test here returns at once unless `/.flatpak-info` exists. Run in the sandbox (the app's permissions,
//! `--talk-name=org.freedesktop.Flatpak`): build the test binary in the Flatpak's SDK and start it with
//! `flatpak run --command=<test binary> app.kodare.Kodare --nocapture --test-threads=1` (flatpak/build-local.sh, the
//! quality doc `flatpak-host-exec-2026-12-03.md`). It prints the measured costs.

use std::ffi::OsStr;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_lib::platform::{host, process};
use kodare_lib::proc::{self, Spec};
use kodare_lib::pty::session::{Session, SessionEvent, SpawnSpec};

fn in_flatpak() -> bool {
    host::sandboxed()
}

fn run(program: &str, args: &[&str]) -> proc::Output {
    proc::run(&Spec {
        program: OsStr::new(program),
        args: args.iter().map(OsStr::new).collect(),
        cwd: Path::new("/"),
        env: vec![("KODARE_TEST_VAR", "from kodare")],
        env_remove: vec![],
        timeout: Duration::from_secs(10),
        max_stdout: 1 << 20,
    })
    .expect("ran")
}

#[test]
fn programs_run_on_the_host_with_the_host_environment() {
    if !in_flatpak() {
        return;
    }
    let sandbox = std::fs::read_to_string("/etc/os-release").unwrap();
    let out = run("/bin/cat", &["/etc/os-release"]);
    let host_release = String::from_utf8_lossy(&out.stdout).into_owned();
    println!("sandbox: {:?}", sandbox.lines().next());
    println!("host:    {:?}", host_release.lines().next());
    assert!(out.success());
    assert_ne!(host_release, sandbox, "the program ran in the sandbox");
    // The variable Kodare sets reaches it; the sandbox's own PATH does not.
    let env = run("/usr/bin/env", &[]);
    let env = String::from_utf8_lossy(&env.stdout).into_owned();
    assert!(env.contains("KODARE_TEST_VAR=from kodare"));
    assert!(
        !env.lines().any(|l| l.starts_with("PATH=/app/bin")),
        "{env}"
    );
    assert!(!env.contains("FLATPAK_ID="));
    // The host's PATH is what lookups use; a missing program is "not found".
    let path = host::env_var("PATH").unwrap();
    println!("host PATH: {}", path.to_string_lossy());
    assert!(!path.to_string_lossy().starts_with("/app/bin"));
    let missing = proc::run(&Spec {
        program: OsStr::new("/nonexistent/kodare-nothing"),
        args: vec![],
        cwd: Path::new("/"),
        env: vec![],
        env_remove: vec![],
        timeout: Duration::from_secs(10),
        max_stdout: 1024,
    });
    assert!(
        matches!(missing, Err(proc::ProcError::NotFound(_))),
        "{missing:?}"
    );
    assert!(host::is_executable(Path::new("/bin/sh")));
    assert!(!host::is_executable(Path::new("/app/bin/kodare")));
    println!("host login shell: {:?}", host::host_passwd_shell());
    // Cost of one program on the host.
    let started = Instant::now();
    for _ in 0..10 {
        run("/bin/true", &[]);
    }
    println!(
        "proc::run(/bin/true) on the host: {:?} each",
        started.elapsed() / 10
    );
}

#[test]
fn a_terminal_runs_on_the_host_and_its_processes_are_seen() {
    if !in_flatpak() {
        return;
    }
    let output = Arc::new(Mutex::new(Vec::<u8>::new()));
    let sink = {
        let output = output.clone();
        move |e: SessionEvent| {
            if let SessionEvent::Output(b) = e {
                output.lock().unwrap().extend_from_slice(&b);
            }
        }
    };
    let home = std::env::var_os("HOME").unwrap();
    let spec = SpawnSpec {
        program: "/bin/sh".into(),
        args: vec![
            "-c".into(),
            "head -1 /etc/os-release; tty; echo ready; exec sleep 30".into(),
        ],
        cwd: Path::new(&home).to_path_buf(),
        env: vec![("TERM".into(), "xterm-256color".into())],
        env_remove: vec![],
        cols: 80,
        rows: 24,
    };
    let started = Instant::now();
    let session = Session::spawn(spec, sink).expect("spawned");
    println!("spawn with the host pid: {:?}", started.elapsed());
    let deadline = Instant::now() + Duration::from_secs(10);
    while !String::from_utf8_lossy(&output.lock().unwrap()).contains("ready") {
        assert!(Instant::now() < deadline, "no output");
        std::thread::sleep(Duration::from_millis(20));
    }
    let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
    println!("terminal said: {text:?}");
    assert!(
        !text.contains("Flatpak runtime"),
        "the terminal ran in the sandbox"
    );
    assert!(!text.contains("not a tty"), "no terminal on the host");
    let pid = session.pid();
    println!("host pid {pid}");
    assert!(pid > 0, "the host pid was not reported");
    // `exec sleep`: the shell became sleep, in the foreground of its own terminal.
    std::thread::sleep(Duration::from_millis(200));
    let cmd = process::cmdline(pid).expect("the host process's command line");
    assert!(
        cmd.starts_with(b"sleep\0"),
        "{:?}",
        String::from_utf8_lossy(&cmd)
    );
    assert_eq!(process::foreground_group(pid), Some(pid));
    assert_eq!(session.foreground_group(), Some(pid));
    assert!(!session.busy());
    assert_eq!(process::cwd(pid).as_deref(), Some(Path::new(&home)));
    assert!(session.members().contains(&pid));
    assert!(process::started_at_ms(pid as u32).is_some());
    assert_eq!(process::process_group(pid as u32), Some(pid));
    // Cost of the questions a status poll asks (uncached and cached).
    let t = Instant::now();
    for _ in 0..20 {
        process::cmdline(pid);
        std::thread::sleep(Duration::from_millis(160));
    }
    let uncached = (t.elapsed() - Duration::from_millis(160) * 20) / 20;
    let t = Instant::now();
    for _ in 0..100 {
        process::cmdline(pid);
    }
    println!(
        "host query: {uncached:?} uncached, {:?} cached; members scan {:?}",
        t.elapsed() / 100,
        {
            let t = Instant::now();
            session.members();
            t.elapsed()
        }
    );
    // A kill ends the host process.
    session.kill();
    let deadline = Instant::now() + Duration::from_secs(5);
    while process::session_tty(pid).is_some_and(|f| !f.zombie) {
        assert!(
            Instant::now() < deadline,
            "the host process survived the kill"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}
