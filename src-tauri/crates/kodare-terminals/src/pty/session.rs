//! One interactive shell on a real PTY: what every OS has in common. How the terminal is read, written and killed,
//! and whose processes are in it, is in `session_unix.rs` and `session_windows.rs`.
//!
//! portable-pty opens the PTY and starts the shell. Threads per session:
//! - **reader** (back end): into a *bounded* queue, so when the consumer is slow the program blocks and output is
//!   never buffered without bound;
//! - **writer** (back end): so that `write` never blocks the caller;
//! - **forwarder**: batches output for [`Output`], in order, and gives [`SessionEvent::Exit`] once, last, at the
//!   latest [`EXIT_DRAIN`] after the shell exited, also when a left-over job keeps writing;
//! - **waiter**: the shell is always reaped.

use kodare_core::agent::AgentId;
use kodare_core::sync::lock;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};

use super::output::{self, Output};
use crate::error::{AppError, AppResult};
use crate::platform::terminal_scope::{Group, Scope};

#[cfg_attr(unix, path = "session_unix.rs")]
#[cfg_attr(windows, path = "session_windows.rs")]
mod imp;
#[cfg(target_os = "linux")]
#[path = "session_scoped.rs"]
mod scoped;

pub(super) use imp::{end_group, in_foreground};
pub use imp::{passwd_shell, KillPlan};
#[cfg(unix)]
pub use imp::{session_members, terminal_members};

/// The most in one delivery.
pub const BATCH_BYTES: usize = 64 * 1024;
/// How long a partial batch waits for more.
pub const BATCH_WINDOW: Duration = Duration::from_millis(8);
/// Chunks the reader may queue before it blocks (about 1 MiB).
const QUEUE_CHUNKS: usize = 16;
/// Input writes that may wait for the terminal before `write` reports it as not accepting input.
const INPUT_QUEUE: usize = 256;
/// After the shell exits, how long output that still arrives is delivered: a left-over job may hold the PTY open.
pub const EXIT_DRAIN: Duration = Duration::from_millis(200);
/// Between SIGHUP and SIGKILL.
pub const KILL_GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitInfo {
    pub code: Option<u32>,
    pub signal: Option<String>,
}

/// In order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEvent {
    Output(Vec<u8>),
    /// The screen as it is, for a page that did not see it: `bytes` in a terminal of this size (0: as the page's is).
    Screen {
        columns: usize,
        rows: usize,
        bytes: Vec<u8>,
    },
    /// Delivered exactly once, last.
    Exit(ExitInfo),
}

#[derive(Debug, Clone)]
pub struct SpawnSpec {
    /// The one that is looked for in the terminal.
    pub agent: AgentId,
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    /// Added to (or overriding) the inherited environment.
    pub env: Vec<(OsString, OsString)>,
    /// Inherited variables the process does not get (see [`never_in_a_terminal`]).
    pub env_remove: Vec<OsString>,
    pub cols: u16,
    pub rows: u16,
}

impl SpawnSpec {
    /// The user's login shell in `cwd`, with [`terminal_env`].
    pub fn login_shell(shell: PathBuf, cwd: PathBuf, cols: u16, rows: u16) -> Self {
        SpawnSpec {
            agent: AgentId::default(),
            args: imp::login_args(&shell),
            program: shell,
            cwd,
            env: terminal_env(),
            env_remove: never_in_a_terminal(std::env::vars_os()),
            cols,
            rows,
        }
    }
}

/// What every terminal gets on top of the inherited environment.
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

/// Reach no terminal: the token (also removed from Kodare's environment at start), and the name of another Kodare's
/// terminal, which would send this one's hooks to that one's state.
const NEVER: [&str; 3] = [
    kodare_core::child_env::JIRA_TOKEN,
    crate::claude_hooks::PTY_ID_ENV,
    crate::claude_hooks::HOOK_ENV,
];

/// The names in `env` that no terminal gets.
pub fn never_in_a_terminal(env: impl IntoIterator<Item = (OsString, OsString)>) -> Vec<OsString> {
    let env: Vec<_> = env.into_iter().collect();
    let mut names: Vec<OsString> = env
        .iter()
        .map(|(name, _)| name.clone())
        .filter(|name| NEVER.iter().any(|n| *name == **n))
        .collect();
    names.extend(claude_session_vars(env));
    names
}

/// Claude Code's session variables in `env`, when Kodare itself was started from inside a Claude Code session. A
/// terminal must not inherit them: `claude` there would take itself for a child of that session and save no
/// transcript, and the session's messaging token would leak. `GIT_EDITOR=true` goes too, as `git commit` would abort
/// without asking. Started normally nothing is removed, so the user's own `CLAUDE_CODE_*` stay.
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

/// In one queue, so that the forwarder can block on it.
enum Msg {
    Chunk(Vec<u8>),
    Exit(ExitInfo),
}

type Child = Box<dyn portable_pty::Child + Send + Sync>;
type Master = Box<dyn MasterPty + Send>;
/// Changes to the inherited environment (Some: set, None: remove), in order.
pub type EnvChanges = Vec<(OsString, Option<OsString>)>;

/// What `spec` makes of the inherited environment.
pub fn changes(spec: &SpawnSpec) -> EnvChanges {
    // Without the AppImage's additions; the `PATH` that `spec.env` may set is made from this one.
    let mut env = crate::child_env::current();
    env.extend(spec.env_remove.iter().map(|k| (k.clone(), None)));
    env.extend(NEVER.iter().map(|name| (name.into(), None)));
    env.extend(spec.env.iter().map(|(k, v)| (k.clone(), Some(v.clone()))));
    env
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn resize(master: &dyn MasterPty, cols: u16, rows: u16) -> AppResult<()> {
    master
        .resize(pty_size(cols, rows))
        .map_err(|e| AppError::Io(format!("could not resize the terminal: {e}")))
}

fn not_started(spec: &SpawnSpec, why: impl std::fmt::Display) -> AppError {
    AppError::Io(format!("could not start {}: {why}", spec.program.display()))
}

/// Ends and reaps a shell that no session will hold.
fn abandon(mut child: Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn open_pty(spec: &SpawnSpec) -> AppResult<portable_pty::PtyPair> {
    native_pty_system()
        .openpty(pty_size(spec.cols, spec.rows))
        .map_err(|e| AppError::Io(format!("could not open a terminal: {e}")))
}

/// The scope a terminal gets where the system has them (`platform::terminal_scope`).
#[derive(Clone)]
pub struct Placement {
    pub group: Arc<Group>,
    /// The terminal's id, for the scope's name.
    pub id: String,
}

fn spawn_on_local_pty(spec: &SpawnSpec, env: EnvChanges) -> AppResult<(Master, Child, i32)> {
    let pty = open_pty(spec)?;
    let mut cmd = CommandBuilder::new(&spec.program);
    cmd.args(&spec.args);
    cmd.cwd(&spec.cwd);
    for (k, v) in env {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        }
    }
    let child = pty
        .slave
        .spawn_command(cmd)
        .map_err(|e| not_started(spec, e))?;
    // Else the master never reports a hang-up.
    drop(pty.slave);
    let Some(pid) = child.process_id().and_then(|p| i32::try_from(p).ok()) else {
        abandon(child);
        return Err(AppError::Io("the shell has no process id".into()));
    };
    Ok((pty.master, child, pid))
}

pub struct Session {
    output: Arc<Output>,
    backend: imp::Backend,
    /// The forwarder holds it weakly: the writer ends with the session.
    input: Arc<SyncSender<Vec<u8>>>,
    exited: Arc<AtomicBool>,
    killed: AtomicBool,
    scope: Option<Scope>,
}

impl Session {
    /// With its output to `sink`, in order, and no model of the screen.
    pub fn spawn(
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<Session> {
        Self::spawn_in(spec, Arc::new(Output::plain(Box::new(sink))), None)
    }

    /// Starts `spec` with its output to `output`, in a scope of its own where the system has them.
    pub fn spawn_in(
        spec: SpawnSpec,
        output: Arc<Output>,
        placement: Option<Placement>,
    ) -> AppResult<Session> {
        let (backend, io, child, scope) = imp::start(&spec, changes(&spec), placement)?;
        let mut abort = child.clone_killer();
        let (tx, rx) = mpsc::sync_channel::<Msg>(QUEUE_CHUNKS);
        let exit_tx = tx.clone();
        let (input_tx, input_rx) = mpsc::sync_channel::<Vec<u8>>(INPUT_QUEUE);
        let input = Arc::new(input_tx);
        let exited = Arc::new(AtomicBool::new(false));

        let shell: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
        let started = (|| -> AppResult<()> {
            backend.start_io(io, tx, input_rx)?;
            let exited_flag = exited.clone();
            let shell = Arc::clone(&shell);
            let waiter_output = output.clone();
            spawn_named("kodare-pty-waiter", move || {
                let Some(mut child) = lock(&shell).take() else {
                    return;
                };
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
                waiter_output.close();
                let _ = exit_tx.send(Msg::Exit(info));
            })?;
            let wake = backend.wake.clone();
            let output = output.clone();
            let input = Arc::downgrade(&input);
            spawn_named("kodare-pty-forwarder", move || {
                forward_loop(rx, &output, |answers| {
                    if let Some(input) = input.upgrade() {
                        let _ = input.try_send(answers);
                    }
                });
                wake.fire();
            })?;
            Ok(())
        })();
        if let Err(e) = started {
            // Never an unreachable shell that is not reaped: threads already running end on the wake-up.
            backend.wake.fire();
            let _ = abort.kill();
            let unreaped = lock(&shell).take();
            if let Some(mut child) = unreaped {
                let _ = child.wait();
            }
            return Err(e);
        }

        Ok(Session {
            output,
            backend,
            input,
            exited,
            killed: AtomicBool::new(false),
            scope,
        })
    }

    /// The terminal's scope, when it got one.
    pub fn scope(&self) -> Option<&Scope> {
        self.scope.as_ref()
    }

    /// Also its process group and session id.
    pub fn pid(&self) -> i32 {
        self.backend.pid
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// Never blocks: refused when the terminal has not accepted earlier input for a while.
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

    pub fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        // First, so that the model has it before what the program draws for it.
        self.output.resized(cols, rows);
        self.backend.resize(cols, rows)
    }

    /// The program in the foreground of the terminal, while the shell runs: its process group (Windows: its pid).
    pub fn foreground_group(&self) -> Option<i32> {
        if self.has_exited() {
            return None;
        }
        self.backend.foreground_group()
    }

    /// The shell's working folder; None when it is not known.
    pub fn cwd(&self) -> Option<PathBuf> {
        self.backend.cwd()
    }

    pub fn members(&self) -> Vec<i32> {
        self.backend.members()
    }

    /// A hang-up for every process of the terminal now, and after [`KILL_GRACE`], from a thread, the end of what
    /// still lives.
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

    /// Records the terminal's processes while they still have the PTY as controlling terminal, and marks the session
    /// as killed, so `Drop` does not signal again.
    pub fn kill_plan(&self) -> KillPlan {
        self.killed.store(true, Ordering::SeqCst);
        // A forwarder waiting for the frontend must not hold the I/O threads after a kill.
        self.output.close();
        let mut pids = self.members();
        // Always the shell itself too: it is no member when its terminal could not be identified.
        if !pids.contains(&self.pid()) {
            pids.push(self.pid());
        }
        self.backend.kill_plan(Recorded {
            shell: self.pid(),
            pids,
            shell_exited: self.exited.clone(),
        })
    }
}

/// The processes of one terminal, recorded when a kill starts.
struct Recorded {
    shell: i32,
    pids: Vec<i32>,
    shell_exited: Arc<AtomicBool>,
}

impl Recorded {
    /// Those that may still be ended: `still_ours` says so, and the shell only while it has not been reaped.
    fn remaining(&self, still_ours: impl Fn(i32) -> bool) -> Vec<i32> {
        let exited = self.shell_exited.load(Ordering::SeqCst);
        self.pids
            .iter()
            .copied()
            .filter(|&pid| pid > 0 && (pid != self.shell || !exited))
            .filter(|&pid| still_ours(pid))
            .collect()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if !self.killed.load(Ordering::SeqCst) && !self.has_exited() {
            self.kill();
        }
        self.backend.wake.fire();
    }
}

fn spawn_named(name: &str, f: impl FnOnce() + Send + 'static) -> AppResult<()> {
    thread::Builder::new()
        .name(name.into())
        .spawn(f)
        .map(|_| ())
        .map_err(|e| AppError::Io(format!("could not start a terminal thread: {e}")))
}

/// The length of `bytes` without a character that is not complete at its end.
fn whole_characters(bytes: &[u8]) -> usize {
    let len = bytes.len();
    let lead = (len.saturating_sub(3)..len)
        .rev()
        .find(|&i| bytes[i] & 0xc0 != 0x80);
    match lead {
        Some(i) if len - i < bytes[i].leading_ones() as usize && bytes[i] < 0xf8 => i,
        _ => len,
    }
}

/// Ends when the queue disconnects (reader at EOF and waiter done) or [`EXIT_DRAIN`] after the exit. A batch ends
/// with a whole character: xterm.js 6.0 loses one that is cut after a second byte 0x80, as in "…". `answer` gets what
/// the program is told when no page tells it.
fn forward_loop(rx: Receiver<Msg>, output: &Output, answer: impl Fn(Vec<u8>)) {
    let send = |batch: Vec<u8>| {
        let answers = output.deliver(batch);
        if !answers.is_empty() {
            answer(answers);
        }
    };
    let mut batch: Vec<u8> = Vec::new();
    let mut batch_started = Instant::now();
    // The start of a character whose end is to come.
    let mut cut: Vec<u8> = Vec::new();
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
            (None, true) => output
                .is_behind()
                .then(|| Instant::now() + output::LOOK_AGAIN),
        };
        let msg = match deadline {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(d) => rx.recv_timeout(d.saturating_duration_since(Instant::now())),
        };
        match msg {
            Ok(Msg::Chunk(chunk)) => {
                if batch.is_empty() {
                    batch_started = Instant::now();
                    batch.append(&mut cut);
                }
                batch.extend_from_slice(&chunk);
                if batch.len() >= BATCH_BYTES {
                    cut = batch.split_off(whole_characters(&batch));
                    send(std::mem::take(&mut batch));
                }
            }
            Ok(Msg::Exit(info)) => exit = Some((info, Instant::now())),
            Err(RecvTimeoutError::Timeout) => {
                output.look();
                if !batch.is_empty() && batch_started.elapsed() >= BATCH_WINDOW {
                    cut = batch.split_off(whole_characters(&batch));
                    if !batch.is_empty() {
                        send(std::mem::take(&mut batch));
                    }
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    if batch.is_empty() {
        batch = cut;
    }
    if !batch.is_empty() {
        send(batch);
    }
    if let Some((info, _)) = exit {
        output.exit(info);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_batch_ends_with_a_whole_character_and_nothing_is_lost() {
        let (tx, rx) = mpsc::sync_channel(16);
        let (out_tx, out) = mpsc::channel();
        let forwarder = thread::spawn(move || {
            let output = Output::plain(Box::new(move |e| out_tx.send(e).unwrap()));
            forward_loop(rx, &output, |_| ());
        });
        let next = || out.recv_timeout(Duration::from_secs(5)).unwrap();
        let piece = |bytes: &[u8]| SessionEvent::Output(bytes.to_vec());
        tx.send(Msg::Chunk(b"a\xe2\x80".to_vec())).unwrap();
        assert_eq!(next(), piece(b"a"));
        tx.send(Msg::Chunk(b"\xa6b".to_vec())).unwrap();
        assert_eq!(next(), piece("…b".as_bytes()));
        // Its end never comes.
        tx.send(Msg::Chunk(b"\xe2\x80".to_vec())).unwrap();
        drop(tx);
        assert_eq!(next(), piece(b"\xe2\x80"));
        forwarder.join().unwrap();
    }
}
