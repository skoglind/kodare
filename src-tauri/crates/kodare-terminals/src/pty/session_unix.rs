//! A terminal's back end on Linux and macOS.
//!
//! All I/O goes through Kodare's own non-blocking duplicates of the master, never through portable-pty's writer,
//! whose `Drop` types `\n` and EOF into the terminal. The reader and the writer also `poll` a wake pipe, so they end
//! even if an escaped process keeps the terminal open.
//!
//! A kill records every process of the shell's session that has this PTY as controlling terminal, and signals only
//! those still in the session, the shell only while it is not reaped: never a reused pid. Processes that leave the
//! session (`setsid`, `systemd-run`) escape by design.

use kodare_core::sync::lock;
use std::ffi::OsString;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, SyncSender};
use std::sync::{Arc, Mutex};

use super::{Child, EnvChanges, Master, Msg, Placement, Recorded, Scope, SpawnSpec, BATCH_BYTES};
use crate::error::{AppError, AppResult};
use crate::platform::process;

pub(super) fn login_args(_shell: &Path) -> Vec<OsString> {
    vec!["-l".into()]
}

/// From the passwd database, else `$SHELL`, else `/bin/sh`.
pub fn passwd_shell() -> PathBuf {
    first_usable(
        passwd_entry_shell(),
        std::env::var_os("SHELL").map(PathBuf::from),
    )
}

/// One that refuses logins (`nologin`, `false`) would end every terminal at once.
fn first_usable(account: Option<PathBuf>, environment: Option<PathBuf>) -> PathBuf {
    let usable = |p: &PathBuf| {
        !p.as_os_str().is_empty()
            && !matches!(
                p.file_name().and_then(|n| n.to_str()),
                Some("nologin" | "false")
            )
    };
    account
        .filter(usable)
        .or_else(|| environment.filter(usable))
        .unwrap_or_else(|| PathBuf::from("/bin/sh"))
}

fn passwd_entry_shell() -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut buf = vec![0 as libc::c_char; 4096];
    loop {
        // SAFETY: a C struct of numbers and pointers, for which zero is a value.
        let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
        let mut result: *mut libc::passwd = std::ptr::null_mut();
        // SAFETY: getpwuid_r writes into `pwd` and `buf` (whose length we pass) and sets `result` to `&pwd` or null.
        // The strings in `pwd` point into `buf`, which outlives their use below.
        let rc = unsafe {
            libc::getpwuid_r(
                libc::getuid(),
                &mut pwd,
                buf.as_mut_ptr(),
                buf.len(),
                &mut result,
            )
        };
        if rc == libc::ERANGE && buf.len() < 1 << 20 {
            buf.resize(buf.len() * 2, 0);
            continue;
        }
        if rc != 0 || result.is_null() || pwd.pw_shell.is_null() {
            return None;
        }
        // SAFETY: pw_shell is a NUL-terminated string inside `buf`.
        let s = unsafe { std::ffi::CStr::from_ptr(pwd.pw_shell) }.to_bytes();
        return (!s.is_empty()).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(s)));
    }
}

pub(super) struct Backend {
    pub(super) pid: i32,
    master: Mutex<Master>,
    /// The PTY's number as [`process::session_tty`] gives it (0: unknown).
    tty: i32,
    pub(super) wake: Wake,
}

pub(super) struct Io {
    read: OwnedFd,
    write: OwnedFd,
}

/// Starts `spec` on a new PTY, in a scope of its own when `placement` can give one.
pub(super) fn start(
    spec: &SpawnSpec,
    env: EnvChanges,
    placement: Option<Placement>,
) -> AppResult<(Backend, Io, Child, Option<Scope>)> {
    let wake = Wake::new()?;
    #[cfg(target_os = "linux")]
    let (master, child, pid, scope) = match placement.filter(|p| p.group.is_available()) {
        Some(placement) => super::scoped::spawn(spec, env, placement)?,
        None => {
            let (master, child, pid) = super::spawn_on_local_pty(spec, env)?;
            (master, child, pid, None)
        }
    };
    #[cfg(not(target_os = "linux"))]
    let (master, child, pid, scope) = {
        let _ = placement;
        let (master, child, pid) = super::spawn_on_local_pty(spec, env)?;
        (master, child, pid, None)
    };
    let fds = master
        .as_raw_fd()
        .ok_or_else(|| AppError::Io("the terminal has no descriptor".into()))
        .and_then(|fd| Ok((fd, dup(fd)?, dup(fd)?)));
    let (master_fd, read, write) = match fds {
        Ok(fds) => fds,
        Err(e) => {
            super::abandon(child);
            return Err(e);
        }
    };
    // O_NONBLOCK applies to the shared open file description (all duplicates).
    // SAFETY: fcntl on a valid descriptor.
    unsafe {
        let flags = libc::fcntl(master_fd, libc::F_GETFL);
        libc::fcntl(master_fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
    }
    // The child has called setsid + TIOCSCTTY before exec, and spawn returns after exec.
    let tty = process::session_tty(pid).map_or(0, |f| f.tty);
    let backend = Backend {
        pid,
        master: Mutex::new(master),
        tty,
        wake,
    };
    Ok((backend, Io { read, write }, child, scope))
}

impl Backend {
    pub(super) fn start_io(
        &self,
        io: Io,
        out: SyncSender<Msg>,
        input: Receiver<Vec<u8>>,
    ) -> AppResult<()> {
        let wake = self.wake.clone();
        super::spawn_named("kodare-pty-reader", move || read_loop(io.read, out, &wake))?;
        let wake = self.wake.clone();
        super::spawn_named("kodare-pty-writer", move || {
            write_loop(io.write, input, &wake)
        })
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        super::resize(&**lock(&self.master), cols, rows)
    }

    pub(super) fn foreground_group(&self) -> Option<i32> {
        lock(&self.master).process_group_leader()
    }

    pub(super) fn cwd(&self) -> Option<PathBuf> {
        process::cwd(self.pid)
    }

    /// Session id = the shell's pid and controlling terminal = this PTY.
    pub(super) fn members(&self) -> Vec<i32> {
        terminal_members(self.pid, self.tty)
    }

    pub(super) fn kill_plan(&self, recorded: Recorded) -> KillPlan {
        KillPlan(recorded)
    }
}

pub struct KillPlan(Recorded);

impl KillPlan {
    /// Still in the session, which a reused pid cannot join; the shell only while it has not been reaped.
    pub fn remaining(&self) -> Vec<i32> {
        self.0.remaining(|pid| {
            process::session_tty(pid).is_some_and(|f| f.session == self.0.shell && !f.zombie)
        })
    }

    pub fn hangup(&self) {
        self.signal(libc::SIGHUP);
    }

    pub fn finish(&self) {
        self.signal(libc::SIGKILL);
    }

    fn signal(&self, sig: libc::c_int) {
        for pid in self.remaining() {
            process::signal(pid, sig);
        }
    }
}

pub(in crate::pty) fn in_foreground(pid: u32, group: i32) -> bool {
    process::process_group(pid) == Some(group)
}

/// Hangs up the process group, as a closed terminal does, or ends it at once.
pub(in crate::pty) fn end_group(group: i32, at_once: bool) {
    let signal = if at_once { libc::SIGKILL } else { libc::SIGHUP };
    process::signal(-group, signal);
}

/// A `tty` of 0 (unknown) matches nothing: an unidentified terminal is never signalled by scanning.
pub fn terminal_members(sid: i32, tty: i32) -> Vec<i32> {
    if tty == 0 || sid <= 0 {
        return Vec::new();
    }
    process::members(sid, Some(tty))
}

/// Whatever their terminal; for tests and diagnostics.
pub fn session_members(sid: i32) -> Vec<i32> {
    process::members(sid, None)
}

/// Its read end stays readable once fired: wakes `poll` in the reader and the writer.
#[derive(Clone)]
pub(super) struct Wake(Arc<(OwnedFd, OwnedFd)>);

impl Wake {
    fn new() -> AppResult<Wake> {
        let (read, write) = crate::platform::pipe::cloexec_pipe(true)
            .map_err(|e| AppError::Io(format!("could not create a pipe: {e}")))?;
        Ok(Wake(Arc::new((read, write))))
    }

    fn fd(&self) -> RawFd {
        self.0 .0.as_raw_fd()
    }

    pub(super) fn fire(&self) {
        // SAFETY: writes one byte from a valid buffer to an owned descriptor; a full pipe (already fired) is fine.
        unsafe {
            libc::write(self.0 .1.as_raw_fd(), [1u8].as_ptr().cast(), 1);
        }
    }
}

fn dup(fd: RawFd) -> AppResult<OwnedFd> {
    // SAFETY: F_DUPFD_CLOEXEC returns a new descriptor we own, or -1.
    let new = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if new < 0 {
        return Err(AppError::Io(format!(
            "could not duplicate the terminal descriptor: {}",
            std::io::Error::last_os_error()
        )));
    }
    // SAFETY: `new` is valid, checked above, and nobody else's.
    Ok(unsafe { OwnedFd::from_raw_fd(new) })
}

/// False when woken.
fn wait_for(fd: RawFd, events: libc::c_short, wake: RawFd) -> bool {
    loop {
        let mut fds = [
            libc::pollfd {
                fd,
                events,
                revents: 0,
            },
            libc::pollfd {
                fd: wake,
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        // SAFETY: poll on two valid descriptors with a correctly sized array.
        let n = unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) };
        if n < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return false;
        }
        if fds[1].revents != 0 {
            return false;
        }
        if fds[0].revents != 0 {
            return true;
        }
    }
}

fn read_loop(fd: OwnedFd, out: SyncSender<Msg>, wake: &Wake) {
    let raw = fd.as_raw_fd();
    let mut buf = vec![0u8; BATCH_BYTES];
    loop {
        if !wait_for(raw, libc::POLLIN, wake.fd()) {
            break;
        }
        // SAFETY: reads into a valid buffer of the given length from an owned descriptor.
        let n = unsafe { libc::read(raw, buf.as_mut_ptr().cast(), buf.len()) };
        if n > 0 {
            if out.send(Msg::Chunk(buf[..n as usize].to_vec())).is_err() {
                break;
            }
        } else if n == 0 {
            break;
        } else {
            match std::io::Error::last_os_error().kind() {
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted => {}
                // EIO once every slave descriptor is closed.
                _ => break,
            }
        }
    }
}

fn write_loop(fd: OwnedFd, input: Receiver<Vec<u8>>, wake: &Wake) {
    let raw = fd.as_raw_fd();
    while let Ok(data) = input.recv() {
        let mut rest: &[u8] = &data;
        while !rest.is_empty() {
            // SAFETY: writes from a valid slice to an owned descriptor.
            let n = unsafe { libc::write(raw, rest.as_ptr().cast(), rest.len()) };
            if n >= 0 {
                rest = &rest[n as usize..];
                continue;
            }
            match std::io::Error::last_os_error().kind() {
                std::io::ErrorKind::Interrupted => {}
                std::io::ErrorKind::WouldBlock => {
                    if !wait_for(raw, libc::POLLOUT, wake.fd()) {
                        return;
                    }
                }
                _ => return,
            }
        }
    }
}
