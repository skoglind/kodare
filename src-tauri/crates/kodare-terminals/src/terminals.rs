//! The terminals of the open projects, wherever they run: in this process, or in the service that outlives it
//! (`service`). The app knows no difference. Which way it is is settled at the first terminal and stays so until Kodare
//! ends: a service that cannot be had leaves the terminals here, with the reason for the user.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};

use kodare_core::agent::AgentId;
use kodare_core::sync::lock;
use kodare_core::usage_rules::Limits;
use uuid::Uuid;

use crate::error::AppResult;
use crate::platform::terminal_scope::Group;
use crate::pty::claude_input::state::Typed;
use crate::pty::claude_input::typing::{Given, Kind, NotTyped, NOT_RUNNING};
use crate::pty::hooks::ClaudeStatus;
use crate::pty::manager::{Foreground, MemoryKill, PtyManager, Role, SpawnResult};
use crate::pty::session::SessionEvent;
use crate::pty::start::{self, App, Ask, Project};
use crate::service::messages::ProjectRef;
use crate::terminal_gate::TerminalGate;
use crate::usage_rules_hook::Agents;

#[cfg(target_os = "linux")]
use crate::agent;
#[cfg(target_os = "linux")]
use remote::Remote;

/// How a terminal stands.
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    pub session: String,
    /// This opening of it.
    pub project: String,
    pub foreground: Foreground,
    /// The shell's folder.
    pub dir: Option<PathBuf>,
    pub claude: Option<ClaudeStatus>,
    pub typed: Option<Typed>,
    /// Since its last output; None: a service of an earlier version does not say.
    pub quiet_ms: Option<i64>,
}

/// Where the terminals run, for Settings.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Place {
    /// In this process.
    Here,
    /// A service is wanted, and none was needed yet.
    Later,
    Service {
        build: String,
        pid: u32,
        /// In a unit of its own; else what ends Kodare may end it too.
        apart: bool,
    },
    /// In this process, as the service could not be had.
    Failed { why: String },
}

/// Terminals in the service of a project that is not open in this window.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Unseen {
    pub folder: String,
    pub sessions: Vec<String>,
    /// What goes on there, in words.
    pub doing: String,
}

/// The projects this window has open, by their id in it.
#[derive(Default)]
struct Projects(Mutex<HashMap<String, ProjectRef>>);

#[cfg(target_os = "linux")]
impl Projects {
    fn get(&self, id: &str) -> Option<ProjectRef> {
        lock(&self.0).get(id).cloned()
    }

    fn id_of(&self, project: &ProjectRef) -> Option<String> {
        let open = lock(&self.0);
        let found = open.iter().find(|(_, p)| *p == project);
        found.map(|(id, _)| id.clone())
    }
}

pub struct Terminals {
    own: Arc<PtyManager>,
    projects: Arc<Projects>,
    #[cfg(target_os = "linux")]
    remote: Option<Remote>,
}

/// `$call` on the service's side when the terminals run there, else on this process's.
macro_rules! either {
    ($self:ident, $there:ident => $remote:expr, $own:expr) => {{
        #[cfg(target_os = "linux")]
        if let Some($there) = $self.remote.as_ref().filter(|r| r.is_used()) {
            return $remote;
        }
        $own
    }};
}

const WANTED_MS: std::time::Duration = std::time::Duration::from_millis(100);

/// Calls the line off when it is not wanted any more, again and again until it is answered: it may not have come yet.
pub fn while_wanted<T>(
    wanted: &(dyn Fn() -> bool + Sync),
    call_off: &(dyn Fn() -> AppResult<()> + Sync),
    give: impl FnOnce() -> T,
) -> T {
    std::thread::scope(|threads| {
        let (_given, on_its_way) = std::sync::mpsc::channel::<()>();
        threads.spawn(move || {
            while on_its_way.recv_timeout(WANTED_MS) == Err(RecvTimeoutError::Timeout) {
                if !wanted() {
                    let _ = call_off();
                }
            }
        });
        give()
    })
}

impl Terminals {
    /// In this process, each in a scope of `group`.
    pub fn here(group: Group, killed: impl Fn(MemoryKill) + Send + Sync + 'static) -> Self {
        Self::over(Arc::new(PtyManager::in_scopes(group, killed)))
    }

    /// In this process.
    pub fn over(own: Arc<PtyManager>) -> Self {
        Terminals {
            own,
            projects: Default::default(),
            #[cfg(target_os = "linux")]
            remote: None,
        }
    }

    /// A service that runs already is used whatever the user wants now: it has terminals. `wanted`: one is started when
    /// there is none.
    #[cfg(target_os = "linux")]
    pub fn with_service(
        mut self,
        launch: Result<crate::service::launch::Launch, String>,
        wanted: bool,
        killed: impl Fn(MemoryKill) + Send + Sync + 'static,
    ) -> Self {
        self.remote = Remote::new(launch, wanted, self.projects.clone(), killed);
        self
    }

    pub fn place(&self) -> Place {
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            return remote.place();
        }
        Place::Here
    }

    pub fn unseen(&self) -> Vec<Unseen> {
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            return remote.unseen();
        }
        Vec::new()
    }

    /// Those of `sessions` that are still unseen: a project that was opened meanwhile keeps its own.
    pub fn end_unseen(&self, sessions: &[String]) -> AppResult<()> {
        let unseen = self.unseen().into_iter().flat_map(|u| u.sessions);
        for session in unseen.filter(|s| sessions.contains(s)) {
            self.kill(&session)?;
        }
        Ok(())
    }

    /// The project is open in this window: its terminals in the service are this window's.
    pub fn know(&self, id: &str, uuid: Uuid, root: &Path) {
        lock(&self.projects.0).insert(id.to_owned(), ProjectRef::new(uuid, root));
    }

    /// [`start::start`]
    pub fn start(
        &self,
        gate: &TerminalGate,
        project: Project<'_>,
        ask: Ask,
        app: App<'_>,
        on_event: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<SpawnResult> {
        self.know(project.id, *project.uuid, project.root);
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            if let Some(client) = remote.leading_or_start()? {
                let started = remote::start(&client, gate, project, ask, app, on_event);
                remote.look_again();
                return started;
            }
        }
        start::start(&self.own, gate, project, ask, app, on_event)
    }

    /// [`PtyManager::attach`]
    pub fn attach(
        &self,
        project: &str,
        role: Role,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<Option<SpawnResult>> {
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            // Also a service from before: a window that crashed left it.
            if let Some(client) = remote.leading()? {
                return match self.projects.get(project) {
                    Some(project) => client.attach(project, role, sink),
                    None => Ok(None),
                };
            }
        }
        Ok(self.own.attach(project, role, sink))
    }

    pub fn page_gone(&self) {
        either!(
            self,
            there => if let Ok(client) = there.client() {
                client.page_gone();
            },
            self.own.page_gone()
        )
    }

    pub fn kill_project(&self, project: &str) {
        let known = lock(&self.projects.0).remove(project);
        #[cfg(target_os = "linux")]
        if let (Some(remote), Some(project)) = (&self.remote, &known) {
            if remote.was_led() {
                return remote.close_project(project);
            }
        }
        let _ = known;
        self.own.kill_project(project);
    }

    /// At the close the user asked for, the terminals of these projects go on in the service. The last call counts; without
    /// one (a page that hangs) those go on whose settings say so.
    pub fn keep(&self, projects: &[String]) {
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            remote.keep(projects);
        }
        #[cfg(not(target_os = "linux"))]
        let _ = projects;
    }

    /// Kodare closes: every terminal ends but those to [`Self::keep`]. `asked`: the user closed it, not the end of the
    /// desktop session, at which all end.
    pub fn close(&self, asked: bool) {
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            remote.close(asked);
        }
        self.own.close(asked);
    }

    pub fn write(&self, id: &str, bytes: &[u8]) -> AppResult<()> {
        either!(self, there => there.client()?.write(id, bytes), self.own.write(id, bytes))
    }

    /// [`PtyManager::give`]
    pub fn give(&self, id: &str, name: &str, line: &str, kind: Kind) -> AppResult<Given> {
        either!(
            self,
            there => there.client()?.give(id, name, line, kind),
            Ok(self.own.give(id, name, line, kind, &|| false))
        )
    }

    /// [`PtyManager::call_off`]
    pub fn call_off(&self, name: &str) -> AppResult<()> {
        either!(self, there => there.client()?.call_off(name), {
            self.own.call_off(name);
            Ok(())
        })
    }

    /// [`Self::give`] for this program's own lines: called off when `wanted` ends.
    pub fn give_while(
        &self,
        id: &str,
        line: &str,
        kind: Kind,
        wanted: &(dyn Fn() -> bool + Sync),
    ) -> AppResult<Given> {
        let name = Uuid::new_v4().to_string();
        while_wanted(wanted, &|| self.call_off(&name), || {
            self.give(id, &name, line, kind)
        })
    }

    /// The project's terminal with an agent whose state is known.
    pub fn stated(&self, project: &str) -> Option<String> {
        either!(
            self,
            there => {
                let mut open = there.open_ones().into_iter();
                let found = open.find(|(p, t)| p == project && t.claude.is_some());
                found.map(|(_, t)| t.session)
            },
            self.own.stated(project)
        )
    }

    /// [`Self::stated`], while the agent is in front in it.
    pub fn claude_of(&self, project: &str) -> Option<Status> {
        let session = self.stated(project)?;
        let status = self.statuses(&[session]).ok()?.pop()?;
        (status.foreground == Foreground::Claude).then_some(status)
    }

    /// Gives [`Self::claude_of`] a line, unless it is `cancelled` first.
    pub fn tell_claude(
        &self,
        project: &str,
        line: &str,
        kind: Kind,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<(), NotTyped> {
        let status = self.claude_of(project);
        let gone = || NotTyped::new(NOT_RUNNING).by(self.agent_in(project).unwrap_or_default());
        let terminal = status.ok_or_else(gone)?.session;
        let given = self.give_while(&terminal, line, kind, &|| !cancelled());
        given.map_err(|e| NotTyped::new(e.to_string()))?.result()
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> AppResult<()> {
        either!(
            self,
            there => there.client()?.resize(id, cols, rows),
            self.own.resize(id, cols, rows)
        )
    }

    pub fn kill(&self, id: &str) -> AppResult<()> {
        either!(
            self,
            there => {
                let killed = there.client()?.kill(id);
                there.look_again();
                killed
            },
            self.own.kill(id)
        )
    }

    pub fn ack(&self, id: &str, bytes: u64) -> AppResult<()> {
        either!(self, there => there.client()?.ack(id, bytes), self.own.ack(id, bytes))
    }

    pub fn clear(&self, id: &str) -> AppResult<()> {
        either!(self, there => there.client()?.clear(id), self.own.clear(id))
    }

    pub fn set_limits(&self, id: &str, limits: &Limits) -> AppResult<()> {
        either!(
            self,
            there => there.client()?.set_limits(id, limits),
            self.own.set_limits(id, limits)
        )
    }

    pub fn session_of(&self, project: &str, role: Role) -> Option<String> {
        either!(
            self,
            there => {
                let project = self.projects.get(project)?;
                let all = there.listed_now().ok()?;
                let found = all.iter().find(|t| t.project == project && t.role == role);
                found.map(|t| t.session.clone())
            },
            self.own.session_of(project, role)
        )
    }

    /// Whether [`Self::attach`] would find one.
    pub fn runs(&self, project: &str, role: Role) -> bool {
        #[cfg(target_os = "linux")]
        if let Some(remote) = &self.remote {
            // Finds the service that runs from before.
            let _ = remote.leading();
        }
        self.session_of(project, role).is_some()
    }

    /// The file name of the session's shell.
    pub fn program(&self, id: &str) -> AppResult<String> {
        either!(self, there => Ok(there.one(id)?.program), self.own.program(id))
    }

    /// Now: something may be typed on it.
    pub fn foreground(&self, id: &str) -> AppResult<Foreground> {
        either!(self, there => Ok(there.one_now(id)?.foreground), self.own.foreground(id))
    }

    /// None when it is not known.
    pub fn cwd(&self, id: &str) -> AppResult<Option<PathBuf>> {
        either!(
            self,
            there => Ok(there.one(id)?.dir.and_then(|d| d.os()).map(PathBuf::from)),
            self.own.cwd(id)
        )
    }

    /// Of those that are asked for and still there; the terminals' own rules see what the page sees.
    pub fn statuses(&self, ids: &[String]) -> AppResult<Vec<Status>> {
        either!(
            self,
            there => {
                let all = there.listed_lately()?;
                let of = |id: &String| {
                    let t = all.iter().find(|t| t.session == *id)?;
                    Some(Status {
                        session: id.clone(),
                        project: self.projects.id_of(&t.project)?,
                        foreground: t.foreground,
                        dir: t.dir.clone().and_then(|d| d.os()).map(PathBuf::from),
                        claude: t.claude.clone(),
                        typed: t.typed.clone(),
                        quiet_ms: t.quiet_ms,
                    })
                };
                Ok(ids.iter().filter_map(of).collect())
            },
            {
                let of = |id: &String| {
                    let look = self.own.look(id).ok()?;
                    Some(Status {
                        session: id.clone(),
                        project: self.own.project_of(id).ok()?,
                        foreground: look.foreground,
                        dir: look.dir,
                        claude: look.claude,
                        typed: look.typed,
                        quiet_ms: Some(look.quiet_ms),
                    })
                };
                Ok(ids.iter().filter_map(of).collect())
            }
        )
    }

    pub fn claude_status(&self, id: &str) -> AppResult<Option<ClaudeStatus>> {
        either!(self, there => Ok(there.one(id)?.claude), self.own.claude_status(id))
    }

    pub fn agents(&self, id: &str) -> AppResult<Agents> {
        either!(self, there => Ok(there.one(id)?.agents), self.own.agents(id))
    }

    /// The agent of the project's upper terminal. None without one.
    pub fn agent_in(&self, project: &str) -> Option<AgentId> {
        either!(
            self,
            there => there
                .open_ones()
                .into_iter()
                .find(|(p, t)| p == project && t.role == Role::Claude)
                .map(|(_, t)| t.agent),
            self.own.agent_in(project)
        )
    }

    /// The terminals with Kodare's hooks: (session id, project).
    pub fn hooked(&self) -> Vec<(String, String)> {
        either!(
            self,
            there => there
                .open_ones()
                .into_iter()
                .filter(|(_, t)| t.claude.is_some() && agent::takes_hooks(t.agent))
                .map(|(project, t)| (t.session, project))
                .collect(),
            self.own.hooked()
        )
    }

    /// By session id, the process ids of the servers that agents have.
    pub fn servers(&self) -> HashMap<String, i32> {
        either!(
            self,
            there => there
                .open_ones()
                .into_iter()
                .filter_map(|(_, t)| Some((t.session, t.server?)))
                .collect(),
            self.own
                .shells()
                .into_iter()
                .filter_map(|(id, ..)| Some((id.clone(), self.own.server_of(&id)?)))
                .collect()
        )
    }

    /// The terminals whose shell runs: (session id, project, role, the shell's pid).
    pub fn shells(&self) -> Vec<(String, String, Role, i32)> {
        either!(
            self,
            there => there
                .open_ones()
                .into_iter()
                .map(|(project, t)| (t.session, project, t.role, t.pid))
                .collect(),
            self.own.shells()
        )
    }
}

#[cfg(target_os = "linux")]
mod remote {
    use std::io;
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
    use std::sync::{Arc, Mutex, MutexGuard};
    use std::time::{Duration, Instant};

    use kodare_core::settings::{self, OnClose};
    use kodare_core::sync::lock;

    use super::{Place, Projects, Unseen};
    use crate::error::{AppError, AppResult};
    use crate::pty::manager::{MemoryKill, Role, SpawnResult};
    use crate::pty::session::SessionEvent;
    use crate::pty::start::{self, App, Ask, Environment, Project, Resume};
    use crate::service::client::{Client, News};
    use crate::service::doing::by_project;
    use crate::service::launch::Launch;
    use crate::service::messages::{Listed, ProjectRef};
    use crate::terminal_gate::{self, TerminalGate};

    /// For a look that several questions of one moment share.
    const LOOK: Duration = Duration::from_millis(200);

    type Killed = Arc<dyn Fn(MemoryKill) + Send + Sync>;
    type Look = Option<(Instant, Arc<Vec<Listed>>)>;

    enum State {
        /// Nobody has needed the terminals yet.
        New,
        /// None was there; one is started for the next terminal.
        None,
        On(Arc<Client>),
        /// For good: some of the terminals run in this process.
        Off(Off),
    }

    struct Off {
        why: String,
        /// One is there, too slow to answer: it may have terminals.
        silent: bool,
    }

    pub(super) struct Remote {
        launch: Option<Launch>,
        wanted: bool,
        projects: Arc<Projects>,
        killed: Killed,
        state: Mutex<State>,
        /// Apart: the main thread asks for the state while a service starts.
        starting: Mutex<()>,
        look: Mutex<Look>,
        closing: Arc<AtomicBool>,
        keep: Mutex<Option<Vec<ProjectRef>>>,
    }

    impl Remote {
        /// None: this Kodare cannot have a service, and none is wanted.
        pub(super) fn new(
            launch: Result<Launch, String>,
            wanted: bool,
            projects: Arc<Projects>,
            killed: impl Fn(MemoryKill) + Send + Sync + 'static,
        ) -> Option<Self> {
            let (launch, state) = match launch {
                Ok(launch) => (Some(launch), State::New),
                Err(why) if wanted => (None, State::Off(Off { why, silent: false })),
                Err(_) => return None,
            };
            Some(Remote {
                launch,
                wanted,
                projects,
                killed: Arc::new(killed),
                state: Mutex::new(state),
                starting: Mutex::default(),
                look: Mutex::default(),
                closing: Arc::default(),
                keep: Mutex::default(),
            })
        }

        pub(super) fn place(&self) -> Place {
            match &*lock(&self.state) {
                State::On(client) if !client.is_gone() => Place::Service {
                    build: client.build.clone(),
                    pid: client.pid,
                    apart: !crate::platform::terminal_scope::shares_our_unit(client.pid),
                },
                State::Off(off) if self.wanted => Place::Failed {
                    why: off.why.clone(),
                },
                State::New | State::None | State::On(_) if self.wanted => Place::Later,
                _ => Place::Here,
            }
        }

        fn news(&self) -> impl Fn(News) + Send + Clone + 'static {
            let (projects, killed) = (self.projects.clone(), self.killed.clone());
            let closing = self.closing.clone();
            move |news| match news {
                News::MemoryKill {
                    session,
                    project,
                    role,
                    programs,
                } => {
                    if let Some(project) = projects.id_of(&project) {
                        killed(MemoryKill {
                            session_id: session,
                            project,
                            role,
                            programs,
                        });
                    }
                }
                News::Led { by } => crate::diag_warn!(
                    "service",
                    "kodare: another Kodare window, process {by}, has taken over the terminals"
                ),
                News::Gone if closing.load(SeqCst) => {}
                News::Gone => {
                    crate::diag_warn!(
                        "service",
                        "kodare: the connection to the terminals' service has ended"
                    )
                }
            }
        }

        /// What is known now, without waiting: also for the main thread.
        fn used(&self) -> Option<Arc<Client>> {
            match &*lock(&self.state) {
                State::On(client) if !client.is_gone() => Some(client.clone()),
                _ => None,
            }
        }

        /// The service that is there, looked for when none is known: one from before, or the same one when only the
        /// connection was lost. `_turn`: held meanwhile, apart from the state.
        fn look(&self, _turn: &MutexGuard<'_, ()>) -> Option<Arc<Client>> {
            if let Some(client) = self.used() {
                return Some(client);
            }
            if matches!(*lock(&self.state), State::Off(_)) {
                return None;
            }
            let launch = self.launch.as_ref()?;
            let find = || match launch.find(self.news()) {
                Ok(None) => Some(State::None),
                Ok(Some(client)) => self.led(client),
                Err(e) => Some(self.unanswered(&e)),
            };
            // One that ends just now is looked for once more: then it is gone.
            let state = find().or_else(find);
            *lock(&self.state) = state.unwrap_or(State::None);
            self.used()
        }

        /// As [`Self::look`], and this window has the terminals: again, when another one had them and is gone.
        pub(super) fn leading(&self) -> AppResult<Option<Arc<Client>>> {
            self.lead_of(self.look(&lock(&self.starting)))
        }

        fn lead_of(&self, client: Option<Arc<Client>>) -> AppResult<Option<Arc<Client>>> {
            if let Some(client) = client.as_ref().filter(|c| !c.leads()) {
                client.lead_if_free()?;
            }
            Ok(client)
        }

        /// None: the service hung up, as one does that is about to end.
        fn led(&self, client: Client) -> Option<State> {
            if !client.speaks {
                return Some(self.off(format!(
                    "terminals of Kodare {} still run in its service (kodare --service stop ends them)",
                    client.build
                )));
            }
            match client.lead() {
                Ok(()) => Some(State::On(Arc::new(client))),
                Err(_) if client.is_gone() => None,
                Err(e) => Some(self.off(e.to_string())),
            }
        }

        fn off(&self, why: String) -> State {
            self.off_as(Off { why, silent: false })
        }

        fn unanswered(&self, e: &io::Error) -> State {
            self.off_as(Off {
                why: e.to_string(),
                silent: matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ),
            })
        }

        fn off_as(&self, off: Off) -> State {
            let why = &off.why;
            crate::diag_warn!(
                "service",
                "kodare: the terminals run in Kodare itself: {why}"
            );
            State::Off(off)
        }

        /// One that was too slow before, asked once more; only when no other window has it.
        fn silent(&self) -> AppResult<Option<Arc<Client>>> {
            let _turn = lock(&self.starting);
            let silent = matches!(&*lock(&self.state), State::Off(off) if off.silent);
            let Some(launch) = self.launch.as_ref().filter(|_| silent) else {
                return Ok(None);
            };
            let found = launch.find(self.news());
            let found = found.map_err(|e| AppError::Unavailable(e.to_string()))?;
            // The terminals of another version are left to it.
            let Some(client) = found.filter(|c| c.speaks) else {
                return Ok(None);
            };
            client.lead_if_free()?;
            Ok(Some(Arc::new(client)))
        }

        /// Also of a service this window has not needed yet.
        pub(super) fn unseen(&self) -> Vec<Unseen> {
            let Ok(Some(client)) = self.leading() else {
                return Vec::new();
            };
            let mut all = client.list().unwrap_or_default();
            all.retain(|t| self.projects.id_of(&t.project).is_none());
            let each = by_project(&all).into_iter().map(|of| Unseen {
                doing: of.said(),
                sessions: of.terminals.iter().map(|t| t.session.clone()).collect(),
                folder: of.folder,
            });
            each.collect()
        }

        /// Also when the connection was lost since. Else its terminals are another window's.
        pub(super) fn was_led(&self) -> bool {
            matches!(*lock(&self.state), State::On(_))
        }

        /// Looks for the service again when only the connection was lost.
        pub(super) fn close_project(&self, project: &ProjectRef) {
            let ended = self.leading().and_then(|there| match there {
                Some(client) => client.close_project(project.clone()),
                // It has ended, and its terminals with it.
                None => Ok(()),
            });
            if let Err(e) = ended {
                crate::diag_warn!(
                    "service",
                    "kodare: a project's terminals were not ended: {e}"
                );
            }
            self.look_again();
        }

        pub(super) fn is_used(&self) -> bool {
            self.used().is_some()
        }

        pub(super) fn client(&self) -> AppResult<Arc<Client>> {
            self.used().ok_or(AppError::UnknownSession)
        }

        /// For a new terminal. None: it starts in this process, and so do all that follow.
        pub(super) fn leading_or_start(&self) -> AppResult<Option<Arc<Client>>> {
            let turn = lock(&self.starting);
            if let Some(client) = self.look(&turn) {
                return self.lead_of(Some(client));
            }
            if matches!(*lock(&self.state), State::Off(_)) {
                return Ok(None);
            }
            let state = match self.launch.as_ref().filter(|_| self.wanted) {
                None => State::Off(Off {
                    why: String::new(),
                    silent: false,
                }),
                Some(launch) => match launch.start(self.news()) {
                    Ok(client) => {
                        let led = self.led(client);
                        led.unwrap_or_else(|| {
                            self.off("the terminals' service ended at once".into())
                        })
                    }
                    Err(e) => self.unanswered(&e),
                },
            };
            *lock(&self.state) = state;
            Ok(self.used())
        }

        /// Also a service this window has not needed, or whose connection was lost: closing Kodare ends its terminals,
        /// unless another window has them.
        pub(super) fn keep(&self, projects: &[String]) {
            let known = projects.iter().filter_map(|id| self.projects.get(id));
            *lock(&self.keep) = Some(known.collect());
        }

        fn kept_by_settings(&self) -> Vec<ProjectRef> {
            let config = kodare_core::xdg::config_dir();
            let mut open: Vec<ProjectRef> = lock(&self.projects.0).values().cloned().collect();
            open.retain(|project| {
                let loaded = settings::load(config.as_deref(), project.root().as_deref());
                loaded.settings.terminal.on_close == OnClose::Keep
            });
            open
        }

        /// A service of before an update does not know a close that keeps some: only this window's others end then.
        fn close_but(&self, client: &Client, keep: Vec<ProjectRef>) -> AppResult<()> {
            let Err(e) = client.close(keep.clone()) else {
                return Ok(());
            };
            if keep.is_empty() {
                return client.stop(true);
            }
            crate::diag_warn!("service", "kodare: each project is closed by itself: {e}");
            let open: Vec<ProjectRef> = lock(&self.projects.0).values().cloned().collect();
            for project in open.into_iter().filter(|p| !keep.contains(p)) {
                client.close_project(project)?;
            }
            Ok(())
        }

        pub(super) fn close(&self, asked: bool) {
            self.closing.store(true, SeqCst);
            let there = match self.leading() {
                Ok(None) => self.silent(),
                found => found,
            };
            let ended = match there {
                Ok(Some(client)) if asked => {
                    let told = lock(&self.keep).take();
                    let keep = told.unwrap_or_else(|| self.kept_by_settings());
                    self.close_but(&client, keep)
                }
                Ok(Some(client)) => client.stop(false),
                Ok(None) => return,
                Err(e) => Err(e),
            };
            if let Err(e) = ended {
                crate::diag_warn!(
                    "service",
                    "kodare: the terminals' service was not ended: {e}"
                );
            }
        }

        /// A terminal has begun or ended.
        pub(super) fn look_again(&self) {
            *lock(&self.look) = None;
        }

        fn listed(&self, within: Duration) -> AppResult<Arc<Vec<Listed>>> {
            let client = self.client()?;
            let mut look = lock(&self.look);
            if let Some((_, all)) = look.as_ref().filter(|(at, _)| at.elapsed() < within) {
                return Ok(all.clone());
            }
            let all = Arc::new(client.list()?);
            *look = Some((Instant::now(), all.clone()));
            Ok(all)
        }

        pub(super) fn listed_now(&self) -> AppResult<Arc<Vec<Listed>>> {
            self.listed(Duration::ZERO)
        }

        /// One list for all who look within [`LOOK`].
        pub(super) fn listed_lately(&self) -> AppResult<Arc<Vec<Listed>>> {
            self.listed(LOOK)
        }

        fn find(&self, id: &str, within: Duration) -> AppResult<Listed> {
            let all = self.listed(within)?;
            let found = all.iter().find(|t| t.session == id);
            found.cloned().ok_or(AppError::UnknownSession)
        }

        pub(super) fn one(&self, id: &str) -> AppResult<Listed> {
            self.find(id, LOOK)
        }

        pub(super) fn one_now(&self, id: &str) -> AppResult<Listed> {
            self.find(id, Duration::ZERO)
        }

        /// Of the projects that this window has open, with the project's id.
        pub(super) fn open_ones(&self) -> Vec<(String, Listed)> {
            let all = self.listed(LOOK).unwrap_or_default();
            all.iter()
                .filter_map(|t| Some((self.projects.id_of(&t.project)?, t.clone())))
                .collect()
        }
    }

    pub(super) fn start(
        client: &Client,
        gate: &TerminalGate,
        project: Project<'_>,
        ask: Ask,
        app: App<'_>,
        on_event: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<SpawnResult> {
        let config = kodare_core::paths::config_dir();
        // The service asks the same; here nothing of the project is read before.
        terminal_gate::check(config.as_deref(), project.uuid, project.root, gate)?;
        let resume = if ask.role == Role::Claude && ask.prompt.is_none() {
            let folder = start::folder(project, &ask);
            let folder = folder.strip_prefix(project.root).unwrap_or(&folder);
            (app.worklog)(project.root, project.uuid, folder)
        } else {
            Resume::default()
        };
        let own = Environment::own();
        let started = client.start(
            ProjectRef::new(*project.uuid, project.root),
            ask,
            resume,
            app.environment.unwrap_or(&own),
            gate.started(project.root),
            on_event,
        )?;
        // The project may have been closed while the shell started.
        if !(app.open)() {
            let _ = client.kill(&started.session_id);
            return Err(AppError::UnknownProject);
        }
        Ok(started)
    }
}
