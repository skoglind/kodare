//! Starts a terminal's shell in a scope of its own (Linux, `platform::terminal_scope`).
//!
//! The scope is made for a process that exists, and nothing may be started outside it. So the child waits between fork
//! and exec: it tells its pid, a helper thread asks systemd for the scope and answers when the child is in it. Its pid,
//! session and controlling terminal are what portable-pty would give it. portable-pty has no place for that wait, so
//! the fork is made here.

use std::io::{Read, Write};
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use super::{EnvChanges, Master, Placement, Scope, SpawnSpec};
use crate::error::{AppError, AppResult};
use crate::platform::{pipe::cloexec_pipe, terminal_scope::MAX_WAIT};

/// The child's answer that it is in its scope, and that it is not.
const IN_SCOPE: u8 = 1;
const NO_SCOPE: u8 = 0;

/// Starts `spec` on a new PTY in the scope `placement` gives. Without a scope the shell starts all the same.
pub(super) fn spawn(
    spec: &SpawnSpec,
    env: EnvChanges,
    placement: Placement,
) -> AppResult<(Master, super::Child, i32, Option<Scope>)> {
    let pty = super::open_pty(spec)?;
    let tty = pty
        .master
        .tty_name()
        .ok_or_else(|| AppError::Io("the terminal has no name".into()))?;
    let tty = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOCTTY)
        .open(&tty)
        .map_err(|e| AppError::io_at(&tty, e))?;
    drop(pty.slave);
    let stdio = || tty.try_clone().map(Stdio::from).map_err(pipe_error);

    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args)
        .stdin(stdio()?)
        .stdout(stdio()?)
        .stderr(stdio()?);
    if std::env::var_os("SHELL").is_none() {
        cmd.env("SHELL", super::passwd_shell());
    }
    for (name, value) in env {
        match value {
            Some(value) => cmd.env(name, value),
            None => cmd.env_remove(name),
        };
    }
    if spec.cwd.is_dir() {
        cmd.current_dir(&spec.cwd);
    } else if let Some(home) = kodare_core::xdg::home() {
        cmd.current_dir(home);
    }

    let (pid_read, pid_write) = cloexec_pipe(false).map_err(pipe_error)?;
    let (go_read, go_write) = cloexec_pipe(false).map_err(pipe_error)?;
    let oom_score = placement
        .group
        .oom_score_adj()
        .map(|adj| adj.to_string().into_bytes());
    let child_end = ChildEnd {
        pid: pid_write.as_raw_fd(),
        go: go_read.as_raw_fd(),
        oom_score,
    };
    // SAFETY: `prepare` makes only system calls and allocates nothing.
    unsafe { cmd.pre_exec(move || child_end.prepare()) };

    let (scope_to, scope_from) = mpsc::channel();
    super::spawn_named("kodare-pty-scope", move || {
        let mut pid = [0u8; 4];
        // Ends without a pid when the fork failed.
        if std::fs::File::from(pid_read).read_exact(&mut pid).is_err() {
            return;
        }
        let scope = placement
            .group
            .enclose(&placement.id, i32::from_ne_bytes(pid));
        let answer = if scope.is_some() { IN_SCOPE } else { NO_SCOPE };
        let _ = scope_to.send(scope);
        let _ = std::fs::File::from(go_write).write_all(&[answer]);
    })?;
    // Returns when the child has called exec.
    let child = cmd.spawn();
    drop(pid_write);
    let child = child.map_err(|e| super::not_started(spec, e))?;
    let scope = scope_from
        .recv_timeout(Duration::from_millis(100))
        .unwrap_or_default();
    let pid = child.id() as i32;
    Ok((pty.master, Box::new(child), pid, scope))
}

fn pipe_error(e: std::io::Error) -> AppError {
    AppError::Io(format!("could not start the terminal: {e}"))
}

/// What the child has of Kodare between fork and exec.
struct ChildEnd {
    /// Where it writes its pid.
    pid: RawFd,
    /// Where the answer comes.
    go: RawFd,
    /// The text for its `oom_score_adj`.
    oom_score: Option<Vec<u8>>,
}

impl ChildEnd {
    /// Only system calls: the child of a program with threads may not even allocate.
    fn prepare(&self) -> std::io::Result<()> {
        let failed = || Err(std::io::Error::last_os_error());
        // SAFETY: plain system calls on this process's own descriptors and buffers.
        unsafe {
            for signal in [
                libc::SIGCHLD,
                libc::SIGHUP,
                libc::SIGINT,
                libc::SIGQUIT,
                libc::SIGTERM,
                libc::SIGALRM,
            ] {
                libc::signal(signal, libc::SIG_DFL);
            }
            let none: libc::sigset_t = std::mem::zeroed();
            libc::sigprocmask(libc::SIG_SETMASK, &none, std::ptr::null_mut());
            if libc::setsid() == -1 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) == -1 {
                return failed();
            }
            let pid = libc::getpid().to_ne_bytes();
            if libc::write(self.pid, pid.as_ptr().cast(), pid.len()) == pid.len() as isize
                && self.answer() == IN_SCOPE
            {
                self.go_first();
            }
            kodare_core::process::close_the_rest_at_exec();
        }
        Ok(())
    }

    /// Waits for the helper's answer; [`NO_SCOPE`] when none comes.
    unsafe fn answer(&self) -> u8 {
        let mut fd = libc::pollfd {
            fd: self.go,
            events: libc::POLLIN,
            revents: 0,
        };
        let mut answer = NO_SCOPE;
        // Longer than the helper itself waits.
        let limit = 2 * MAX_WAIT.as_millis() as libc::c_int;
        // SAFETY: one descriptor and one byte, as told, in locals that outlive the calls.
        unsafe {
            if libc::poll(&mut fd, 1, limit) == 1 {
                libc::read(self.go, (&raw mut answer).cast(), 1);
            }
        }
        answer
    }

    /// Lets the kernel choose this terminal's programs before Kodare when memory runs out.
    unsafe fn go_first(&self) {
        let Some(score) = &self.oom_score else {
            return;
        };
        let path = c"/proc/self/oom_score_adj".as_ptr();
        // SAFETY: a C string and a buffer of the length told; the descriptor is this function's own.
        unsafe {
            let fd = libc::open(path, libc::O_WRONLY | libc::O_CLOEXEC);
            if fd >= 0 {
                libc::write(fd, score.as_ptr().cast(), score.len());
                libc::close(fd);
            }
        }
    }
}
