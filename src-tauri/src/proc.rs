//! Running external programs outside a terminal (ADR-0012, T-M9-03): the only place that spawns non-PTY processes.
//!
//! A program runs from an argument vector (no shell), with `stdin` closed, in a given directory, in its own process
//! group. Its output is capped; past the cap, or past the timeout, the whole group is killed. It is always waited
//! for (no zombies). Errors are typed so a caller can tell "the program is not installed" from "it failed".
//!
//! In a Flatpak sandbox the program runs on the host (`platform::host`, T-PUB-07a): the process here is
//! `flatpak-spawn`, which passes the pipes on and exits with the program's code. A kill of its group (timeout, output
//! cap) ends `flatpak-spawn`, and the session helper then sends SIGINT to the program's group on the host
//! (`--watch-bus`).
//!
//! Windows (TASK-000132): the group is a job object ([`kodare_core::platform::os::ProcessTree`]) that kills the
//! program and what it started, at the same moments a group is killed here, and at the latest when the run ends; the
//! program starts without a console window of its own (`CREATE_NO_WINDOW`: Kodare is a GUI process, and each `git`
//! would flash one).

use std::ffi::{OsStr, OsString};
use std::io::Read;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::platform::host;

/// What to run.
pub struct Spec<'a> {
    pub program: &'a OsStr,
    pub args: Vec<&'a OsStr>,
    pub cwd: &'a Path,
    /// Variables set for the program.
    pub env: Vec<(&'a str, &'a str)>,
    /// Variables removed: exact names, or prefixes ending in `*` (e.g. `GIT_*`).
    pub env_remove: Vec<&'a str>,
    pub timeout: Duration,
    /// Bytes kept of stdout; more fails the run with [`ProcError::OutputTooLarge`].
    pub max_stdout: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Output {
    pub stdout: Vec<u8>,
    /// At most [`STDERR_KEPT`] bytes.
    pub stderr: Vec<u8>,
    /// The exit code (None: ended by a signal).
    pub code: Option<i32>,
}

impl Output {
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }

    /// The first line of stderr, trimmed (for messages).
    pub fn stderr_line(&self) -> String {
        String::from_utf8_lossy(&self.stderr)
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim()
            .to_owned()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ProcError {
    #[error("{0} was not found")]
    NotFound(String),
    #[error("{0} did not finish within {1} s")]
    Timeout(String, u64),
    #[error("{0} wrote more output than Kodare reads")]
    OutputTooLarge(String),
    #[error("could not run {0}: {1}")]
    Io(String, String),
}

/// Bytes of stderr kept.
pub const STDERR_KEPT: usize = 16 * 1024;

/// Runs `spec` to its end (or the timeout / output cap). A non-zero exit is not an error here: see [`Output::code`].
pub fn run(spec: &Spec<'_>) -> Result<Output, ProcError> {
    run_mode(spec, false).map(|t| t.output)
}

/// What [`run_tail`] gives: the output (stdout: its last `max_stdout` bytes) and whether it was cut or stopped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tail {
    pub output: Output,
    /// More than `max_stdout` bytes came: only the last ones are kept.
    pub truncated: bool,
    /// The program was still running at the timeout and was ended (e.g. one that follows a log).
    pub timed_out: bool,
}

/// Like [`run`], for output whose end matters (a log, F-M10-R-01): stdout keeps its last `max_stdout` bytes instead
/// of failing, and a timeout ends the program and returns what it wrote.
pub fn run_tail(spec: &Spec<'_>) -> Result<Tail, ProcError> {
    run_mode(spec, true)
}

fn run_mode(spec: &Spec<'_>, tail: bool) -> Result<Tail, ProcError> {
    let name = Path::new(spec.program)
        .file_name()
        .unwrap_or(spec.program)
        .to_string_lossy()
        .into_owned();
    // Without the AppImage's additions (T-INV-12, PLAT-03).
    let mut env: Vec<(OsString, Option<OsString>)> = crate::child_env::current();
    // What the program would inherit: this process's environment, or the host's from the Flatpak (T-PUB-07a).
    for (key, _) in host::env_vars() {
        let name = key.to_string_lossy();
        let removed = spec.env_remove.iter().any(|r| match r.strip_suffix('*') {
            Some(prefix) => name.starts_with(prefix),
            None => name == *r,
        });
        if removed {
            env.push((key, None));
        }
    }
    for (key, value) in &spec.env {
        env.push((key.into(), Some(value.into())));
    }
    // Never into a program Kodare runs (F-M11-S-01).
    env.push((crate::secrets::ENV_TOKEN.into(), None));
    let args: Vec<OsString> = spec.args.iter().map(|a| a.to_os_string()).collect();
    // Here, or on the host from the Flatpak (T-PUB-07a): the one place that decides.
    let launch = host::launch(spec.program, &args, Some(spec.cwd), env);
    let mut command = Command::new(&launch.program);
    command
        .args(&launch.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
    if let Some(cwd) = &launch.cwd {
        command.current_dir(cwd);
    }
    for (key, value) in &launch.env {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    let mut child = command.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ProcError::NotFound(name.clone()),
        _ => ProcError::Io(name.clone(), e.to_string()),
    })?;
    #[cfg(unix)]
    let kill_group = {
        let pid = child.id() as libc::pid_t;
        move || {
            // The group id is the child's pid (process_group(0)); negative: the whole group.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    };
    #[cfg(windows)]
    let kill_group = {
        let tree = kodare_core::platform::os::ProcessTree::new()
            .and_then(|t| t.add(child.id()).map(|()| t));
        let tree = match tree {
            Ok(tree) => Arc::new(tree),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(ProcError::Io(name, format!("no job object for it: {e}")));
            }
        };
        move || tree.kill()
    };

    let too_large = Arc::new(AtomicBool::new(false));
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let cap = spec.max_stdout;
    let flag = Arc::clone(&too_large);
    // The readers fill shared buffers, so what they read is there even if they do not finish (F-M10-S-02).
    let out_buf: Shared = Arc::default();
    let err_buf: Shared = Arc::default();
    let (out_tx, out_rx) = std::sync::mpsc::channel::<()>();
    let (err_tx, err_rx) = std::sync::mpsc::channel::<()>();
    let out_kept = Arc::clone(&out_buf);
    // The reader's own copy (Unix: the closure is Copy; Windows: it shares the job).
    #[cfg(unix)]
    let kill_from_reader = kill_group;
    #[cfg(windows)]
    let kill_from_reader = kill_group.clone();
    std::thread::spawn(move || {
        if tail {
            read_tail(stdout, cap, &flag, &out_kept)
        } else {
            read_capped(stdout, cap, &out_kept, &|| {
                flag.store(true, Ordering::SeqCst);
                kill_from_reader();
            })
        }
        let _ = out_tx.send(());
    });
    let err_kept = Arc::clone(&err_buf);
    std::thread::spawn(move || {
        read_capped(stderr, STDERR_KEPT, &err_kept, &|| {});
        let _ = err_tx.send(());
    });

    let deadline = Instant::now() + spec.timeout;
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                timed_out = true;
                kill_group();
                break child.wait().ok();
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
            Err(e) => {
                kill_group();
                let _ = child.wait();
                return Err(ProcError::Io(name, e.to_string()));
            }
        }
    };
    // A grandchild holding the pipes open would keep the readers going: the group is gone after a kill; after a
    // normal exit, a straggler gets killed too, so the readers end.
    kill_group();
    // A process that left the group (setsid) may still hold the pipes: the readers get a short grace period, then
    // what they read is used without them (F-M10-S-02; the detached reader ends when that process closes the pipe).
    let grace = Instant::now() + Duration::from_secs(1);
    let left = || grace.saturating_duration_since(Instant::now());
    let _ = out_rx.recv_timeout(left());
    let _ = err_rx.recv_timeout(left());
    let take = |b: &Shared| std::mem::take(&mut *b.lock().unwrap_or_else(|e| e.into_inner()));
    let stdout = take(&out_buf);
    let stderr = take(&err_buf);
    let truncated = too_large.load(Ordering::SeqCst);
    // On the host a missing program is `flatpak-spawn`'s exit 1 with the session helper's message, not a spawn error.
    if launch.program != spec.program && status.and_then(|s| s.code()) == Some(1) {
        if let Some(reason) = host::host_start_failure(&stderr) {
            let path = Path::new(spec.program);
            return Err(if path.is_absolute() && host::is_executable(path) {
                ProcError::Io(name, reason)
            } else {
                ProcError::NotFound(name)
            });
        }
    }
    if timed_out && !tail {
        return Err(ProcError::Timeout(name, spec.timeout.as_secs()));
    }
    if truncated && !tail {
        return Err(ProcError::OutputTooLarge(name));
    }
    Ok(Tail {
        output: Output {
            stdout,
            stderr,
            code: if timed_out {
                None
            } else {
                status.and_then(|s| s.code())
            },
        },
        truncated,
        timed_out,
    })
}

type Shared = Arc<std::sync::Mutex<Vec<u8>>>;

/// `CREATE_NO_WINDOW` (Win32 process creation flag): a console program started by Kodare gets no console window.
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Reads `pipe` to its end keeping its last `cap` bytes in `kept`; sets `cut` when there were more.
fn read_tail(mut pipe: impl Read, cap: usize, cut: &AtomicBool, kept: &Shared) {
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
        kept.extend_from_slice(&buf[..n]);
        // Trimmed in batches, so the copy is amortised.
        if kept.len() > cap.saturating_mul(2).max(64 * 1024) {
            let drop = kept.len() - cap;
            kept.drain(..drop);
            cut.store(true, Ordering::SeqCst);
        }
    }
    let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
    if kept.len() > cap {
        let drop = kept.len() - cap;
        kept.drain(..drop);
        cut.store(true, Ordering::SeqCst);
    }
}

/// Reads `pipe` keeping at most `cap` bytes; `on_overflow` runs (once) when there is more, and the rest is read and
/// dropped (stdout: the caller kills the group then, which ends the pipe).
fn read_capped(mut pipe: impl Read, cap: usize, kept: &Shared, on_overflow: &dyn Fn()) {
    let mut overflowed = false;
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
        let room = cap.saturating_sub(kept.len());
        kept.extend_from_slice(&buf[..n.min(room)]);
        if n > room && !overflowed {
            overflowed = true;
            drop(kept);
            on_overflow();
        }
    }
}
