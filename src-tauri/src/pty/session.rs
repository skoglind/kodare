//! One interactive shell on a real PTY (REQ-TERM-01..04, REQ-TERM-09..11, ADR-0003).
//!
//! portable-pty opens the PTY and starts the shell (session leader with the PTY as controlling terminal). All I/O
//! then goes through Kodare's own duplicates of the master descriptor (non-blocking), never through portable-pty's
//! writer, whose `Drop` would type `\n` + EOF into the terminal (F-T-M2-01-02).
//!
//! Threads per session:
//! - **reader**: `poll`s the master and a wake pipe; reads go into a *bounded* queue. When the consumer is slow the
//!   queue fills, the reader blocks, the kernel buffer fills and the writing program blocks — output is never
//!   buffered without bound (AC-M2-11).
//! - **writer**: writes queued input; when the terminal does not accept input it waits in `poll` (also on the wake
//!   pipe), so `write` never blocks the caller (F-T-M2-01-05).
//! - **forwarder**: batches output (up to [`BATCH_BYTES`] or [`BATCH_WINDOW`]) and hands it to the sink in order;
//!   delivers [`SessionEvent::Exit`] exactly once, last — at the latest [`EXIT_DRAIN`] after the shell exited, even if
//!   a left-over job keeps writing (F-T-M2-01-04).
//! - **waiter**: `wait()`s for the shell (the shell is always reaped).
//!
//! The wake pipe is fired when the forwarder finishes and when the session is dropped, so the reader and writer end
//! even if an escaped process keeps the terminal open (F-T-M2-01-03).
//!
//! Killing (AC-M2-05) records every process that belongs to the shell's session **and** has this PTY as controlling
//! terminal, sends SIGHUP, and after [`KILL_GRACE`] SIGKILL to those recorded processes that are still in the
//! session — the shell's own pid only while it has not been reaped. A reused process id can therefore never be
//! signalled (F-T-M2-01-01). Processes that leave the session (`setsid`, `systemd-run`) escape by design; only a
//! cgroup per terminal could catch them. From a snap each terminal gets a scope of its own (`platform::snap_scope`),
//! which keeps the terminal's pid and session as they are.
//!
//! In a Flatpak sandbox (T-PUB-07a/b) the program runs on the host. Its PTY is the host's when the host has Python 3
//! (`host_pty`, TASK-000124): a helper there opens it, starts the program and hands Kodare the master and the host pid,
//! so host programs see a named terminal. Otherwise (`platform::host::terminal_launch`) the PTY is this one: the child here
//! is `flatpak-spawn` with the PTY slave as stdin/stdout/stderr and **not** as its controlling terminal (the session
//! helper on the host makes the terminal the controlling terminal of the host process, which a sandbox session holding
//! it would refuse). The host process writes its pid to a file first; that pid is the session's [`Session::pid`], and
//! the foreground, the members and the signals go through `platform::process`, which asks the host. When the pid
//! cannot be learnt the session works as a plain terminal (no foreground, no members); `flatpak-spawn` itself is
//! signalled then (it forwards SIGHUP and SIGTERM), and closing the master hangs the host session up anyway.

use std::ffi::OsString;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};

use crate::error::{AppError, AppResult};
use crate::platform::{host, process, snap_scope};

/// How long a terminal started on the host may take to report its pid.
const HOST_PID_WAIT: Duration = Duration::from_secs(3);

/// Maximum bytes per delivered output batch.
pub const BATCH_BYTES: usize = 64 * 1024;
/// How long the forwarder waits for more output before delivering a partial batch.
pub const BATCH_WINDOW: Duration = Duration::from_millis(8);
/// Chunks the reader may queue before it blocks (≈ 1 MiB at full chunks).
const QUEUE_CHUNKS: usize = 16;
/// Input writes that may wait for the terminal before `write` reports it as not accepting input.
const INPUT_QUEUE: usize = 256;
/// After the shell exits, how long output that is still arriving is delivered before the exit (a left-over job may
/// hold the PTY open; its later output belongs to no live shell).
pub const EXIT_DRAIN: Duration = Duration::from_millis(200);
/// Time between SIGHUP and SIGKILL when a session is killed.
pub const KILL_GRACE: Duration = Duration::from_millis(500);
/// Output sent to the frontend but not yet acknowledged (written by xterm) above which the forwarder waits: the reader
/// then stops reading and the program blocks, like with any terminal that cannot keep up (AC-M2-11, F-M2-T-02).
pub const FLOW_HIGH_WATER: u64 = 4 * 1024 * 1024;

/// Credit-based flow control between the forwarder and the frontend (`pty_ack`). Closing (the shell exited or was
/// killed) ends every wait, so the I/O threads never stay blocked.
#[derive(Default)]
pub struct FlowControl {
    state: Mutex<(u64, bool)>,
    changed: std::sync::Condvar,
}

impl FlowControl {
    /// Blocks while more than [`FLOW_HIGH_WATER`] bytes are unacknowledged, unless closed.
    fn wait_for_room(&self) {
        let mut st = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        while st.0 > FLOW_HIGH_WATER && !st.1 {
            st = self
                .changed
                .wait(st)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }
    fn sent(&self, n: usize) {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .0 += n as u64;
    }
    /// The frontend has written `n` more bytes.
    pub fn ack(&self, n: u64) {
        let mut st = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        st.0 = st.0.saturating_sub(n);
        self.changed.notify_all();
    }
    pub fn close(&self) {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .1 = true;
        self.changed.notify_all();
    }
    /// Bytes sent but not acknowledged (tests and diagnostics).
    pub fn unacknowledged(&self) -> u64 {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .0
    }
}

/// How a shell ended.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitInfo {
    /// Exit code when the shell exited normally.
    pub code: Option<u32>,
    /// Signal description when it was killed by a signal.
    pub signal: Option<String>,
}

/// What a session reports to its sink, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEvent {
    Output(Vec<u8>),
    /// Delivered exactly once, last.
    Exit(ExitInfo),
}

/// What to start.
#[derive(Debug, Clone)]
pub struct SpawnSpec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    /// Added to (or overriding) the inherited environment.
    pub env: Vec<(OsString, OsString)>,
    /// Inherited variables the process does not get (see [`claude_session_vars`]).
    pub env_remove: Vec<OsString>,
    pub cols: u16,
    pub rows: u16,
}

impl SpawnSpec {
    /// The user's login shell as a login shell in `cwd`, with the terminal environment of REQ-TERM-02 / AC-M2-10.
    pub fn login_shell(shell: PathBuf, cwd: PathBuf, cols: u16, rows: u16) -> Self {
        SpawnSpec {
            program: shell,
            args: vec!["-l".into()],
            cwd,
            env: terminal_env(),
            env_remove: claude_session_vars(host::env_vars()),
            cols,
            rows,
        }
    }
}

/// Environment variables every terminal gets on top of the inherited environment.
pub fn terminal_env() -> Vec<(OsString, OsString)> {
    [
        ("TERM", "xterm-256color"),
        ("COLORTERM", "truecolor"),
        ("TERM_PROGRAM", "kodare"),
    ]
    .into_iter()
    .map(|(k, v)| (k.into(), v.into()))
    .collect()
}

/// Claude Code's session variables in `env`, when Kodare itself was started from inside a Claude Code session (a
/// session marker — `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION` or `CLAUDE_CODE_MESSAGING_TOKEN` — is set):
/// `CLAUDECODE`, every `CLAUDE_CODE_*`, the session's `CLAUDE_PID`, `CLAUDE_EFFORT`, `CLAUDE_AGENT_SDK_VERSION`,
/// `MCP_CONNECTION_NONBLOCKING`, `AI_AGENT`, `COREPACK_ENABLE_AUTO_PIN`, and `GIT_EDITOR` when it is `true` (the agent
/// disables editors; in a terminal `git commit` would then abort without asking). Terminals must not inherit them:
/// `claude` in a terminal would take itself for a child of that session (no transcript saving) and the session's
/// messaging token would leak into every terminal (D-025). Started normally (desktop entry, a plain shell) nothing is
/// removed, so a user's own `CLAUDE_CODE_*` configuration stays; the login shell re-reads the profile in either case.
pub fn claude_session_vars(env: impl IntoIterator<Item = (OsString, OsString)>) -> Vec<OsString> {
    const MARKERS: &[&str] = &[
        "CLAUDECODE",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_MESSAGING_TOKEN",
    ];
    const NAMES: &[&str] = &[
        "CLAUDECODE",
        "CLAUDE_PID",
        "CLAUDE_EFFORT",
        "CLAUDE_AGENT_SDK_VERSION",
        "MCP_CONNECTION_NONBLOCKING",
        "AI_AGENT",
        "COREPACK_ENABLE_AUTO_PIN",
    ];
    let env: Vec<(OsString, OsString)> = env.into_iter().collect();
    if !env.iter().any(|(k, _)| MARKERS.iter().any(|m| k == m)) {
        return Vec::new();
    }
    env.into_iter()
        .filter(|(k, v)| {
            let k = k.to_string_lossy();
            k.starts_with("CLAUDE_CODE_")
                || NAMES.contains(&k.as_ref())
                || (k == "GIT_EDITOR" && v == "true")
        })
        .map(|(k, _)| k)
        .collect()
}

/// The login shell from the passwd database (`getpwuid_r`; the host's from the Flatpak), else `$SHELL`, else
/// `/bin/sh`. A passwd shell that refuses logins (`nologin`, `false`) is skipped, since it would end every terminal at
/// once (F-T-M2-01-07).
pub fn passwd_shell() -> PathBuf {
    let usable = |p: &PathBuf| {
        !matches!(
            p.file_name().and_then(|n| n.to_str()),
            Some("nologin" | "false")
        )
    };
    // From the Flatpak: the host's passwd database and environment (the sandbox's passwd says `/bin/sh` for everyone,
    // T-PUB-07a).
    let entry = if host::sandboxed() {
        host::host_passwd_shell()
    } else {
        passwd_entry_shell()
    };
    entry
        .filter(usable)
        .or_else(|| {
            host::env_var("SHELL")
                .map(PathBuf::from)
                .filter(|p| !p.as_os_str().is_empty())
                .filter(usable)
        })
        .unwrap_or_else(|| PathBuf::from("/bin/sh"))
}

fn passwd_entry_shell() -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut buf = vec![0 as libc::c_char; 4096];
    loop {
        // SAFETY: getpwuid_r writes into `pwd` and `buf` (whose length we pass) and sets `result` to `&pwd` or null.
        // The strings in `pwd` point into `buf`, which outlives their use below.
        let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
        let mut result: *mut libc::passwd = std::ptr::null_mut();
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

/// Messages from the reader and the waiter to the forwarder, in one queue so the forwarder can block on it.
enum Msg {
    Chunk(Vec<u8>),
    Exit(ExitInfo),
}

/// A pipe whose read end becomes readable (and stays readable) once fired. Wakes `poll` in the reader and writer.
struct Wake {
    read: OwnedFd,
    write: OwnedFd,
}

impl Wake {
    fn new() -> AppResult<Wake> {
        let (read, write) = crate::platform::pipe::cloexec_pipe(true)
            .map_err(|e| AppError::Io(format!("could not create a pipe: {e}")))?;
        Ok(Wake { read, write })
    }

    fn fire(&self) {
        // SAFETY: writes one byte from a valid buffer to an owned descriptor; a full pipe (already fired) is fine.
        unsafe {
            libc::write(self.write.as_raw_fd(), [1u8].as_ptr().cast(), 1);
        }
    }
}

/// Duplicates `fd` (close-on-exec).
fn dup(fd: RawFd) -> AppResult<OwnedFd> {
    // SAFETY: F_DUPFD_CLOEXEC returns a new descriptor we own, or -1.
    let new = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if new < 0 {
        return Err(AppError::Io(format!(
            "could not duplicate the terminal descriptor: {}",
            std::io::Error::last_os_error()
        )));
    }
    Ok(unsafe { OwnedFd::from_raw_fd(new) })
}

/// Waits until `fd` has any of `events` or `wake` fired. Returns false when woken.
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

/// A PTY's master: one opened here (portable-pty), or the host's (a Flatpak terminal on the host's PTY, TASK-000124).
enum Master {
    Local(Box<dyn MasterPty + Send>),
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Host(OwnedFd),
}

impl Master {
    fn raw_fd(&self) -> Option<RawFd> {
        match self {
            Master::Local(m) => m.as_raw_fd(),
            Master::Host(fd) => Some(fd.as_raw_fd()),
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        match self {
            Master::Local(m) => m
                .resize(PtySize {
                    rows: rows.max(1),
                    cols: cols.max(1),
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| AppError::Io(format!("could not resize the terminal: {e}"))),
            #[cfg(target_os = "linux")]
            Master::Host(fd) => super::host_pty::resize(fd, rows, cols)
                .map_err(|e| AppError::Io(format!("could not resize the terminal: {e}"))),
            #[cfg(not(target_os = "linux"))]
            Master::Host(_) => Ok(()),
        }
    }

    /// The foreground process group as seen here (a host group: none).
    fn process_group_leader(&self) -> Option<i32> {
        match self {
            Master::Local(m) => m.process_group_leader(),
            Master::Host(_) => None,
        }
    }
}

/// A started terminal program: its PTY's master, the child here that is waited for, the program's pid where it runs
/// (on the host: 0 when unknown) and, on the host, the child's pid here.
struct Started {
    master: Master,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    pid: i32,
    local: Option<i32>,
}

/// The program on the host's PTY (TASK-000124): None when the host cannot open one.
#[cfg(target_os = "linux")]
fn on_host_pty(spec: &SpawnSpec, env: &[(OsString, Option<OsString>)]) -> Option<Started> {
    let h = super::host_pty::spawn(
        spec.program.as_os_str(),
        &spec.args,
        &spec.cwd,
        env.to_vec(),
        spec.rows,
        spec.cols,
    )?;
    let local = i32::try_from(h.child.id()).ok();
    Some(Started {
        master: Master::Host(h.master),
        child: Box::new(h.child),
        pid: h.pid,
        local,
    })
}

#[cfg(not(target_os = "linux"))]
fn on_host_pty(_: &SpawnSpec, _: &[(OsString, Option<OsString>)]) -> Option<Started> {
    None
}

/// The program on a PTY opened here: natively the program itself; on the host (`on_host`) `flatpak-spawn` with the
/// slave as its stdin/stdout/stderr, the host pid reported through a pid file.
fn spawn_on_local_pty(
    spec: &SpawnSpec,
    env: Vec<(OsString, Option<OsString>)>,
    on_host: bool,
) -> AppResult<Started> {
    let pty = native_pty_system()
        .openpty(PtySize {
            rows: spec.rows.max(1),
            cols: spec.cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::Io(format!("could not open a terminal: {e}")))?;
    let pid_file = on_host
        .then(|| host::pid_file(crate::platform::runtime_dir().as_deref()))
        .flatten();
    let launch = host::terminal_launch(
        spec.program.as_os_str(),
        &spec.args,
        Some(&spec.cwd),
        env,
        pid_file.as_deref(),
    );
    // In a scope of its own when Kodare runs in a snap's (TASK-000128): snapd would count it as the snap running.
    let launch = snap_scope::terminal(launch);
    let mut cmd = CommandBuilder::new(&launch.program);
    cmd.args(&launch.args);
    if let Some(cwd) = &launch.cwd {
        cmd.cwd(cwd);
    }
    for (k, v) in &launch.env {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        }
    }
    // The host's session helper makes the terminal the host process's controlling terminal; a session here that
    // already holds it would make that fail (flatpak/flatpak#3285, #3697).
    cmd.set_controlling_tty(!on_host);
    let mut child = pty
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::Io(format!("could not start {}: {e}", spec.program.display())))?;
    // The parent's copy of the slave must be closed, or the master never reports hang-up.
    drop(pty.slave);
    let Some(local_pid) = child.process_id().and_then(|p| i32::try_from(p).ok()) else {
        // Never leave an unreachable, unreaped shell behind (F-M2-Q-04).
        let _ = child.kill();
        let _ = child.wait();
        return Err(AppError::Io("the shell has no process id".into()));
    };
    // On the host: the pid the host process reported (0: unknown, then nothing is asked about it). Here: the child
    // has called setsid + TIOCSCTTY before exec, and spawn returns after exec.
    let (pid, local) = if on_host {
        let pid = pid_file
            .as_deref()
            .and_then(|f| host::read_pid_file(f, HOST_PID_WAIT))
            .unwrap_or(0);
        (pid, Some(local_pid))
    } else {
        (local_pid, None)
    };
    Ok(Started {
        master: Master::Local(pty.master),
        child,
        pid,
        local,
    })
}

/// A running shell on a PTY.
pub struct Session {
    /// Output pacing (None: unpaced, tests); closed when the session is killed.
    flow: Option<Arc<FlowControl>>,
    master: Mutex<Master>,
    input: SyncSender<Vec<u8>>,
    wake: Arc<Wake>,
    pid: i32,
    /// On the host (Flatpak): `flatpak-spawn`'s pid here, the child that is waited for.
    local: Option<i32>,
    /// `tty_nr` of the PTY (from `/proc/<pid>/stat`); identifies the processes that belong to this terminal.
    tty: i32,
    exited: Arc<AtomicBool>,
    killed: AtomicBool,
}

impl Session {
    /// Starts `spec` and streams its output to `sink` (called from the forwarder thread, in order).
    pub fn spawn(
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<Session> {
        Self::spawn_with_flow(spec, sink, None)
    }

    /// Like [`Session::spawn`], with output paced by `flow` (the frontend acknowledges what it has written).
    pub fn spawn_with_flow(
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
        flow: Option<Arc<FlowControl>>,
    ) -> AppResult<Session> {
        // Without the AppImage's additions (T-INV-12, PLAT-03); `spec.env` may still set them (the `PATH` it sets is
        // built from the scrubbed one, `child_env::var_os`).
        let mut env = crate::child_env::current();
        env.extend(spec.env_remove.iter().map(|k| (k.clone(), None)));
        // Never into a terminal (F-M11-S-01; also removed from Kodare's environment at start).
        env.push((crate::secrets::ENV_TOKEN.into(), None));
        // An inherited terminal id (Kodare started from another Kodare's terminal) would send this terminal's hooks
        // to that terminal's state; only the id `spec.env` sets for a hooked Claude terminal reaches it (T-HOOK-02).
        env.push((crate::claude_hooks::PTY_ID_ENV.into(), None));
        env.extend(spec.env.iter().map(|(k, v)| (k.clone(), Some(v.clone()))));
        // Here, or on the host from the Flatpak (T-PUB-07a): the one place that decides. On the host the PTY is the
        // host's when the host can open one (TASK-000124), else the sandbox's.
        let on_host = host::sandboxed();
        let wake = Arc::new(Wake::new()?);
        let hosted = if on_host {
            on_host_pty(&spec, &env)
        } else {
            None
        };
        let Started {
            master,
            mut child,
            pid,
            local,
        } = match hosted {
            Some(started) => started,
            None => spawn_on_local_pty(&spec, env, on_host)?,
        };
        let fds = master
            .raw_fd()
            .ok_or_else(|| AppError::Io("the terminal has no descriptor".into()));
        let fds = fds.and_then(|fd| Ok((fd, dup(fd)?, dup(fd)?)));
        let (master_fd, read_fd, write_fd) = match fds {
            Ok(fds) => fds,
            Err(e) => {
                // Never leave an unreachable, unreaped shell behind (F-M2-Q-04).
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        };
        // O_NONBLOCK applies to the shared open file description (all duplicates): reads and writes then never block
        // in the kernel; the threads wait in poll instead.
        // SAFETY: fcntl on a valid descriptor.
        unsafe {
            let flags = libc::fcntl(master_fd, libc::F_GETFL);
            libc::fcntl(master_fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
        let tty = if pid > 0 {
            process::session_tty(pid).map(|f| f.tty).unwrap_or(0)
        } else {
            0
        };

        let (tx, rx) = mpsc::sync_channel::<Msg>(QUEUE_CHUNKS);
        let exit_tx = tx.clone();
        let (input_tx, input_rx) = mpsc::sync_channel::<Vec<u8>>(INPUT_QUEUE);
        let exited = Arc::new(AtomicBool::new(false));

        let w = wake.clone();
        spawn_named("kodare-pty-reader", move || read_loop(read_fd, tx, &w))?;
        let w = wake.clone();
        spawn_named("kodare-pty-writer", move || {
            write_loop(write_fd, input_rx, &w)
        })?;
        let exited_flag = exited.clone();
        let waiter_flow = flow.clone();
        let forward_flow = flow.clone();
        spawn_named("kodare-pty-waiter", move || {
            let info = match child.wait() {
                Ok(status) => match status.signal() {
                    Some(sig) => ExitInfo {
                        code: None,
                        signal: Some(sig.to_string()),
                    },
                    None => ExitInfo {
                        code: Some(status.exit_code()),
                        signal: None,
                    },
                },
                Err(e) => ExitInfo {
                    code: None,
                    signal: Some(format!("wait failed: {e}")),
                },
            };
            exited_flag.store(true, Ordering::SeqCst);
            if let Some(f) = &waiter_flow {
                f.close();
            }
            let _ = exit_tx.send(Msg::Exit(info));
        })?;
        let w = wake.clone();
        spawn_named("kodare-pty-forwarder", move || {
            forward_loop(rx, sink, forward_flow.as_deref());
            // Output is over (or abandoned after the exit drain): let the reader and writer go.
            w.fire();
        })?;

        Ok(Session {
            flow,
            master: Mutex::new(master),
            input: input_tx,
            wake,
            pid,
            local,
            tty,
            exited,
            killed: AtomicBool::new(false),
        })
    }

    /// The shell's process id (also its process group and session id) where it runs: on the host from the Flatpak,
    /// where 0 means it is not known.
    pub fn pid(&self) -> i32 {
        self.pid
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// Queues input for the shell. Never blocks: when the terminal has not accepted earlier input for a while
    /// (a program that does not read it), the input is refused with an error.
    pub fn write(&self, bytes: &[u8]) -> AppResult<()> {
        match self.input.try_send(bytes.to_vec()) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err(AppError::Unavailable(
                "the terminal is not accepting input at the moment".into(),
            )),
            Err(TrySendError::Disconnected(_)) => {
                Err(AppError::Unavailable("the terminal is closed".into()))
            }
        }
    }

    /// Sets the terminal size (the kernel sends SIGWINCH to the foreground process group).
    pub fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        self.master
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .resize(cols, rows)
    }

    /// The process group in the foreground of the terminal, while the shell runs.
    pub fn foreground_group(&self) -> Option<i32> {
        if self.has_exited() {
            return None;
        }
        if self.local.is_some() {
            // On the host: the shell's `tpgid`, asked of the host (the master's answer is 0 for a host group).
            return (self.pid > 0)
                .then(|| process::foreground_group(self.pid))
                .flatten();
        }
        self.master
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .process_group_leader()
    }

    /// Whether a program other than the shell runs in the foreground (REQ-PRJ-06/07).
    pub fn busy(&self) -> bool {
        self.foreground_group().is_some_and(|pg| pg != self.pid)
    }

    /// Processes that belong to this terminal: session id = the shell's pid and controlling terminal = this PTY.
    pub fn members(&self) -> Vec<i32> {
        terminal_members(self.pid, self.tty)
    }

    /// Terminates the shell and every process of its terminal: SIGHUP now, SIGKILL after [`KILL_GRACE`] for anything
    /// still alive. Returns immediately; the final signal is sent from a background thread.
    pub fn kill(&self) {
        let plan = self.kill_plan();
        plan.hangup();
        let _ = thread::Builder::new()
            .name("kodare-pty-kill".into())
            .spawn(move || {
                thread::sleep(KILL_GRACE);
                plan.finish();
            });
    }

    /// Records the terminal's processes now (while they still have the PTY as controlling terminal — it is detached
    /// from the session when the shell exits) and marks the session as killed, so `Drop` does not signal again.
    pub fn kill_plan(&self) -> KillPlan {
        self.killed.store(true, Ordering::SeqCst);
        // A forwarder waiting for the frontend must not hold the I/O threads after a kill.
        if let Some(f) = &self.flow {
            f.close();
        }
        let mut pids = self.members();
        // The shell itself is always signalled while it is not reaped, also when its terminal could not be identified
        // in /proc (tty 0 matches no members, F-M2-Q-03) — when its pid is known.
        if self.pid > 0 && !pids.contains(&self.pid) {
            pids.push(self.pid);
        }
        KillPlan {
            sid: self.pid,
            pids,
            local: self.local,
            shell_exited: self.exited.clone(),
        }
    }
}

/// The processes of one terminal, recorded when a kill starts.
pub struct KillPlan {
    sid: i32,
    pids: Vec<i32>,
    /// On the host (Flatpak): `flatpak-spawn` here, signalled too while it is not reaped (it forwards SIGHUP; when it
    /// is killed the session helper sends SIGINT to the host group).
    local: Option<i32>,
    shell_exited: Arc<AtomicBool>,
}

impl KillPlan {
    /// Recorded processes that may still be signalled: still in the session (a reused pid cannot join it, since only
    /// its members can fork into it), and the shell's own pid only while the shell has not been reaped.
    pub fn remaining(&self) -> Vec<i32> {
        let exited = self.shell_exited.load(Ordering::SeqCst);
        self.pids
            .iter()
            .copied()
            .filter(|&pid| pid > 0 && (pid != self.sid || !exited))
            .filter(|&pid| {
                process::session_tty(pid).is_some_and(|f| f.session == self.sid && !f.zombie)
            })
            .collect()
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
        if let Some(local) = self
            .local
            .filter(|_| !self.shell_exited.load(Ordering::SeqCst))
        {
            // SAFETY: plain kill(2) of our own child, not reaped yet.
            unsafe {
                libc::kill(local, sig);
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if !self.killed.load(Ordering::SeqCst) && !self.has_exited() {
            self.kill();
        }
        self.wake.fire();
    }
}

fn spawn_named(name: &str, f: impl FnOnce() + Send + 'static) -> AppResult<()> {
    thread::Builder::new()
        .name(name.into())
        .spawn(f)
        .map(|_| ())
        .map_err(|e| AppError::Io(format!("could not start a terminal thread: {e}")))
}

fn read_loop(fd: OwnedFd, out: SyncSender<Msg>, wake: &Wake) {
    let raw = fd.as_raw_fd();
    let mut buf = vec![0u8; BATCH_BYTES];
    loop {
        if !wait_for(raw, libc::POLLIN, wake.read.as_raw_fd()) {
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
                    if !wait_for(raw, libc::POLLOUT, wake.read.as_raw_fd()) {
                        return;
                    }
                }
                _ => return,
            }
        }
    }
}

/// Batches output and delivers it in order; delivers the exit last, once. Ends when the queue disconnects (reader
/// at EOF and waiter done) or [`EXIT_DRAIN`] after the exit.
fn forward_loop(rx: Receiver<Msg>, sink: impl Fn(SessionEvent), flow: Option<&FlowControl>) {
    let send = |batch: Vec<u8>| {
        if let Some(f) = flow {
            f.wait_for_room();
            f.sent(batch.len());
        }
        sink(SessionEvent::Output(batch));
    };
    let mut batch: Vec<u8> = Vec::new();
    let mut batch_started = Instant::now();
    let mut exit: Option<(ExitInfo, Instant)> = None;

    loop {
        if exit
            .as_ref()
            .is_some_and(|(_, at)| at.elapsed() >= EXIT_DRAIN)
        {
            break;
        }
        let deadline = match (&exit, batch.is_empty()) {
            (Some((_, at)), true) => Some(*at + EXIT_DRAIN),
            (Some((_, at)), false) => Some((*at + EXIT_DRAIN).min(batch_started + BATCH_WINDOW)),
            (None, false) => Some(batch_started + BATCH_WINDOW),
            (None, true) => None,
        };
        let msg = match deadline {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(d) => rx.recv_timeout(d.saturating_duration_since(Instant::now())),
        };
        match msg {
            Ok(Msg::Chunk(chunk)) => {
                if batch.is_empty() {
                    batch_started = Instant::now();
                }
                batch.extend_from_slice(&chunk);
                if batch.len() >= BATCH_BYTES {
                    send(std::mem::take(&mut batch));
                }
            }
            Ok(Msg::Exit(info)) => exit = Some((info, Instant::now())),
            Err(RecvTimeoutError::Timeout) => {
                if !batch.is_empty() && batch_started.elapsed() >= BATCH_WINDOW {
                    send(std::mem::take(&mut batch));
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    if !batch.is_empty() {
        send(batch);
    }
    if let Some((info, _)) = exit {
        sink(SessionEvent::Exit(info));
    }
}

/// Processes with session id `sid` and controlling terminal `tty`. A `tty` of 0 (unknown) matches nothing, so an
/// unidentified terminal is never signalled by scanning.
pub fn terminal_members(sid: i32, tty: i32) -> Vec<i32> {
    if tty == 0 || sid <= 0 {
        return Vec::new();
    }
    process::members(sid, Some(tty))
}

/// Process ids whose session id is `sid`, whatever their terminal (tests and diagnostics).
pub fn session_members(sid: i32) -> Vec<i32> {
    process::members(sid, None)
}
