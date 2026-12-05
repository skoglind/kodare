//! A terminal's own systemd scope when Kodare runs in a snap's (TASK-000128).
//!
//! `snap run` puts Kodare in a transient scope of the user's systemd, `snap.<snap>.<app>-<uuid>.scope`, and everything
//! Kodare starts inherits that cgroup. snapd's refresh app awareness counts every process in a `snap.<snap>.*` cgroup
//! as the snap running, so a program started in a Kodare terminal (a shell, Claude Code, a `nohup`ed job, an `ssh`
//! control master) held a refresh back — also after Kodare itself quit (seen in the VMs, TASK-000035).
//!
//! When Kodare's own cgroup is a snap's scope (the classic snap, or a native Kodare started from another snap's
//! terminal), a terminal's program is started as `systemd-run --user --scope --quiet --collect … -- <program>
//! <args…>`: `systemd-run` asks the user's systemd for a new transient scope (`run-….scope` in `app.slice`), moves
//! itself into it and then **executes the program in the same process** — the terminal's session leader, its pid, its
//! environment (inherited, not the manager's), folder and controlling terminal stay as they were; job control, signals,
//! the foreground-process detection and the Claude Code hooks' variables work unchanged. Everything the shell starts
//! lives in that scope, which snapd does not count. The scope goes away (`--collect`) when its last process ends. The
//! same idea as VTE's terminals (GNOME Terminal, Ptyxis), each in a `vte-spawn-<uuid>.scope` of its own.
//!
//! The arguments reach the program untouched: since systemd 254 `systemd-run` can expand `$NAME`, `${NAME}` and `$$`
//! in them, as `ExecStart=` does, and newer releases (262 on Fedora 45; not 255 on Ubuntu 24.04) do it for `--scope`
//! by default too — a shell's `-c` script would change. So `--expand-environment=no` is passed where `systemd-run`
//! knows it, and nothing where it does not (before 254: no expansion).
//!
//! Only when it works: `systemd-run` is looked up once in the `PATH` children get and run once, with and else without
//! `--expand-environment=no`, as `systemd-run … -- echo '$$'`, which must print `$$`. Without that (no systemd, no
//! user manager, a container) the terminals start as before, in Kodare's cgroup. Natively (an `app-….scope` /
//! `….service` of the desktop), in a Flatpak sandbox (the programs run on the host through `flatpak-spawn`,
//! `platform::host`) and on macOS (no `/proc/self/cgroup`) nothing changes.
//!
//! Not for `proc::run`'s children (`git`, `gh`): a scope per call costs a round trip to the user's systemd on every
//! status poll, and they end with their call — but a `git` over SSH with `ControlPersist` leaves its `ssh` multiplexer
//! in the snap's scope, which holds a refresh back as long as it lives (the same as VS Code's snap, LP: #1999101).

use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use super::host::{self, Launch};

/// `systemd-run`'s arguments before the program (then [`NO_EXPANSION`] where it is known, and `--`).
pub const SYSTEMD_RUN_ARGS: &[&str] = &[
    "--user",
    "--scope",
    "--quiet",
    "--collect",
    "--description=Kodare terminal",
];

/// Arguments passed as they are (systemd 254+; newer releases expand by default for `--scope` too).
pub const NO_EXPANSION: &str = "--expand-environment=no";

/// What the probe passes: an expansion would turn it into `$`.
const PROBE_ARG: &str = "$$";

/// How long one check of `systemd-run` may take.
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// How to put a program in a scope of its own: `program` and `args` (ending in `--`) before the program's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeRunner {
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

impl ScopeRunner {
    /// `systemd-run` at `program`, with [`NO_EXPANSION`] or without.
    pub fn new(program: &Path, no_expansion: bool) -> Self {
        let mut args: Vec<OsString> = SYSTEMD_RUN_ARGS.iter().map(OsString::from).collect();
        if no_expansion {
            args.push(NO_EXPANSION.into());
        }
        args.push("--".into());
        ScopeRunner {
            program: program.to_path_buf(),
            args,
        }
    }
}

/// Whether the cgroup file's (`/proc/<pid>/cgroup`) unified line (`0::/…`) places the process in a snap's scope:
/// a component `snap.<snap>.<app or hook>….scope` (snapd's security tag).
pub fn in_snap_scope(cgroup_file: &str) -> bool {
    cgroup_file
        .lines()
        .filter_map(|l| l.strip_prefix("0::"))
        .flat_map(|path| path.split('/'))
        .any(|c| {
            c.strip_prefix("snap.")
                .and_then(|rest| rest.strip_suffix(".scope"))
                .is_some_and(|tag| tag.split('.').filter(|p| !p.is_empty()).count() >= 2)
        })
}

/// `launch` run through `runner` in a scope of its own (the folder and environment changes stay as they are).
pub fn scoped(launch: Launch, runner: &ScopeRunner) -> Launch {
    let mut args = runner.args.clone();
    args.push(launch.program);
    args.extend(launch.args);
    Launch {
        program: runner.program.as_os_str().to_owned(),
        args,
        env: launch.env,
        cwd: launch.cwd,
    }
}

/// A terminal's `launch` (from `host::terminal_launch`), in a scope of its own when Kodare runs in a snap's scope and
/// `systemd-run` works; else unchanged.
pub fn terminal(launch: Launch) -> Launch {
    match runner() {
        Some(runner) => scoped(launch, runner),
        None => launch,
    }
}

/// The runner, when terminals are to get a scope of their own (decided once).
fn runner() -> Option<&'static ScopeRunner> {
    static RUNNER: OnceLock<Option<ScopeRunner>> = OnceLock::new();
    RUNNER
        .get_or_init(|| {
            if host::sandboxed() {
                return None;
            }
            let cgroup = std::fs::read_to_string("/proc/self/cgroup").ok()?;
            if !in_snap_scope(&cgroup) {
                return None;
            }
            let path = crate::child_env::var_os("PATH")?;
            probe(&find_in_path(&path, OsStr::new("systemd-run"))?)
        })
        .as_ref()
}

/// The first executable `name` in the `:`-separated absolute folders of `path`.
pub fn find_in_path(path: &OsStr, name: &OsStr) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    path.as_bytes()
        .split(|b| *b == b':')
        .map(|d| Path::new(OsStr::from_bytes(d)))
        .filter(|d| d.is_absolute())
        .map(|d| d.join(name))
        .find(|p| {
            std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}

/// The runner for `systemd_run` when it starts a program in a scope of its own here (the user's manager answers) and
/// passes the program's arguments untouched: with [`NO_EXPANSION`], else (before systemd 254) without.
pub fn probe(systemd_run: &Path) -> Option<ScopeRunner> {
    [true, false]
        .into_iter()
        .map(|no_expansion| ScopeRunner::new(systemd_run, no_expansion))
        .find(echoes)
}

/// `runner` runs `echo '$$'`, which prints `$$`.
fn echoes(runner: &ScopeRunner) -> bool {
    let Ok(mut child) = Command::new(&runner.program)
        .args(&runner.args)
        .args(["echo", PROBE_ARG])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    status.is_some_and(|s| s.success()) && out == format!("{PROBE_ARG}\n")
}
