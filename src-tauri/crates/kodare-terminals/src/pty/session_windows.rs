//! A terminal's back end on Windows: a ConPTY, whose master is two pipes that cannot be polled, so the reader and the
//! writer block and end when the pseudo console closes. There are no sessions, process groups or signals:
//! - a kill closes the pseudo console, which ends the console programs attached to it as SIGHUP does, and ends the
//!   shell after [`super::KILL_GRACE`]; a GUI program or a detached one lives on;
//! - the foreground program is the newest child of the shell that still runs, else the shell; the members are the
//!   shell and its descendants;
//! - the working folder is what the shell reports in its output (`OSC 9;9` or `OSC 7`, for PowerShell from Kodare's
//!   prompt hook), as the system does not tell another process's.

use kodare_core::platform::os::process_alive;
use kodare_core::sync::lock;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;

use portable_pty::ChildKiller;

use super::{Child, EnvChanges, Master, Msg, Placement, Recorded, Scope, SpawnSpec, BATCH_BYTES};
use crate::error::{AppError, AppResult};
use crate::platform::process;
use crate::platform::process_tree::descendants;
use crate::pty::conpty::{default_shell, foreground_child, CwdScanner};
use crate::pty::shell::{powershell_args, windows_shell, WindowsShell, PROMPT_HOOK};

/// PowerShell runs Kodare's prompt hook after the profile and stays; Git Bash and other POSIX shells get `-l`; the
/// rest nothing.
pub(super) fn login_args(shell: &Path) -> Vec<OsString> {
    match windows_shell(shell) {
        WindowsShell::PowerShell => powershell_args(PROMPT_HOOK),
        WindowsShell::Posix => vec!["-l".into()],
        WindowsShell::Other => Vec::new(),
    }
}

/// PowerShell 7 on `PATH`, else Windows PowerShell, else `%ComSpec%`.
pub fn passwd_shell() -> PathBuf {
    default_shell(
        crate::child_env::var_os("PATH"),
        std::env::var_os("SystemRoot"),
        std::env::var_os("ComSpec"),
        |p| p.is_file(),
    )
}

pub(super) struct Backend {
    pub(super) pid: i32,
    console: Console,
    reported_cwd: Arc<Mutex<Option<PathBuf>>>,
    pub(super) wake: Wake,
}

/// None once a kill has closed it; and what ends the shell.
#[derive(Clone)]
struct Console {
    master: Arc<Mutex<Option<Master>>>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
}

/// The reader and the writer need no waking: they end when the pseudo console closes.
#[derive(Clone)]
pub(super) struct Wake;

impl Wake {
    pub(super) fn fire(&self) {}
}

pub(super) struct Io {
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
}

pub(super) fn start(
    spec: &SpawnSpec,
    env: EnvChanges,
    _placement: Option<Placement>,
) -> AppResult<(Backend, Io, Child, Option<Scope>)> {
    let (master, child, pid) = super::spawn_on_local_pty(spec, env)?;
    let pipes = master
        .try_clone_reader()
        .and_then(|r| Ok((r, master.take_writer()?)));
    let (reader, writer) = match pipes {
        Ok(pipes) => pipes,
        Err(e) => {
            super::abandon(child);
            return Err(AppError::Io(format!(
                "could not open the terminal's pipes: {e}"
            )));
        }
    };
    let backend = Backend {
        pid,
        console: Console {
            master: Arc::new(Mutex::new(Some(master))),
            killer: Arc::new(Mutex::new(child.clone_killer())),
        },
        reported_cwd: Arc::default(),
        wake: Wake,
    };
    Ok((backend, Io { reader, writer }, child, None))
}

impl Backend {
    pub(super) fn start_io(
        &self,
        io: Io,
        out: SyncSender<Msg>,
        input: Receiver<Vec<u8>>,
    ) -> AppResult<()> {
        let cwd = self.reported_cwd.clone();
        super::spawn_named("kodare-pty-reader", move || read_pipe(io.reader, out, &cwd))?;
        super::spawn_named("kodare-pty-writer", move || write_pipe(io.writer, input))
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        match &*lock(&self.console.master) {
            Some(master) => super::resize(&**master, cols, rows),
            None => Ok(()),
        }
    }

    pub(super) fn foreground_group(&self) -> Option<i32> {
        Some(foreground_child(&process::table(), self.pid).unwrap_or(self.pid))
    }

    pub(super) fn cwd(&self) -> Option<PathBuf> {
        lock(&self.reported_cwd).clone()
    }

    pub(super) fn members(&self) -> Vec<i32> {
        u32::try_from(self.pid)
            .map(|pid| descendants(&process::table(), pid))
            .unwrap_or_default()
            .into_iter()
            .filter_map(|pid| i32::try_from(pid).ok())
            .collect()
    }

    pub(super) fn kill_plan(&self, recorded: Recorded) -> KillPlan {
        KillPlan {
            recorded,
            console: self.console.clone(),
        }
    }
}

pub struct KillPlan {
    recorded: Recorded,
    console: Console,
}

impl KillPlan {
    /// Recorded processes that still run (a pid is reused only after its last handle closes, rarely within the grace),
    /// the shell only while it has not been reaped.
    pub fn remaining(&self) -> Vec<i32> {
        self.recorded
            .remaining(|pid| u32::try_from(pid).is_ok_and(process_alive))
    }

    /// Closes the pseudo console, on a thread: `ClosePseudoConsole` may wait.
    pub fn hangup(&self) {
        let old = lock(&self.console.master).take();
        let _ = thread::Builder::new()
            .name("kodare-pty-close".into())
            .spawn(move || drop(old));
    }

    /// Ends the shell while it is not reaped (its handle is held: the pid cannot be reused meanwhile).
    pub fn finish(&self) {
        if !self.recorded.shell_exited.load(Ordering::SeqCst) {
            let _ = lock(&self.console.killer).kill();
        }
    }
}

/// Whether process `pid` is the foreground program `group` or one below it (a `claude.cmd` runs Claude Code in a
/// child).
pub(in crate::pty) fn in_foreground(pid: u32, group: i32) -> bool {
    u32::try_from(group).is_ok_and(|group| descendants(&process::table(), group).contains(&pid))
}

/// No agent has a server of Kodare's here yet, whose window would have to be ended.
pub(in crate::pty) fn end_group(_group: i32, _at_once: bool) {}

/// Each chunk is also scanned for the working folder the shell reports. Ends when the pseudo console is closed or the
/// queue is gone.
fn read_pipe(mut pipe: Box<dyn Read + Send>, out: SyncSender<Msg>, cwd: &Mutex<Option<PathBuf>>) {
    let mut buf = vec![0u8; BATCH_BYTES];
    let mut scanner = CwdScanner::default();
    loop {
        match pipe.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if let Some(dir) = scanner.feed(&buf[..n]) {
                    *lock(cwd) = Some(dir);
                }
                if out.send(Msg::Chunk(buf[..n].to_vec())).is_err() {
                    break;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
}

/// A program that does not read its input blocks this thread, and the bounded queue then refuses more.
fn write_pipe(mut pipe: Box<dyn Write + Send>, input: Receiver<Vec<u8>>) {
    while let Ok(data) = input.recv() {
        if pipe.write_all(&data).and_then(|()| pipe.flush()).is_err() {
            return;
        }
    }
}
