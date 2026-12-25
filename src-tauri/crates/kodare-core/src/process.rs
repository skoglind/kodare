//! The only place that starts a program outside a terminal (`tests/rust-layers.test.ts` holds it).
//! For all of them: an argument vector and no shell, a program from an absolute `PATH` entry and
//! never from the working folder, the environment of [`crate::child_env`], a process group of its
//! own that is ended at the timeout, and capped output ([`pipe_through`] excepted).

use std::ffi::{OsStr, OsString};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::child_env;
use crate::platform::os::{spawn_grouped, spawn_in_session, Group};
use crate::sync::lock;

pub struct Spec<'a> {
    pub program: &'a OsStr,
    pub args: Vec<&'a OsStr>,
    /// Empty: this process's own.
    pub cwd: &'a Path,
    pub env: Vec<(&'a str, &'a OsStr)>,
    /// Exact names, or prefixes ending in `*` (`GIT_*`).
    pub env_remove: Vec<&'a str>,
    pub timeout: Duration,
    /// More fails the run with [`ProcError::OutputTooLarge`].
    pub max_stdout: usize,
    /// Bytes of data, so that a program reading an untrusted folder (Git with a ref that links to
    /// `/dev/zero`) fails instead of using up the machine's memory. Linux only (`RLIMIT_DATA`;
    /// mapped files do not count): macOS does not enforce it, and Windows has no counterpart
    /// without a job object per run.
    pub memory_limit: Option<u64>,
}

impl<'a> Spec<'a> {
    /// No memory limit.
    pub fn new(
        program: &'a (impl AsRef<OsStr> + ?Sized),
        args: Vec<&'a OsStr>,
        cwd: &'a Path,
        timeout: Duration,
        max_stdout: usize,
    ) -> Self {
        Spec {
            program: program.as_ref(),
            args,
            cwd,
            env: vec![],
            env_remove: vec![],
            timeout,
            max_stdout,
            memory_limit: None,
        }
    }
}

/// `options`, `--`, then `data`: whatever `data` begins with, the program takes it for no option.
pub fn args<'a>(options: &[&'a str], data: &[&'a OsStr]) -> Vec<&'a OsStr> {
    let options = options.iter().copied().chain(["--"]).map(OsStr::new);
    options.chain(data.iter().copied()).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Output {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// None: ended by a signal.
    pub code: Option<i32>,
}

impl Output {
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }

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

/// Absolute entries only: a relative one would be looked up in the program's working directory,
/// which may be the project, and could run a program it brings.
pub fn find_in(path: &OsStr, name: &str) -> Option<PathBuf> {
    find_file_in(path, &[&format!("{name}{}", std::env::consts::EXE_SUFFIX)])
}

/// The first of `names`, folder by folder.
pub fn find_file_in(path: &OsStr, names: &[&str]) -> Option<PathBuf> {
    find_files_in(path, names).next()
}

/// All of them, in that order.
pub fn find_files_in<'a>(
    path: &'a OsStr,
    names: &'a [&'a str],
) -> impl Iterator<Item = PathBuf> + 'a {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .flat_map(move |dir| names.iter().map(move |n| dir.join(n)))
        .filter(|p| is_executable(p))
}

/// `;` between them, quotes around one dropped; only the absolute ones, as for [`find_in`].
pub fn windows_path_dirs(path: Option<OsString>) -> Vec<PathBuf> {
    let path = path.unwrap_or_default();
    path.to_string_lossy()
        .split(';')
        .map(|d| PathBuf::from(d.trim().trim_matches('"')))
        .filter(|d| d.is_absolute())
        .collect()
}

/// In the `PATH` a child gets, so not a program inside the AppImage.
pub fn find_on_path(name: &str) -> Option<PathBuf> {
    find_in(&child_env::var_os("PATH")?, name)
}

/// Windows has no execute bit: there the extension must be in `PATHEXT`.
pub fn is_executable(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && may_run(path, &m))
}

#[cfg(unix)]
fn may_run(_path: &Path, meta: &std::fs::Metadata) -> bool {
    std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0
}

#[cfg(windows)]
fn may_run(path: &Path, _meta: &std::fs::Metadata) -> bool {
    let pathext = std::env::var("PATHEXT")
        .ok()
        .filter(|v| !v.trim().is_empty());
    has_executable_extension(path, pathext.as_deref().unwrap_or(".COM;.EXE;.BAT;.CMD"))
}

/// `pathext`: `.EXE;.CMD`, compared without case.
#[cfg_attr(not(windows), allow(dead_code))]
fn has_executable_extension(path: &Path, pathext: &str) -> bool {
    let Some(ext) = path.extension().and_then(OsStr::to_str) else {
        return false;
    };
    pathext
        .split(';')
        .filter_map(|e| e.trim().strip_prefix('.'))
        .any(|e| e.eq_ignore_ascii_case(ext))
}

pub const STDERR_KEPT: usize = 16 * 1024;

/// A non-zero exit is not an error here: see [`Output::code`].
pub fn run(spec: &Spec<'_>) -> Result<Output, ProcError> {
    let name = name_of(spec);
    let (mut child, group) = start(spec, [Stdio::null(), Stdio::piped(), Stdio::piped()], false)?;
    let deadline = Instant::now() + spec.timeout;

    let too_large = Arc::new(AtomicBool::new(false));
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let cap = spec.max_stdout;
    let flag = Arc::clone(&too_large);
    // Shared buffers: what the readers have is there even if they do not finish.
    let out_buf: Shared = Arc::default();
    let err_buf: Shared = Arc::default();
    let (out_tx, out_rx) = mpsc::channel::<()>();
    let (err_tx, err_rx) = mpsc::channel::<()>();
    let out_kept = Arc::clone(&out_buf);
    let kill_from_reader = group.clone();
    std::thread::spawn(move || {
        read_capped(stdout, cap, &out_kept, &|| {
            flag.store(true, Ordering::SeqCst);
            kill_from_reader.kill();
        });
        let _ = out_tx.send(());
    });
    let err_kept = Arc::clone(&err_buf);
    std::thread::spawn(move || {
        read_capped(stderr, STDERR_KEPT, &err_kept, &|| {});
        let _ = err_tx.send(());
    });

    let waited = wait(&mut child, &group, deadline);
    // A grandchild holding the pipes open would keep the readers going, so a straggler is killed
    // after a normal exit too.
    group.kill();
    // Then what the readers have is used without them.
    let grace = Instant::now() + GRACE;
    let left = || grace.saturating_duration_since(Instant::now());
    let _ = out_rx.recv_timeout(left());
    let _ = err_rx.recv_timeout(left());
    let take = |b: &Shared| std::mem::take(&mut *lock(b));
    let stdout = take(&out_buf);
    let stderr = take(&err_buf);
    let (status, timed_out) = waited.map_err(|e| ProcError::Io(name.clone(), e.to_string()))?;
    if timed_out {
        return Err(ProcError::Timeout(name, spec.timeout.as_secs()));
    }
    if too_large.load(Ordering::SeqCst) {
        return Err(ProcError::OutputTooLarge(name));
    }
    Ok(Output {
        stdout,
        stderr,
        code: status.code(),
    })
}

/// Not waited for here: a thread does, and ends it at its timeout. Its output is dropped.
pub fn start_detached(spec: &Spec<'_>) -> Result<(), ProcError> {
    let null = [Stdio::null(), Stdio::null(), Stdio::null()];
    let (mut child, group) = start(spec, null, false)?;
    let deadline = Instant::now() + spec.timeout;
    std::thread::spawn(move || wait(&mut child, &group, deadline));
    Ok(())
}

/// A program that outlives this one: with a session of its own, no terminal and no output, in `/`, and nothing of this
/// process's open. `vars`: besides this process's own.
#[cfg(unix)]
pub fn start_apart(program: &Path, args: &[&OsStr], vars: &[(&OsStr, &OsStr)]) -> io::Result<()> {
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (name, value) in child_env::current() {
        match value {
            Some(value) => cmd.env(name, value),
            None => cmd.env_remove(name),
        };
    }
    cmd.envs(vars.iter().copied());
    // SAFETY: both calls are async-signal-safe.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            close_the_rest_at_exec();
            Ok(())
        });
    }
    let mut child = cmd.spawn()?;
    // Only so that nothing is left of it when it ends before this one.
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// A program beside this one that ends when its stdin does: also when this process is killed, as the kernel then closes the
/// pipe. Ended when dropped.
pub struct Companion {
    child: Arc<std::sync::Mutex<Child>>,
    group: Group,
    stdin: std::sync::Mutex<Option<std::process::ChildStdin>>,
}

/// How long it gets to end by itself.
const ENDS_WITHIN: Duration = Duration::from_millis(500);

impl Companion {
    /// With a session of its own, so that a shell among `args` finds no terminal to take, and its stderr dropped. `env`:
    /// changes to this process's own, in order. Its stdout is to be read to the end.
    pub fn start(
        program: &Path,
        args: &[OsString],
        cwd: &Path,
        env: Vec<(OsString, Option<OsString>)>,
    ) -> io::Result<(Self, std::process::ChildStdout)> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (name, value) in env {
            match value {
                Some(value) => cmd.env(name, value),
                None => cmd.env_remove(name),
            };
        }
        let (mut child, group) = spawn_in_session(&mut cmd)?;
        let stdin = std::sync::Mutex::new(child.stdin.take());
        let stdout = child.stdout.take().expect("stdout is piped");
        let child = Arc::new(std::sync::Mutex::new(child));
        Ok((
            Companion {
                child,
                group,
                stdin,
            },
            stdout,
        ))
    }

    pub fn pid(&self) -> u32 {
        lock(&self.child).id()
    }

    pub fn has_ended(&self) -> bool {
        !matches!(lock(&self.child).try_wait(), Ok(None))
    }

    /// Asks it to end, and ends it where it has not after a while. Returns at once.
    pub fn end(&self) {
        let Some(stdin) = lock(&self.stdin).take() else {
            return;
        };
        drop(stdin);
        let (child, group) = (Arc::clone(&self.child), self.group.clone());
        std::thread::spawn(move || {
            let deadline = Instant::now() + ENDS_WITHIN;
            while Instant::now() < deadline && matches!(lock(&child).try_wait(), Ok(None)) {
                std::thread::sleep(Duration::from_millis(10));
            }
            kill_unless_ended(&child, &group);
        });
    }

    /// With what is left of its group. Harmless when it has ended.
    pub fn kill(&self) {
        kill_unless_ended(&self.child, &self.group);
    }
}

fn kill_unless_ended(child: &std::sync::Mutex<Child>, group: &Group) {
    let mut child = lock(child);
    // One that is not reaped still has its number.
    if matches!(child.try_wait(), Ok(None)) {
        group.kill();
        let _ = child.wait();
    }
}

impl Drop for Companion {
    fn drop(&mut self) {
        self.end();
    }
}

/// Everything but stdin, stdout and stderr, also what a library opened without the flag.
///
/// # Safety
/// Async-signal-safe: for between fork and exec.
#[cfg(unix)]
pub unsafe fn close_the_rest_at_exec() {
    // Before Linux 5.11 the call fails, one by one then.
    #[cfg(target_os = "linux")]
    {
        const CLOSE_RANGE_CLOEXEC: u32 = 4;
        // SAFETY: only marks this process's own descriptors; no memory is handed over.
        let marked =
            unsafe { libc::syscall(libc::SYS_close_range, 3, u32::MAX, CLOSE_RANGE_CLOEXEC) };
        if marked == 0 {
            return;
        }
    }
    for fd in 3..1024 {
        // SAFETY: as above; a number that is no descriptor is refused.
        unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
}

/// A filter: `input`, then the rest of `stdin`, on its stdin; all of its stdout to `out` as it
/// comes; its stderr is this process's. On Linux it ends with the calling thread. None: ended by a
/// signal or at the timeout.
pub fn pipe_through(
    spec: &Spec<'_>,
    input: &[u8],
    mut stdin: impl Read + Send + 'static,
    out: &mut impl Write,
) -> Result<Option<i32>, ProcError> {
    let stdio = [Stdio::piped(), Stdio::piped(), Stdio::inherit()];
    let (mut child, group) = start(spec, stdio, true)?;
    let mut deadline = Instant::now() + spec.timeout;
    // On its own thread, so a command that writes before it reads cannot deadlock against us. Not
    // waited for: it may still be copying a stdin the command never read.
    let (mut to_child, input) = (child.stdin.take().expect("stdin is piped"), input.to_vec());
    std::thread::spawn(move || {
        let _ = to_child.write_all(&input);
        let _ = io::copy(&mut stdin, &mut to_child);
    });
    // On another, so a process that left the group and holds the pipe cannot hold the call open.
    let mut from_child = child.stdout.take().expect("stdout is piped");
    let (tx, chunks) = mpsc::sync_channel::<Vec<u8>>(4);
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match from_child.read(&mut buf) {
                Ok(n @ 1..) if tx.send(buf[..n].to_vec()).is_ok() => {}
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                _ => break,
            }
        }
    });
    let mut ended = false;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            if ended {
                break;
            }
            // What it wrote before is still passed on.
            group.kill();
            ended = true;
            deadline = Instant::now() + GRACE;
            continue;
        }
        match chunks.recv_timeout(left) {
            Ok(chunk) if out.write_all(&chunk).is_ok() => {}
            Err(RecvTimeoutError::Timeout) => {}
            Ok(_) | Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    drop(chunks);
    let waited = wait(&mut child, &group, deadline);
    Ok(waited.ok().and_then(|(status, _)| status.code()))
}

/// How long the output of an ended program is waited for: a process that left the group (`setsid`)
/// may still hold the pipes.
const GRACE: Duration = Duration::from_secs(1);

fn name_of(spec: &Spec<'_>) -> String {
    let name = Path::new(spec.program).file_name();
    name.unwrap_or(spec.program).to_string_lossy().into_owned()
}

/// `with_parent`: the kernel ends it when the calling thread ends (Linux).
fn start(
    spec: &Spec<'_>,
    [stdin, stdout, stderr]: [Stdio; 3],
    with_parent: bool,
) -> Result<(Child, Group), ProcError> {
    let name = name_of(spec);
    let program = match Path::new(spec.program) {
        p if p.is_absolute() => Some(p.to_path_buf()),
        // A name alone; one with a folder in it would be looked up in a working folder.
        p if p.file_name() == Some(spec.program) => spec.program.to_str().and_then(find_on_path),
        _ => None,
    };
    let mut command = Command::new(program.ok_or_else(|| ProcError::NotFound(name.clone()))?);
    command
        .args(&spec.args)
        .stdin(stdin)
        .stdout(stdout)
        .stderr(stderr);
    if !spec.cwd.as_os_str().is_empty() {
        command.current_dir(spec.cwd);
    }
    for (key, value) in child_env::current() {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy();
        if spec.env_remove.iter().any(|r| match r.strip_suffix('*') {
            Some(prefix) => name.starts_with(prefix),
            None => name == *r,
        }) {
            command.env_remove(&key);
        }
    }
    command.envs(spec.env.iter().copied());
    #[cfg(target_os = "linux")]
    if spec.memory_limit.is_some() || with_parent {
        let limit = spec.memory_limit.map(|limit| libc::rlimit {
            rlim_cur: limit as libc::rlim_t,
            rlim_max: limit as libc::rlim_t,
        });
        // SAFETY: only `setrlimit` and `prctl` run between fork and exec (async-signal-safe, no allocation). A failure
        // of either is ignored: they are protections, not requirements.
        unsafe {
            std::os::unix::process::CommandExt::pre_exec(&mut command, move || {
                if let Some(limit) = &limit {
                    libc::setrlimit(libc::RLIMIT_DATA, limit);
                }
                if with_parent {
                    libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = with_parent;
    spawn_grouped(&mut command).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => ProcError::NotFound(name),
        _ => ProcError::Io(name, e.to_string()),
    })
}

/// Its status, and whether it was ended at `deadline`.
fn wait(child: &mut Child, group: &Group, deadline: Instant) -> io::Result<(ExitStatus, bool)> {
    // Most programs here end within milliseconds.
    let mut pause = Duration::from_micros(200);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok((status, false)),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(pause),
            Ok(None) => {
                group.kill();
                return child.wait().map(|status| (status, true));
            }
            Err(e) => {
                group.kill();
                let _ = child.wait();
                return Err(e);
            }
        }
        pause = (pause * 2).min(Duration::from_millis(5));
    }
}

type Shared = Arc<std::sync::Mutex<Vec<u8>>>;

/// `on_overflow` runs once when there is more than `cap`; the rest is read and dropped until the
/// caller's kill ends the pipe.
fn read_capped(mut pipe: impl Read, cap: usize, kept: &Shared, on_overflow: &dyn Fn()) {
    let mut overflowed = false;
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut kept = lock(kept);
        let room = cap.saturating_sub(kept.len());
        kept.extend_from_slice(&buf[..n.min(room)]);
        if n > room && !overflowed {
            overflowed = true;
            drop(kept);
            on_overflow();
        }
    }
}
