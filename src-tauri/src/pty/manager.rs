//! All terminal sessions, keyed by project and role (ADR-0003; REQ-TERM-09, REQ-TERM-10, REQ-PRJ-05, REQ-PRJ-06).
//!
//! Each project has at most one session per role, and one of the Documents window ([`Slot`], TASK-000100). Starting a
//! role again (restart after an exit, or "Restart shell") replaces the previous session and kills it if it still runs. Closing a project kills exactly its sessions; at
//! application exit `RunEvent::Exit` calls [`PtyManager::kill_all`] (`Drop` does not run when Tauri exits).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::hooks::{ClaudeStatus, HookFiles};
use super::session::{FlowControl, KillPlan, Session, SessionEvent, SpawnSpec, KILL_GRACE};
use crate::error::{AppError, AppResult};

/// The two terminals of a project (same type as in `project.json`).
pub use crate::project::state::TerminalRole as Role;

/// Which terminal of a project a session is: one of the main window's two, or the Documents window's own
/// (TASK-000100). The Documents window's commands reach only [`Slot::Documents`] sessions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Slot {
    Main(Role),
    Documents,
}

/// What runs in the foreground of a terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Foreground {
    /// The shell itself (at its prompt).
    Shell,
    /// Claude Code (REQ-TERM-17).
    Claude,
    /// Any other program.
    Other,
    /// The shell has exited.
    Exited,
}

/// How long a captured working directory is reused before `/proc` (or the host, in a Flatpak) is read again: shorter
/// than the status poll's tick (1 s), so every tick reads afresh and the header follows `cd` within one tick; at 1 s a
/// tick that came a moment early got the cached folder and the header lagged ~2 s (TASK-000131).
pub const CWD_CACHE: Duration = Duration::from_millis(250);

struct Entry {
    id: String,
    project: String,
    slot: Slot,
    session: Session,
    /// Output pacing: the frontend acknowledges what xterm has written (`pty_ack`, AC-M2-11).
    flow: Arc<FlowControl>,
    cwd: Mutex<Option<(Instant, Option<PathBuf>)>>,
    /// The program's file name (the shell), for commands typed into the terminal (`cd.rs`).
    program: String,
    /// Claude Code's hooks in a Claude terminal Kodare started it in (T-HOOK-02); removed with the entry.
    hooks: Option<HookFiles>,
}

fn foreground_of(session: &Session) -> Foreground {
    match session.foreground_group() {
        None if session.has_exited() => Foreground::Exited,
        None => Foreground::Shell,
        Some(group) if group == session.pid() => Foreground::Shell,
        Some(group) if super::claude::runs_claude(group) => Foreground::Claude,
        Some(_) => Foreground::Other,
    }
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Mutex<HashMap<String, Arc<Entry>>>,
}

impl PtyManager {
    /// Starts a session for `(project, role)`, replacing (and killing) an earlier one. Returns the session id.
    pub fn spawn(
        &self,
        project: &str,
        role: Role,
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<String> {
        let id = uuid::Uuid::new_v4().to_string();
        self.spawn_with(id, project, role, spec, sink, None)
    }

    /// [`PtyManager::spawn`] with the session id chosen by the caller (it names the terminal to Claude Code's hooks
    /// before the process starts) and the terminal's hook files, kept until the session is forgotten.
    pub fn spawn_with(
        &self,
        id: String,
        project: &str,
        role: Role,
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
        hooks: Option<HookFiles>,
    ) -> AppResult<String> {
        self.spawn_in(id, project, Slot::Main(role), spec, sink, hooks)
    }

    /// Starts the Documents window's terminal of `project` (TASK-000100), replacing (and killing) an earlier one.
    pub fn spawn_documents(
        &self,
        project: &str,
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<String> {
        let id = uuid::Uuid::new_v4().to_string();
        self.spawn_in(id, project, Slot::Documents, spec, sink, None)
    }

    fn spawn_in(
        &self,
        id: String,
        project: &str,
        slot: Slot,
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
        hooks: Option<HookFiles>,
    ) -> AppResult<String> {
        let flow = Arc::new(FlowControl::default());
        let program = spec
            .program
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let session = Session::spawn_with_flow(spec, sink, Some(flow.clone()))?;
        let entry = Arc::new(Entry {
            id: id.clone(),
            project: project.to_string(),
            slot,
            session,
            flow,
            cwd: Mutex::new(None),
            program,
            hooks,
        });
        let replaced: Vec<Arc<Entry>> = {
            let mut map = self
                .sessions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let old: Vec<String> = map
                .values()
                .filter(|e| e.project == project && e.slot == slot)
                .map(|e| e.id.clone())
                .collect();
            let removed = old.iter().filter_map(|k| map.remove(k)).collect();
            map.insert(id.clone(), entry);
            removed
        };
        for old in replaced {
            old.session.kill();
        }
        Ok(id)
    }

    /// The file name of the program a session runs (its shell).
    pub fn program(&self, id: &str) -> AppResult<String> {
        Ok(self.get(id)?.program.clone())
    }

    /// The session id of `(project, role)`, if that terminal runs.
    pub fn session_of(&self, project: &str, role: Role) -> Option<String> {
        self.session_in(project, Slot::Main(role))
    }

    /// The session id of `(project, slot)`, if that terminal runs.
    pub fn session_in(&self, project: &str, slot: Slot) -> Option<String> {
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .find(|e| e.project == project && e.slot == slot)
            .map(|e| e.id.clone())
    }

    /// The Documents window's terminals (TASK-000117): `(session id, project)` of each, ordered by project.
    pub fn documents_sessions(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .filter(|e| e.slot == Slot::Documents)
            .map(|e| (e.id.clone(), e.project.clone()))
            .collect();
        out.sort_by(|a, b| a.1.cmp(&b.1));
        out
    }

    /// Whether a command runs in one of the Documents window's terminals (TASK-000117): a foreground program other
    /// than the shell, Claude Code included — closing the window asks first then.
    pub fn documents_busy(&self) -> bool {
        let entries: Vec<Arc<Entry>> = self
            .sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .filter(|e| e.slot == Slot::Documents)
            .cloned()
            .collect();
        // Read after the lock is released: each read goes to the PTY and /proc.
        entries.iter().any(|e| {
            matches!(
                foreground_of(&e.session),
                Foreground::Other | Foreground::Claude
            )
        })
    }

    /// Which terminal a session is.
    pub fn slot(&self, id: &str) -> AppResult<Slot> {
        Ok(self.get(id)?.slot)
    }

    fn get(&self, id: &str) -> AppResult<Arc<Entry>> {
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or(AppError::UnknownSession)
    }

    /// The user's own input. An Esc or Ctrl+C on its way to a Claude terminal with hooks is noted: Claude Code may end a
    /// turn or a dialog on it without any hook event (T-HOOK-02).
    pub fn write(&self, id: &str, bytes: &[u8]) -> AppResult<()> {
        let entry = self.get(id)?;
        if let Some(hooks) = &entry.hooks {
            hooks.input(bytes);
        }
        entry.session.write(bytes)
    }

    /// Claude Code's state from its hooks, in a terminal where Kodare started it with them; None otherwise. While a
    /// Claude Code is the foreground program, the hooks must have come from it: one started by hand there reads
    /// `unknown` (`unhooked`, DEC-000013).
    pub fn claude_status(&self, id: &str) -> AppResult<Option<ClaudeStatus>> {
        let entry = self.get(id)?;
        let Some(hooks) = entry.hooks.as_ref() else {
            return Ok(None);
        };
        let group = entry
            .session
            .foreground_group()
            .filter(|g| *g != entry.session.pid() && super::claude::runs_claude(*g));
        Ok(Some(hooks.status_for(group)))
    }

    /// The runtime settings file of a terminal's hooks (tests and diagnostics).
    pub fn hook_settings(&self, id: &str) -> AppResult<Option<std::path::PathBuf>> {
        Ok(self
            .get(id)?
            .hooks
            .as_ref()
            .map(|h| h.settings_path().to_path_buf()))
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> AppResult<()> {
        self.get(id)?.session.resize(cols, rows)
    }

    /// Whether a foreground job other than the shell runs — any program, Claude Code included (AC-M2-08). Callers
    /// that must tell Claude apart (tab marker, "send only when the shell is idle") use [`PtyManager::foreground`].
    pub fn busy(&self, id: &str) -> AppResult<bool> {
        Ok(self.get(id)?.session.busy())
    }

    /// What runs in the foreground of the terminal (one read of the foreground process group, F-M2-A-01).
    pub fn foreground(&self, id: &str) -> AppResult<Foreground> {
        Ok(foreground_of(&self.get(id)?.session))
    }

    /// Writes Kodare's own input (a line, its Enter) only while Claude Code is the terminal's foreground program,
    /// checked in the same call right before the bytes are queued (S-A2, T-SAFE-02): when Claude Code has exited,
    /// nothing reaches the shell that took its place. The same classification as `pty_status`.
    pub fn write_if_claude(&self, id: &str, bytes: &[u8]) -> AppResult<()> {
        let entry = self.get(id)?;
        match foreground_of(&entry.session) {
            Foreground::Claude => entry.session.write(bytes),
            _ => Err(AppError::Unavailable(
                "Claude Code is no longer running in this terminal; nothing was typed".into(),
            )),
        }
    }

    /// The frontend has written `bytes` more of the session's output.
    pub fn ack(&self, id: &str, bytes: u64) -> AppResult<()> {
        self.get(id)?.flow.ack(bytes);
        Ok(())
    }

    /// Output sent but not yet acknowledged (tests and diagnostics).
    pub fn unacknowledged(&self, id: &str) -> AppResult<u64> {
        Ok(self.get(id)?.flow.unacknowledged())
    }

    /// The project a session belongs to.
    pub fn project_of(&self, id: &str) -> AppResult<String> {
        Ok(self.get(id)?.project.clone())
    }

    /// The shell's current working directory from `/proc/<pid>/cwd`, read at most once per [`CWD_CACHE`]. `None`
    /// when it cannot be read (e.g. the shell has exited).
    pub fn cwd(&self, id: &str) -> AppResult<Option<PathBuf>> {
        let entry = self.get(id)?;
        if entry.session.has_exited() {
            // The pid may belong to another process by now (F-T-M2-02-01).
            return Ok(None);
        }
        let mut cache = entry
            .cwd
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((at, cwd)) = cache.as_ref() {
            if at.elapsed() < CWD_CACHE {
                return Ok(cwd.clone());
            }
        }
        // Windows: what the shell reported first (TASK-000132; see `session`), then what the platform can read.
        let cwd = entry
            .session
            .reported_cwd()
            .or_else(|| crate::platform::process::cwd(entry.session.pid()));
        *cache = Some((Instant::now(), cwd.clone()));
        Ok(cwd)
    }

    /// The shell's process id (tests and diagnostics).
    pub fn pid(&self, id: &str) -> AppResult<i32> {
        Ok(self.get(id)?.session.pid())
    }

    /// The shell's working directory now, not from [`Self::cwd`]'s cache: on Windows what the shell reported last
    /// (TASK-000132), else what the platform reads (`/proc/<pid>/cwd`).
    pub fn cwd_now(&self, id: &str) -> AppResult<Option<PathBuf>> {
        let session = &self.get(id)?.session;
        Ok(session
            .reported_cwd()
            .or_else(|| crate::platform::process::cwd(session.pid())))
    }

    /// Kills one session and forgets it.
    pub fn kill(&self, id: &str) -> AppResult<()> {
        let entry = self
            .sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(id)
            .ok_or(AppError::UnknownSession)?;
        entry.session.kill();
        Ok(())
    }

    /// Kills every session of `project` (on `project_close`).
    pub fn kill_project(&self, project: &str) {
        let removed: Vec<Arc<Entry>> = {
            let mut map = self
                .sessions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let ids: Vec<String> = map
                .values()
                .filter(|e| e.project == project)
                .map(|e| e.id.clone())
                .collect();
            ids.iter().filter_map(|k| map.remove(k)).collect()
        };
        for e in removed {
            e.session.kill();
        }
    }

    /// Kills the Documents window's terminals (TASK-000100): the window closed or its page reloads. The main window's
    /// terminals are left alone.
    pub fn kill_documents(&self) {
        let removed: Vec<Arc<Entry>> = {
            let mut map = self
                .sessions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let ids: Vec<String> = map
                .values()
                .filter(|e| e.slot == Slot::Documents)
                .map(|e| e.id.clone())
                .collect();
            ids.iter().filter_map(|k| map.remove(k)).collect()
        };
        for e in removed {
            e.session.kill();
        }
    }

    /// Kills every session and waits (at most [`KILL_GRACE`]) before the final SIGKILL, so nothing survives even
    /// when the process exits right afterwards (application exit, AC-M2-12). Signals are sent after the lock is
    /// released, and each session is marked so its `Drop` does not signal again (F-T-M2-02-02).
    pub fn kill_all(&self) {
        let all: Vec<Arc<Entry>> = self
            .sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .drain()
            .map(|(_, e)| e)
            .collect();
        if all.is_empty() {
            return;
        }
        let plans: Vec<KillPlan> = all.iter().map(|e| e.session.kill_plan()).collect();
        for plan in &plans {
            plan.hangup();
        }
        let deadline = Instant::now() + KILL_GRACE;
        while Instant::now() < deadline && plans.iter().any(|p| !p.remaining().is_empty()) {
            std::thread::sleep(Duration::from_millis(10));
        }
        for plan in &plans {
            plan.finish();
        }
    }

    /// Number of live entries (tests).
    pub fn len(&self) -> usize {
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Drop for PtyManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}
