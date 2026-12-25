//! Starting programs with hostile input. `/bin/sh` plays the program.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStringExt;
use std::path::Path;
use std::time::{Duration, Instant};

use kodare_core::platform::os::process_alive;
use kodare_core::process::*;

const SOON: Duration = Duration::from_millis(400);
const LONG: Duration = Duration::from_secs(20);

fn sh<'a>(script: &'a str, timeout: Duration, max_stdout: usize) -> Spec<'a> {
    let args = vec![OsStr::new("-c"), OsStr::new(script)];
    Spec::new("/bin/sh", args, Path::new("/"), timeout, max_stdout)
}

/// Long before the programs here would end by themselves.
fn quickly<T>(work: impl FnOnce() -> T) -> T {
    let started = Instant::now();
    let result = work();
    assert!(started.elapsed() < Duration::from_secs(8));
    result
}

fn pid(out: &[u8]) -> u32 {
    let text = String::from_utf8_lossy(out);
    text.trim().parse().unwrap_or_else(|_| panic!("{text:?}"))
}

/// Within a moment: an orphan is a zombie until init reaps it.
fn ends(pid: u32) -> bool {
    (0..150).any(|_| {
        std::thread::sleep(Duration::from_millis(20));
        !process_alive(pid)
    })
}

#[test]
fn a_child_that_ignores_sigterm_ends_at_the_timeout() {
    let told = tempfile::NamedTempFile::new().unwrap();
    let script = |s: &str| format!("{s} > '{}'; wait", told.path().display());
    let stubborn = script("trap '' TERM HUP INT; echo $$") + "; while :; do sleep 1; done";
    let refused = quickly(|| run(&sh(&stubborn, SOON, 100)));
    assert_eq!(refused, Err(ProcError::Timeout("sh".into(), 0)));
    let shell = pid(&std::fs::read(told.path()).unwrap());
    assert!(!process_alive(shell), "it is reaped too");
}

#[test]
fn grandchildren_end_with_the_run() {
    let left = quickly(|| run(&sh("sleep 60 & echo $!", LONG, 100))).unwrap();
    assert_eq!(left.code, Some(0));
    assert!(ends(pid(&left.stdout)));
    let told = tempfile::NamedTempFile::new().unwrap();
    let both = format!("sleep 60 & echo $! > '{}'; wait", told.path().display());
    assert!(quickly(|| run(&sh(&both, SOON, 100))).is_err());
    assert!(ends(pid(&std::fs::read(told.path()).unwrap())));
}

#[test]
#[cfg(target_os = "linux")] // `setsid`
fn a_process_that_left_the_group_cannot_hold_a_call_open() {
    // `$!` is setsid itself: in the background it is no group leader, so it does not fork.
    let leaves = "setsid sleep 60 & echo $!";
    let end = |out: &[u8]| {
        // SAFETY: plain kill(2) on the `sleep` started above.
        unsafe { libc::kill(pid(out) as i32, libc::SIGKILL) };
    };
    let out = quickly(|| run(&sh(leaves, LONG, 100))).unwrap();
    end(&out.stdout);
    let mut passed = Vec::new();
    let spec = sh(leaves, SOON, 0);
    let code = quickly(|| pipe_through(&spec, b"", std::io::empty(), &mut passed));
    end(&passed);
    assert_eq!(code, Ok(Some(0)));
}

#[test]
fn endless_output_is_cut_and_ended() {
    let flood = quickly(|| run(&sh("yes", LONG, 1000)));
    assert_eq!(flood, Err(ProcError::OutputTooLarge("sh".into())));
    let errors = quickly(|| run(&sh("yes | head -c 9000000 >&2", LONG, 10))).unwrap();
    assert_eq!(errors.stderr.len(), STDERR_KEPT);
    // A filter's output is passed on, but not for ever.
    let mut out = std::io::sink();
    let code = quickly(|| pipe_through(&sh("yes", SOON, 0), b"", std::io::empty(), &mut out));
    assert_eq!(code, Ok(None));
}

/// Never from the working folder, which may be a project's.
#[test]
fn a_program_is_an_absolute_path_or_a_name_in_an_absolute_folder_of_path() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("own-sh");
    std::os::unix::fs::symlink("/bin/sh", &file).unwrap();
    let start = |program: &str| run(&Spec::new(program, vec![], dir.path(), LONG, 100));
    assert!(start("true").unwrap().success());
    for not in [
        "/no/such",
        "own-sh",
        "./own-sh",
        "../bin/sh",
        "-c",
        "",
        "..",
    ] {
        assert!(matches!(start(not), Err(ProcError::NotFound(_))), "{not:?}");
    }
    assert_eq!(find_in(dir.path().as_os_str(), "own-sh"), Some(file));
    // The same folder by a relative entry.
    let depth = std::env::current_dir().unwrap().components().count() - 1;
    let relative = Path::new(&"../".repeat(depth)).join(dir.path().strip_prefix("/").unwrap());
    assert!(is_executable(&relative.join("own-sh")));
    assert_eq!(find_in(relative.as_os_str(), "own-sh"), None);
}

#[test]
fn an_odd_environment_and_what_children_do_not_get() {
    let odd = |bytes: &[u8]| OsString::from_vec(bytes.to_vec());
    std::env::set_var(odd(b"ODD_\xff"), odd(b"\xfe\n"));
    std::env::set_var("ODD_KEPT", "");
    std::env::set_var("GIT_ODD_DIR", "/elsewhere");
    std::env::set_var("KODARE_JIRA_TOKEN", "secret");
    std::env::set_var("ODD_OWN", "1");
    kodare_core::child_env::keep_from_children("ODD_OWN");
    let spec = Spec {
        env: vec![("ODD_SET", "a=b".as_ref())],
        env_remove: vec!["GIT_*"],
        // Not by a shell: Ubuntu's passes on no name that is odd.
        ..Spec::new("env", vec![OsStr::new("-0")], Path::new("/"), LONG, 1 << 20)
    };
    let mut filtered = Vec::new();
    pipe_through(&spec, b"", std::io::empty(), &mut filtered).unwrap();
    for out in [run(&spec).unwrap().stdout, filtered] {
        let vars: Vec<&[u8]> = out.split(|b| *b == 0).collect();
        for there in [&b"ODD_\xff=\xfe\n"[..], b"ODD_KEPT=", b"ODD_SET=a=b"] {
            assert!(vars.contains(&there), "{}", there.escape_ascii());
        }
        for gone in ["GIT_ODD_DIR", "KODARE_JIRA_TOKEN", "ODD_OWN"] {
            assert!(
                !vars.iter().any(|v| v.starts_with(gone.as_bytes())),
                "{gone}"
            );
        }
    }
}

#[test]
fn a_detached_program_ends_at_its_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let mut spec = sh("echo $$ > pid.new; mv pid.new pid; exec sleep 60", SOON, 0);
    spec.cwd = dir.path();
    quickly(|| start_detached(&spec)).unwrap();
    let written = (0..100).find_map(|_| {
        std::thread::sleep(Duration::from_millis(20));
        std::fs::read(dir.path().join("pid")).ok()
    });
    assert!(ends(pid(&written.unwrap())));
}

#[test]
fn a_companion_ends_with_its_stdin_and_a_stubborn_one_is_ended() {
    use std::io::{BufRead, BufReader};
    let start = |script: &str| {
        let args = ["-c".into(), OsString::from(script)];
        let (it, out) =
            Companion::start(Path::new("/bin/sh"), &args, Path::new("/"), vec![]).unwrap();
        let mut first = String::new();
        BufReader::new(out).read_line(&mut first).unwrap();
        (it, first)
    };
    let (willing, _) = start("echo; exec cat");
    assert!(!willing.has_ended());
    willing.end();
    assert!(ends(willing.pid()) || willing.has_ended());
    let (stubborn, below) =
        start("trap '' HUP TERM; sleep 60 & echo $!; while :; do sleep 1; done");
    quickly(|| stubborn.end());
    assert!(ends(stubborn.pid()) && ends(pid(below.as_bytes())));
}
