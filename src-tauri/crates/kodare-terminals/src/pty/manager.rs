//! All terminal sessions, at most one for each project and role: starting a role again replaces the session and kills
//! it, closing a project kills exactly its own. At exit `RunEvent::Exit` calls [`PtyManager::close`], as `Drop` does
//! not run when Tauri exits.

use kodare_core::sync::lock;
use serde::Serialize;

use super::interrupted::Interrupted;
use crate::agent::prompt::prompt;
use crate::agent::Outdated;
use crate::agent::{said, state_by, unheard, wake, AgentId, Connection, StateBy};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

use super::claude_input::follow::{self, Event};
use super::claude_input::state::{State, Typed};
use super::claude_input::typing::{self, Given, How, Kind, NotTyped};
use super::hooks::{ClaudeStatus, HookFiles};
use super::output::Output;
use super::session::{
    end_group, KillPlan, Placement, Session, SessionEvent, SpawnSpec, KILL_GRACE,
};
use crate::claude_hooks::ClaudeState;
use crate::error::{AppError, AppResult};
use crate::platform::terminal_scope::{Group, Scope};
use crate::session_tell::{Message, Told};
use crate::usage_rules_hook::Agents;
use kodare_core::time::now_ms;

pub use kodare_core::project::state::TerminalRole as Role;

#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResult {
    pub session_id: String,
    #[serde(default)]
    pub agent: AgentId,
    /// Relative to the project root (`"."` for the root).
    pub cwd: String,
    /// The requested directory could not be used; the root was.
    pub notice: Option<String>,
    /// The resume line Claude Code was not started with, as the user does not trust the project: the pane offers
    /// "Read the worklog", which types the line of that moment (`worklog_resume_line`), not this one.
    pub resume_withheld: Option<String>,
    /// A session of the project was killed: only a shell was started, and the pane asks whether to go on in it.
    pub interrupted: Option<Interrupted>,
    /// Claude Code goes on in the project's last session.
    pub resumed: bool,
    /// Claude Code was started without Kodare's hooks, as it is too old for them.
    pub outdated: Option<Outdated>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Foreground {
    /// At its prompt.
    Shell,
    /// The terminal's agent, of those whose state Kodare knows.
    Claude,
    Exited,
    /// Also a later version's word.
    #[serde(other)]
    Other,
}

/// Shorter than the status poll's tick (1 s), so that every tick reads anew and the header follows `cd` within one.
pub const CWD_CACHE: Duration = Duration::from_millis(250);
const KILL_POLL: Duration = Duration::from_millis(10);

struct Entry {
    id: String,
    project: String,
    role: Role,
    agent: AgentId,
    session: Session,
    output: Arc<Output>,
    /// What its page was told, for the next one.
    started: OnceLock<SpawnResult>,
    cwd: Mutex<Option<(Instant, Option<PathBuf>)>>,
    /// Its file name, for what is typed into the terminal (`cd.rs`).
    program: String,
    /// When Kodare started Claude Code in it with them; removed with the entry.
    hooks: Option<HookFiles>,
    /// To the agent that Kodare started in it, when it is spoken to that way. The agent's server ends with it.
    connection: Option<Connection>,
}

/// How often a terminal whose agent has a server is looked at.
const SERVED: Duration = Duration::from_secs(1);

/// Ends the agent's server when its window is closed: nobody can see that session any more. And the window when its server has
/// ended: it would go on calling a port that another user can take. The kept session is offered again then.
fn watch_window(entry: &Weak<Entry>) {
    let mut hung_up = false;
    loop {
        std::thread::sleep(SERVED);
        let Some(entry) = entry.upgrade() else {
            return;
        };
        let Some(connection) = &entry.connection else {
            return;
        };
        // The shell's own command line has the window until it goes on after it.
        if entry.session.has_exited() || !connection.is_window(entry.session.pid()) {
            connection.left();
            return;
        }
        if connection.has_ended() {
            if let Some(window) = entry.window_in(entry.session.foreground_group()) {
                end_group(window, hung_up);
                hung_up = true;
            }
        }
    }
}

impl Entry {
    fn kill(&self) {
        if let Some(connection) = &self.connection {
            connection.end();
        }
        self.session.kill();
    }

    /// `group`, the foreground group, where it is the window of the agent's server.
    fn window_in(&self, group: Option<i32>) -> Option<i32> {
        let (connection, group) = (self.connection.as_ref()?, group?);
        (group != self.session.pid() && connection.is_window(group)).then_some(group)
    }

    /// Looked at just before: a Claude Code that ends between this look and the terminal's own reading leaves the line to
    /// the shell, and nothing outside the program can close that gap.
    fn write_if_claude(&self, bytes: &[u8]) -> AppResult<()> {
        match self.foreground() {
            Foreground::Claude if prompt(self.agent).is_some() => self.session.write(bytes),
            _ => Err(AppError::Unavailable(format!(
                "{} is no longer running in this terminal; nothing was typed",
                self.agent.name()
            ))),
        }
    }

    fn foreground(&self) -> Foreground {
        self.foreground_in(self.session.foreground_group())
    }

    /// `group`: its foreground group.
    fn foreground_in(&self, group: Option<i32>) -> Foreground {
        classify(
            group,
            self.session.has_exited(),
            self.session.pid(),
            |pid| self.agent.abilities().state && crate::agent::runs(self.agent, pid),
        )
    }

    fn stated_by(&self, by: StateBy) -> bool {
        self.role == Role::Claude && state_by(self.agent) == Some(by)
    }

    /// The agent's state, and the agents of its own, while `group` is the foreground group: from its hooks, where Kodare
    /// started it with them, or as it says itself, or its server. One started without them there reads `unknown`, `unhooked`.
    fn status_in(&self, group: Option<i32>) -> (Option<ClaudeStatus>, Agents) {
        let runs = self.foreground_in(group) == Foreground::Claude;
        if self.stated_by(StateBy::Connection) {
            let window = self.window_in(group).is_some();
            let status = match &self.connection {
                Some(connection) if window || !runs => connection.status(window),
                _ => unheard(runs),
            };
            return (Some(status), self.agents());
        }
        let hooks = self.hooks.as_ref();
        let (heard, agents) = hooks.map(|h| h.look(group.filter(|_| runs))).unzip();
        let status = if self.stated_by(StateBy::Terminal) {
            let heard = heard.map(|h: ClaudeStatus| ClaudeStatus {
                session_id: h.session_id.or_else(|| hooks.and_then(HookFiles::resumed)),
                ..h
            });
            let said = self.output.said(runs);
            if let Some((hooks, (state, event, at))) = hooks.zip(said.and_then(said::Said::rested))
            {
                hooks.rested(state, event, at);
                if event == "Stop" && crate::agent::rests_alone(self.agent) {
                    hooks.none_runs(at);
                }
            }
            Some(if self.agent.abilities().told {
                said::with_hooks(said, heard, now_ms())
            } else {
                // It has no hooks of Kodare's to miss.
                said::status(said)
            })
        } else {
            heard
        };
        (status, agents.unwrap_or_default())
    }

    fn agents(&self) -> Agents {
        let of_hooks = self.hooks.as_ref().map(HookFiles::agents);
        let of_server = || self.connection.as_ref().map(|c| c.agents());
        of_hooks.or_else(of_server).unwrap_or_default()
    }

    fn note(&self, event: Event) {
        if self.role == Role::Claude {
            self.output.note(event);
        }
    }

    /// [`HookFiles::closed`]
    fn closed(&self, asked: bool) {
        if let Some(hooks) = &self.hooks {
            hooks.closed(asked);
        }
        if let Some(connection) = &self.connection {
            connection.closed(asked);
        }
    }

    /// [`HookFiles::ended`]
    fn ended(&self) {
        if let Some(hooks) = &self.hooks {
            hooks.ended();
        }
        if let Some(connection) = &self.connection {
            connection.ended();
        }
    }
}

/// For [`PtyManager::give_claude`]. One that was closed or replaced meanwhile has ended.
struct ClaudeTerminal<'a> {
    manager: &'a PtyManager,
    id: &'a str,
    /// The line's name to the hooks.
    message: String,
}

impl ClaudeTerminal<'_> {
    fn entry(&self) -> Option<Arc<Entry>> {
        self.manager.get(self.id).ok()
    }
}

impl typing::Terminal for ClaudeTerminal<'_> {
    fn now(&self) -> i64 {
        follow::clock().now
    }

    fn sleep(&self, ms: i64) {
        std::thread::sleep(Duration::from_millis(ms.unsigned_abs()));
    }

    fn look<R>(&self, with: impl FnOnce(&mut State, Option<&str>) -> R) -> R {
        let Some(entry) = self.entry() else {
            let mut ended = State::new(AgentId::Unknown, self.now(), true);
            ended.end();
            return with(&mut ended, None);
        };
        let claude = self.manager.claude_status(self.id).ok().flatten();
        entry.output.status(entry.foreground(), claude);
        entry.output.with_state(with)
    }

    fn bracketed(&self) -> bool {
        self.entry().is_some_and(|e| e.output.marks_pastes())
    }

    fn gated(&self) -> bool {
        self.entry().is_some_and(|e| e.hooks.is_some())
    }

    fn write(&self, data: &str) -> Result<(), String> {
        let entry = self.manager.get(self.id).map_err(|e| e.to_string())?;
        entry
            .write_if_claude(data.as_bytes())
            .map_err(|e| e.to_string())
    }

    fn send(&self, data: &str, inputs: u64) -> Result<bool, String> {
        let sent = self
            .manager
            .send_to_claude(self.id, data.as_bytes(), inputs);
        sent.map_err(|e| e.to_string())
    }

    fn tell(&self, line: &str, idle_only: bool) -> Option<Told> {
        let message = Message {
            id: self.message.clone(),
            text: line.to_owned(),
            idle: idle_only,
            start: false,
        };
        self.manager.tell_claude(self.id, message).ok()
    }

    fn untell(&self) -> Option<bool> {
        match self.manager.untell_claude(self.id, &self.message) {
            Ok(given) => Some(given),
            // Its hooks went with it.
            Err(_) if self.entry().is_none() => Some(false),
            Err(e) => {
                crate::diag_warn!("claude", "kodare: a message is not taken back: {e}");
                None
            }
        }
    }
}

/// What a terminal is seen to be and do.
pub struct Look {
    pub agent: AgentId,
    pub foreground: Foreground,
    /// The shell's; None when it is not known.
    pub dir: Option<PathBuf>,
    /// None: it was started without hooks.
    pub claude: Option<ClaudeStatus>,
    /// Of a terminal for Claude Code.
    pub typed: Option<Typed>,
    pub agents: Agents,
    /// Since its last output.
    pub quiet_ms: i64,
}

/// An unreadable foreground group is never taken for the idle shell: nothing is typed into it and it counts as busy.
fn classify(
    group: Option<i32>,
    exited: bool,
    shell: i32,
    runs_agent: impl Fn(i32) -> bool,
) -> Foreground {
    match group {
        None if exited => Foreground::Exited,
        None => Foreground::Other,
        Some(group) if group == shell => Foreground::Shell,
        Some(group) if runs_agent(group) => Foreground::Claude,
        Some(_) => Foreground::Other,
    }
}

/// The kernel ended programs in a terminal because the computer ran out of memory.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryKill {
    pub session_id: String,
    pub project: String,
    pub role: Role,
    /// Their names; empty when they are not known.
    pub programs: Vec<String>,
}

type OnMemoryKill = Arc<dyn Fn(MemoryKill) + Send + Sync>;

/// By default the terminals run in this process's own unit (tests); see [`PtyManager::in_scopes`].
#[derive(Default)]
pub struct PtyManager {
    sessions: Mutex<HashMap<String, Arc<Entry>>>,
    scopes: Option<(Arc<Group>, OnMemoryKill)>,
    /// The lines of a page on their way, by its names; true: called off.
    giving: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl PtyManager {
    /// Each terminal in a scope of `group`, where the system has them; `killed` is told when the kernel ends a program
    /// in one for lack of memory.
    pub fn in_scopes(group: Group, killed: impl Fn(MemoryKill) + Send + Sync + 'static) -> Self {
        PtyManager {
            sessions: Mutex::default(),
            scopes: Some((Arc::new(group), Arc::new(killed))),
            giving: Mutex::default(),
        }
    }

    /// Starts a session for `(project, role)`, replacing and killing an earlier one.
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
        self.spawn_connected(id, project, role, spec, sink, hooks, None)
    }

    /// [`PtyManager::spawn_with`], and the connection to the agent that `spec` starts.
    #[allow(clippy::too_many_arguments)]
    pub fn spawn_connected(
        &self,
        id: String,
        project: &str,
        role: Role,
        spec: SpawnSpec,
        sink: impl Fn(SessionEvent) + Send + 'static,
        hooks: Option<HookFiles>,
        connection: Option<Connection>,
    ) -> AppResult<String> {
        let mut output = Output::new(Box::new(sink), spec.cols, spec.rows);
        let agent = spec.agent;
        if role == Role::Claude {
            output = output.with_agent(agent);
        }
        let output = Arc::new(output);
        let program = spec
            .program
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let placement = self.scopes.as_ref().map(|(group, _)| Placement {
            group: group.clone(),
            id: id.clone(),
        });
        let session = Session::spawn_in(spec, output.clone(), placement)?;
        self.watch_memory(session.scope(), &id, project, role);
        let entry = Arc::new(Entry {
            id: id.clone(),
            project: project.to_string(),
            role,
            agent,
            session,
            output,
            started: OnceLock::new(),
            cwd: Mutex::new(None),
            program,
            hooks,
            connection,
        });
        if entry.connection.is_some() {
            let entry = Arc::downgrade(&entry);
            let _ = std::thread::Builder::new()
                .name("kodare-pty-window".into())
                .spawn(move || watch_window(&entry));
        }
        let replaced: Vec<Arc<Entry>> = {
            let mut map = lock(&self.sessions);
            let old: Vec<String> = map
                .values()
                .filter(|e| e.project == project && e.role == role)
                .map(|e| e.id.clone())
                .collect();
            let removed = old.iter().filter_map(|k| map.remove(k)).collect();
            map.insert(id.clone(), entry);
            removed
        };
        for old in replaced {
            old.ended();
            old.kill();
        }
        Ok(id)
    }

    /// Tells of programs the kernel kills in the terminal's scope, until the last one there has ended.
    fn watch_memory(&self, scope: Option<&Scope>, id: &str, project: &str, role: Role) {
        let (Some((_, killed)), Some(scope)) = (&self.scopes, scope) else {
            return;
        };
        let (killed, scope) = (killed.clone(), scope.clone());
        let (session_id, project) = (id.to_owned(), project.to_owned());
        let watch = move || {
            scope.watch_kills(|programs| {
                killed(MemoryKill {
                    session_id: session_id.clone(),
                    project: project.clone(),
                    role,
                    programs,
                })
            })
        };
        let _ = std::thread::Builder::new()
            .name("kodare-pty-memory".into())
            .spawn(watch);
    }

    /// Gives the server of the terminal `id`'s agent a scope like the terminal's: the agent's commands run there. The terminal
    /// itself may not have been started yet.
    pub fn place_beside(&self, id: &str, project: &str, role: Role, pid: u32) {
        #[cfg(target_os = "linux")]
        if let (Some((group, _)), Ok(pid)) = (&self.scopes, i32::try_from(pid)) {
            let scope = group.enclose(&format!("{id}-server"), pid);
            if let Some(score) = scope.as_ref().and_then(|_| group.oom_score_adj()) {
                let _ = std::fs::write(format!("/proc/{pid}/oom_score_adj"), score.to_string());
            }
            self.watch_memory(scope.as_ref(), id, project, role);
        }
        #[cfg(not(target_os = "linux"))]
        let _ = (id, project, role, pid);
    }

    /// The first prompt of an agent that Kodare has a connection to; a notice where it may not have got it.
    pub fn first_prompt(&self, id: &str, text: &str) -> Option<String> {
        let entry = self.get(id).ok()?;
        let e = entry.connection.as_ref()?.prompt(text).err()?;
        crate::diag_warn!("terminals", "kodare: the first prompt is not given: {e}");
        Some(format!(
            "{} may not have got its first line, as its server did not answer. Type it yourself if you do not see it.",
            entry.agent.name()
        ))
    }

    /// What the page is told of the terminal it started, kept for [`PtyManager::attach`].
    pub fn note_start(&self, start: &SpawnResult) {
        if let Ok(entry) = self.get(&start.session_id) {
            let _ = entry.started.set(start.clone());
        }
    }

    /// Gives the terminal of `(project, role)` to another page: `sink` gets its screen, then what follows. None without
    /// one, else what the page before was told of it that still holds.
    pub fn attach(
        &self,
        project: &str,
        role: Role,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> Option<SpawnResult> {
        let entry = self.get(&self.session_of(project, role)?).ok()?;
        entry.output.attach(Box::new(sink));
        entry.note(Event::Loaded);
        let mut start = entry.started.get().cloned().unwrap_or(SpawnResult {
            session_id: entry.id.clone(),
            agent: entry.agent,
            cwd: ".".into(),
            notice: None,
            resume_withheld: None,
            interrupted: None,
            resumed: false,
            outdated: None,
        });
        start.notice = None;
        // The user has given Claude Code something to do instead.
        let prompts = match &entry.connection {
            Some(connection) => connection.status(true).prompts,
            None => entry.hooks.as_ref().map_or(0, |h| h.agents().prompts),
        };
        if prompts > 0 {
            start.resume_withheld = None;
        }
        Some(start)
    }

    /// [`Output::clear`]
    pub fn clear(&self, id: &str) -> AppResult<()> {
        self.get(id)?.output.clear();
        Ok(())
    }

    /// The page of this one terminal is.
    pub fn page_gone_of(&self, id: &str) {
        if let Ok(entry) = self.get(id) {
            entry.output.detach();
        }
    }

    /// Whether the process was started in one of the terminals; false where they have no scopes.
    #[cfg(target_os = "linux")]
    pub fn is_in_scope(&self, pid: u32) -> bool {
        self.scopes
            .as_ref()
            .is_some_and(|(group, _)| group.holds(pid))
    }

    /// The page is gone or loads anew: the terminals go on without one.
    pub fn page_gone(&self) {
        let all: Vec<Arc<Entry>> = lock(&self.sessions).values().cloned().collect();
        for entry in all {
            entry.output.detach();
        }
        // The next page hears of none of them, and gives them again.
        for line in lock(&self.giving).values() {
            line.store(true, SeqCst);
        }
    }

    /// The file name of the session's shell.
    pub fn program(&self, id: &str) -> AppResult<String> {
        Ok(self.get(id)?.program.clone())
    }

    pub fn session_of(&self, project: &str, role: Role) -> Option<String> {
        lock(&self.sessions)
            .values()
            .find(|e| e.project == project && e.role == role)
            .map(|e| e.id.clone())
    }

    fn get(&self, id: &str) -> AppResult<Arc<Entry>> {
        lock(&self.sessions)
            .get(id)
            .cloned()
            .ok_or(AppError::UnknownSession)
    }

    /// The user's own input.
    pub fn write(&self, id: &str, bytes: &[u8]) -> AppResult<()> {
        let entry = self.get(id)?;
        // The terminal's binary reports are Latin-1, as on the page.
        let keys = std::str::from_utf8(bytes)
            .map(str::to_owned)
            .unwrap_or_else(|_| bytes.iter().copied().map(char::from).collect());
        entry.note(Event::Keys(keys));
        entry.session.write(bytes)
    }

    /// Everything about a terminal, as of one moment.
    pub fn look(&self, id: &str) -> AppResult<Look> {
        let entry = self.get(id)?;
        let group = entry.session.foreground_group();
        let foreground = entry.foreground_in(group);
        let (claude, agents) = entry.status_in(group);
        // The terminal's own rules see what the page sees.
        let typed = (entry.role == Role::Claude).then(|| {
            entry.output.status(foreground, claude.clone());
            let now = follow::clock().now;
            let typed = |state: &mut State, screen: Option<&str>| state.typed(now, screen);
            entry.output.with_state(typed)
        });
        let now = follow::clock().now;
        let quiet_ms = entry.output.with_state(|state, _| state.quiet_ms(now));
        Ok(Look {
            agent: entry.agent,
            quiet_ms,
            foreground,
            dir: self.cwd(id)?,
            claude,
            typed,
            agents,
        })
    }

    /// The agent's state. None: there is no way to know it here.
    pub fn claude_status(&self, id: &str) -> AppResult<Option<ClaudeStatus>> {
        let entry = self.get(id)?;
        Ok(entry.status_in(entry.session.foreground_group()).0)
    }

    /// The agent of the project's upper terminal. None without one.
    pub fn agent_in(&self, project: &str) -> Option<AgentId> {
        let id = self.session_of(project, Role::Claude)?;
        Some(self.get(&id).ok()?.agent)
    }

    /// The terminals with Kodare's hooks: (session id, project).
    pub fn hooked(&self) -> Vec<(String, String)> {
        let map = lock(&self.sessions);
        map.values()
            .filter(|e| e.hooks.is_some() && !e.session.has_exited())
            .map(|e| (e.id.clone(), e.project.clone()))
            .collect()
    }

    /// The project's terminal with an agent whose state is known, while its shell runs.
    pub fn stated(&self, project: &str) -> Option<String> {
        let map = lock(&self.sessions);
        let mut of_it = map.values().filter(|e| e.project == project);
        let known = |e: &&Arc<Entry>| {
            e.hooks.is_some() || e.stated_by(StateBy::Terminal) || e.stated_by(StateBy::Connection)
        };
        let found = of_it.find(|e| known(e) && !e.session.has_exited())?;
        Some(found.id.clone())
    }

    /// The terminals whose shell runs: (session id, project, role, the shell's pid).
    pub fn shells(&self) -> Vec<(String, String, Role, i32)> {
        lock(&self.sessions)
            .values()
            .filter(|e| !e.session.has_exited())
            .map(|e| (e.id.clone(), e.project.clone(), e.role, e.session.pid()))
            .collect()
    }

    /// The process id of the server that the terminal's agent has.
    pub fn server_of(&self, id: &str) -> Option<i32> {
        self.get(id).ok()?.connection.as_ref()?.pid()
    }

    /// The agents that the agent's hook counts in the terminal, who was told what, and when it worked.
    pub fn agents(&self, id: &str) -> AppResult<Agents> {
        Ok(self.get(id)?.agents())
    }

    /// Tells the terminal's hook what the usage rules put in force.
    pub fn set_limits(&self, id: &str, limits: &kodare_core::usage_rules::Limits) -> AppResult<()> {
        if let Some(hooks) = self.get(id)?.hooks.as_ref() {
            hooks.set_limits(limits);
        }
        Ok(())
    }

    /// For tests and diagnostics.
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

    pub fn foreground(&self, id: &str) -> AppResult<Foreground> {
        Ok(self.get(id)?.foreground())
    }

    /// Kodare's own input, only while Claude Code is the foreground program, checked right before the bytes are
    /// queued: when it has exited, nothing reaches the shell that took its place.
    pub fn write_if_claude(&self, id: &str, bytes: &[u8]) -> AppResult<()> {
        let entry = self.get(id)?;
        entry.write_if_claude(bytes)?;
        entry.note(Event::Own(String::from_utf8_lossy(bytes).into_owned()));
        Ok(())
    }

    /// Gives the terminal's Claude Code one line of Kodare's, however long that takes: not on the main thread.
    pub fn give_claude(
        &self,
        id: &str,
        line: &str,
        how: How,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), NotTyped> {
        let agent = self.get(id).map(|e| e.agent).unwrap_or_default();
        if !agent.abilities().told {
            return Err(NotTyped::new(typing::NOT_RUNNING).by(agent));
        }
        let message = uuid::Uuid::new_v4().to_string();
        typing::give(
            &ClaudeTerminal {
                manager: self,
                id,
                message,
            },
            line,
            how,
            cancelled,
        )
        .map_err(|not| not.by(agent))
    }

    /// [`PtyManager::give_claude`] for a page: `name` is its own for the line, to call it off with.
    pub fn give(
        &self,
        id: &str,
        name: &str,
        line: &str,
        kind: Kind,
        cancelled: &dyn Fn() -> bool,
    ) -> Given {
        // One that is gone is told of when the line is tried.
        let agent = self.get(id).map(|e| e.agent).unwrap_or_default();
        if !kind.takes(prompt(agent), line) {
            let why = format!("The line is {}", typing::NOT_PLAIN);
            return Given::from(Err(NotTyped::new(why)));
        }
        let called_off = Arc::new(AtomicBool::new(false));
        lock(&self.giving).insert(name.to_owned(), called_off.clone());
        let cancelled = || called_off.load(SeqCst) || cancelled();
        let given = self.give_claude(id, line, kind.how(), &cancelled);
        lock(&self.giving).remove(name);
        given.into()
    }

    /// The line is not wanted any more. One that is not on its way is passed over: it may not have come yet, so the page
    /// asks until it has its answer.
    pub fn call_off(&self, name: &str) {
        if let Some(line) = lock(&self.giving).get(name) {
            line.store(true, SeqCst);
        }
    }

    /// [`PtyManager::write_if_claude`] while new tool calls wait (`crate::typing_gate`): a question of Claude Code's
    /// cannot open under the line. False: not now, or the user has typed since `inputs` were counted; nothing was written.
    pub fn send_to_claude(&self, id: &str, bytes: &[u8], inputs: u64) -> AppResult<bool> {
        let entry = self.get(id)?;
        let hooks = entry.hooks.as_ref().ok_or_else(|| {
            AppError::Unavailable(format!(
                "{} runs without Kodare's hooks here; nothing was typed",
                entry.agent.name()
            ))
        })?;
        // The page's view of it can be a second old.
        let ready = self.claude_status(id)?.is_some_and(|s| {
            !s.unhooked && matches!(s.state, ClaudeState::Idle | ClaudeState::Busy)
        });
        if !ready || !hooks.hold() {
            return Ok(false);
        }
        if entry.output.with_state(|state, _| state.inputs()) != inputs {
            hooks.release();
            return Ok(false);
        }
        self.write_if_claude(id, bytes)
            .inspect_err(|_| hooks.release())?;
        Ok(true)
    }

    /// Has the hooks of the terminal's Claude Code tell it `message` (`crate::session_tell`), and says how it stands. An agent
    /// that Kodare has a connection to is told over that.
    pub fn tell_claude(&self, id: &str, message: Message) -> AppResult<Told> {
        let entry = self.get(id)?;
        if let Some(connection) = &entry.connection {
            return Ok(connection.tell(&message)?);
        }
        let group = entry.session.foreground_group();
        let (Some(hooks), Some(status)) = (&entry.hooks, entry.status_in(group).0) else {
            return Ok(Told::No);
        };
        let Some(wake) = wake(entry.agent) else {
            return Ok(hooks.tell(&status, message)?);
        };
        // The launcher that led the group became the agent.
        let pid = group.and_then(|group| u32::try_from(group).ok());
        let wake = |session: &str, line: &str| {
            entry.output.woken();
            wake(pid, session, line)
        };
        Ok(hooks.tell_or_wake(&status, message, wake)?)
    }

    /// Takes the message back; true when Claude Code was told already.
    pub fn untell_claude(&self, id: &str, message: &str) -> AppResult<bool> {
        let entry = self.get(id)?;
        match (&entry.hooks, &entry.connection) {
            (Some(hooks), _) => Ok(hooks.untell(message)?),
            (None, Some(connection)) => Ok(connection.untell(message)?),
            (None, None) => Ok(false),
        }
    }

    pub fn ack(&self, id: &str, bytes: u64) -> AppResult<()> {
        self.get(id)?.output.ack(bytes);
        Ok(())
    }

    /// For tests and diagnostics.
    pub fn unacknowledged(&self, id: &str) -> AppResult<u64> {
        Ok(self.get(id)?.output.unacknowledged())
    }

    pub fn project_of(&self, id: &str) -> AppResult<String> {
        Ok(self.get(id)?.project.clone())
    }

    /// Read at most once per [`CWD_CACHE`]. `None` when it is not known.
    pub fn cwd(&self, id: &str) -> AppResult<Option<PathBuf>> {
        let entry = self.get(id)?;
        if entry.session.has_exited() {
            // The pid may belong to another process by now.
            return Ok(None);
        }
        let mut cache = lock(&entry.cwd);
        if let Some((at, cwd)) = cache.as_ref() {
            if at.elapsed() < CWD_CACHE {
                return Ok(cwd.clone());
            }
        }
        let cwd = entry.session.cwd();
        *cache = Some((Instant::now(), cwd.clone()));
        Ok(cwd)
    }

    /// For tests and diagnostics.
    pub fn pid(&self, id: &str) -> AppResult<i32> {
        Ok(self.get(id)?.session.pid())
    }

    pub fn kill(&self, id: &str) -> AppResult<()> {
        let entry = lock(&self.sessions)
            .remove(id)
            .ok_or(AppError::UnknownSession)?;
        entry.closed(true);
        entry.kill();
        Ok(())
    }

    pub fn kill_project(&self, project: &str) {
        let removed: Vec<Arc<Entry>> = {
            let mut map = lock(&self.sessions);
            let ids: Vec<String> = map
                .values()
                .filter(|e| e.project == project)
                .map(|e| e.id.clone())
                .collect();
            ids.iter().filter_map(|k| map.remove(k)).collect()
        };
        for e in removed {
            e.closed(true);
            e.kill();
        }
    }

    /// Kills every session and waits (at most [`KILL_GRACE`]) before the final SIGKILL, so nothing survives even when
    /// the process exits right afterwards; then until each page was told, as long at most. The lock is released first, and each session is marked, so its `Drop` does
    /// not signal again.
    pub fn kill_all(&self) {
        let all: Vec<Arc<Entry>> = lock(&self.sessions).drain().map(|(_, e)| e).collect();
        if all.is_empty() {
            return;
        }
        let plans: Vec<KillPlan> = all.iter().map(|e| e.session.kill_plan()).collect();
        for plan in &plans {
            plan.hangup();
        }
        let servers: Vec<&Connection> = all.iter().filter_map(|e| e.connection.as_ref()).collect();
        for server in &servers {
            server.end();
        }
        let left = || {
            plans.iter().any(|p| !p.remaining().is_empty())
                || servers.iter().any(|s| !s.has_ended())
        };
        let deadline = Instant::now() + KILL_GRACE;
        while Instant::now() < deadline && left() {
            std::thread::sleep(KILL_POLL);
        }
        for plan in &plans {
            plan.finish();
        }
        for server in &servers {
            server.kill();
        }
        // Told by threads of their own, which would end with the process.
        let deadline = Instant::now() + KILL_GRACE;
        for entry in &all {
            entry.output.wait_for_exit(deadline);
        }
    }

    /// [`PtyManager::kill_all`] when Kodare closes: what the user detached from the terminals goes on without it.
    /// `asked`: the user closed it, not the end of the desktop session.
    pub fn close(&self, asked: bool) {
        let all: Vec<Arc<Entry>> = lock(&self.sessions).values().cloned().collect();
        for entry in all {
            entry.closed(asked);
        }
        self.kill_all();
        if let Some((group, _)) = &self.scopes {
            group.let_go();
        }
    }

    /// For tests.
    pub fn len(&self) -> usize {
        lock(&self.sessions).len()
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
