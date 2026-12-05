//! A terminal's own systemd scope from a snap (TASK-000128): the snap-scope check on real cgroup files, the
//! `systemd-run` launch, and — where the user's systemd answers (not in a container) — that the program really runs in
//! a new scope, as the same process, with the environment and folder it was given.
#![cfg(target_os = "linux")]

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use kodare_lib::platform::host::Launch;
use kodare_lib::platform::snap_scope::{
    find_in_path, in_snap_scope, probe, scoped, ScopeRunner, NO_EXPANSION, SYSTEMD_RUN_ARGS,
};

#[test]
fn a_snap_app_or_hook_scope_is_a_snap_scope() {
    // Ubuntu 24.04, the installed classic snap started from the menu (TASK-000035, §4.6).
    assert!(in_snap_scope(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/snap.kodare.kodare-3f1c2b7e-1d2a-4f60-9a51-0c8e2b6d4a11.scope\n"
    ));
    assert!(in_snap_scope(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/snap.kodare.hook.configure-0c8e2b6d.scope\n"
    ));
    // cgroup v1 hybrid: the unified line counts.
    assert!(in_snap_scope(
        "12:pids:/user.slice\n1:name=systemd:/user.slice/x.scope\n0::/user.slice/user@1000.service/app.slice/snap.code.code-1234.scope\n"
    ));
}

#[test]
fn a_desktop_scope_a_service_or_a_terminal_scope_is_not() {
    for f in [
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-app.kodare.Kodare-4242.scope\n",
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-Kodare@c9ac5a105efa424b9eccd9071ae30476.service\n",
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-p4242-i4243.scope\n",
        "0::/user.slice/user-1000.slice/session-2.scope\n",
        "0::/system.slice/snapd.service\n",
        "0::/system.slice/snap-core24-2308.mount\n",
        "0::/snap.scope\n",
        // Only the v1 systemd line names a snap: not where snapd looks on a unified system.
        "1:name=systemd:/snap.kodare.kodare-1.scope\n0::/user.slice/session-2.scope\n",
        "",
    ] {
        assert!(!in_snap_scope(f), "{f}");
    }
}

fn launch() -> Launch {
    Launch {
        program: "/bin/bash".into(),
        args: vec!["-l".into()],
        env: vec![
            ("KODARE_PTY_ID".into(), Some("7".into())),
            ("SNAP".into(), None),
        ],
        cwd: Some(PathBuf::from("/home/u/proj")),
    }
}

#[test]
fn the_launch_runs_through_systemd_run_with_the_same_environment_and_folder() {
    let l = launch();
    let runner = ScopeRunner::new(Path::new("/usr/bin/systemd-run"), true);
    let s = scoped(l.clone(), &runner);
    assert_eq!(s.program, OsString::from("/usr/bin/systemd-run"));
    let mut args: Vec<OsString> = SYSTEMD_RUN_ARGS.iter().map(OsString::from).collect();
    args.push(NO_EXPANSION.into());
    args.push("--".into());
    args.push("/bin/bash".into());
    args.push("-l".into());
    assert_eq!(s.args, args);
    assert_eq!(
        s.args[..2],
        [OsString::from("--user"), OsString::from("--scope")]
    );
    assert_eq!(s.env, l.env);
    assert_eq!(s.cwd, l.cwd);
    // Before systemd 254: no `--expand-environment` (and no expansion).
    let old = ScopeRunner::new(Path::new("/usr/bin/systemd-run"), false);
    assert!(!old.args.iter().any(|a| a == NO_EXPANSION));
    assert_eq!(old.args.last(), Some(&OsString::from("--")));
}

#[test]
fn systemd_run_is_found_in_the_path_s_absolute_folders() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let plain = bin.join("systemd-run");
    std::fs::write(&plain, "").unwrap();
    // Not executable: skipped.
    let path = format!("relative:{}", bin.display());
    assert_eq!(find_in_path(path.as_ref(), "systemd-run".as_ref()), None);
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&plain, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        find_in_path(path.as_ref(), "systemd-run".as_ref()),
        Some(plain)
    );
    assert_eq!(find_in_path("".as_ref(), "systemd-run".as_ref()), None);
}

/// The runner where the user's systemd answers (a desktop session; not CI's containers).
fn user_runner() -> Option<ScopeRunner> {
    probe(&find_in_path(
        std::env::var_os("PATH")?.as_ref(),
        "systemd-run".as_ref(),
    )?)
}

#[test]
fn the_program_runs_in_a_new_scope_as_the_same_process_with_its_environment() {
    let Some(runner) = user_runner() else {
        eprintln!("skipped: no user systemd here");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let l = Launch {
        program: "/bin/sh".into(),
        args: vec![
            "-c".into(),
            // `$$` and `${…}` as a shell script has them: not systemd's to expand.
            "echo \"$$\"; pwd; echo \"${KODARE_SCOPE_TEST}\" '$$'; cat /proc/self/cgroup".into(),
        ],
        env: vec![("KODARE_SCOPE_TEST".into(), Some("kept".into()))],
        cwd: Some(dir.path().to_path_buf()),
    };
    let s = scoped(l, &runner);
    let mut cmd = Command::new(&s.program);
    cmd.args(&s.args).current_dir(s.cwd.as_ref().unwrap());
    for (k, v) in &s.env {
        cmd.env(k, v.as_ref().unwrap());
    }
    let child = cmd.stdout(std::process::Stdio::piped()).spawn().unwrap();
    let pid = child.id();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let text = String::from_utf8(out.stdout).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    // `systemd-run --scope` executes the program in its own process: the terminal's session leader stays the same.
    assert_eq!(lines[0], pid.to_string(), "{text}");
    assert_eq!(
        Path::new(lines[1]).canonicalize().unwrap(),
        dir.path().canonicalize().unwrap()
    );
    assert_eq!(lines[2], "kept $$");
    let cgroup = lines[3..].join("\n");
    let ours = std::fs::read_to_string("/proc/self/cgroup").unwrap();
    assert_ne!(cgroup.trim(), ours.trim());
    let unit = cgroup
        .lines()
        .find_map(|l| l.strip_prefix("0::"))
        .and_then(|p| p.rsplit('/').next())
        .unwrap_or_default()
        .to_owned();
    assert!(
        unit.starts_with("run-") && unit.ends_with(".scope"),
        "{cgroup}"
    );
    assert!(!in_snap_scope(&cgroup));
}

/// A terminal as the snap starts it (`systemd-run … -- /bin/sh` on a PTY): the session's pid is the shell (job
/// control, the foreground detection and Ctrl+C work), its jobs are in the new scope, and killing ends them all.
#[test]
fn a_terminal_in_its_own_scope_keeps_job_control_and_is_killed_whole() {
    use kodare_lib::pty::session::{Session, SessionEvent, SpawnSpec};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    let Some(runner) = user_runner() else {
        eprintln!("skipped: no user systemd here");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let mut args = runner.args.clone();
    args.push("/bin/sh".into());
    let spec = SpawnSpec {
        program: runner.program.clone(),
        args,
        cwd: dir.path().to_path_buf(),
        env: vec![
            ("PS1".into(), "$ ".into()),
            ("ENV".into(), "".into()),
            ("HISTFILE".into(), "".into()),
        ],
        env_remove: vec![],
        cols: 80,
        rows: 24,
    };
    let out = Arc::new(Mutex::new(Vec::<u8>::new()));
    let sink_out = out.clone();
    let s = Session::spawn(spec, move |e| {
        if let SessionEvent::Output(b) = e {
            sink_out.lock().unwrap().extend_from_slice(&b);
        }
    })
    .expect("spawn");
    let wait_for = |what: &str, pred: &dyn Fn() -> bool| {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !pred() {
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {what}: {:?}",
                String::from_utf8_lossy(&out.lock().unwrap())
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let seen = |needle: &str| String::from_utf8_lossy(&out.lock().unwrap()).contains(needle);
    s.write(b"echo pid=$$ ready\n").unwrap();
    let ready = format!("pid={} ready", s.pid());
    wait_for("ready", &|| seen(&ready));
    std::thread::sleep(Duration::from_millis(200));
    assert!(!s.busy(), "idle prompt must not be busy");
    s.write(b"sleep 1000\n").unwrap();
    wait_for("busy", &|| s.busy());
    let fg = s.foreground_group().expect("a foreground group");
    let cgroup = std::fs::read_to_string(format!("/proc/{fg}/cgroup")).unwrap();
    assert!(
        cgroup.contains("/run-") && !in_snap_scope(&cgroup),
        "{cgroup}"
    );
    assert_ne!(
        cgroup.trim(),
        std::fs::read_to_string("/proc/self/cgroup").unwrap().trim()
    );
    s.write(b"\x03").unwrap();
    s.write(b"echo after$((1+1))\n").unwrap();
    wait_for("after2", &|| seen("after2"));
    wait_for("idle", &|| !s.busy());
    s.write(b"sleep 1001 &\n").unwrap();
    wait_for("a job", &|| s.members().len() >= 2);
    let members = s.members();
    s.kill();
    wait_for("the end of every member", &|| {
        members
            .iter()
            .all(|&p| !kodare_lib::platform::process::session_tty(p).is_some_and(|t| !t.zombie))
    });
}
