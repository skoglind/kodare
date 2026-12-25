//! The service: it owns the terminals and serves the windows. One window leads, and only that one types, starts and ends;
//! another may list, and take the lead. A window that goes away, whatever the reason, ends nothing.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

use kodare_core::sync::lock;

use super::door::{below, Door, Peer};
use super::frame::{Frame, FrameError};
use super::known::Kodare;
use super::link::Link;
use super::messages::{
    control, Answer, Asked, Away, Hello, Listed, NoRequest, ProjectRef, Request, Said, Variable,
    TURNED_AWAY,
};
use super::saving;
use super::tray::face::Now;
use crate::error::{AppError, AppResult};
use crate::platform::process;
use crate::platform::terminal_scope::Group;
use crate::pty::manager::{MemoryKill, PtyManager, Role};
use crate::pty::session::SessionEvent;
use crate::pty::start::{self, App, Ask, Environment, Project, Resume};
use crate::terminal_gate::TerminalGate;
use crate::terminals::Terminals;

/// At a time. There is one Kodare, and perhaps one that hangs.
const MAX_WINDOWS: usize = 8;
/// Requests of one window that are not answered yet.
const MAX_ASKED: usize = 64;
/// For the other side's first message.
const HELLO_WITHIN: Duration = Duration::from_secs(5);
/// With no terminal and no window, before the service ends.
pub const IDLE: Duration = Duration::from_secs(10);

/// Until a window leads.
const MAX_KEPT: usize = 100;
static KEPT: Mutex<VecDeque<(String, String)>> = Mutex::new(VecDeque::new());

/// Where the service's warnings go: to Kodare's own log, by the window. Its stderr has them too.
pub fn keep_warning(source: &str, message: &str) {
    let mut kept = lock(&KEPT);
    kept.push_back((source.to_owned(), message.to_owned()));
    if kept.len() > MAX_KEPT {
        kept.pop_front();
    }
}

/// Which terminal each channel is, once its window was given the screen: before that nothing typed can be an answer to what
/// is on it.
type Channels = Arc<Mutex<HashMap<u32, String>>>;

struct Lead {
    window: u64,
    pid: u32,
    link: Link,
    channels: Channels,
}

type Leading = Arc<Mutex<Option<Lead>>>;
type Killed = Arc<Mutex<VecDeque<MemoryKill>>>;

#[derive(Default)]
struct Life {
    /// When there was last something to be there for.
    busy: Option<Instant>,
    stopped: bool,
}

/// Who holds more than one of its locks takes them in this order: `turns`' own, `ruling`, `life`, `leading`, then one of
/// the others; the terminals' own come last.
pub struct Service {
    terminals: Arc<PtyManager>,
    /// Held while the usage rules are kept here, and by a window that takes the lead: never both.
    ruling: RwLock<()>,
    /// Windows that wait for it: what is under way here gives way.
    coming: AtomicUsize,
    gate: TerminalGate,
    build: String,
    /// The only program a window may be.
    kodare: Arc<Kodare>,
    leading: Leading,
    /// Set with `leading` held, and for good: no window is let in any more.
    ending: AtomicBool,
    /// One for each project and role: a terminal is started or given away by one window at a time.
    turns: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    windows: AtomicUsize,
    numbers: AtomicU64,
    life: Mutex<Life>,
    ended: Condvar,
    /// While Claude Code saves its status before the end; set: no longer waited for.
    saving: Mutex<Option<Arc<AtomicBool>>>,
    saved: Condvar,
    /// Projects the user let go on without a window, until one has them again.
    kept: Mutex<HashSet<String>>,
    /// What the kernel ended while no window led, until one asks for a terminal of the project.
    killed: Killed,
    /// A window closed and left some: not yet told.
    left: AtomicBool,
}

/// The manager's name for a project: the same for every window.
fn key(project: &ProjectRef) -> String {
    serde_json::to_string(project).unwrap_or_default()
}

pub(super) fn project_of(key: &str) -> Option<ProjectRef> {
    serde_json::from_str(key).ok()
}

impl Service {
    /// `group`: the terminals' scopes; None: they run in this process's own unit.
    pub fn new(build: &str, kodare: Arc<Kodare>, group: Option<Group>) -> Arc<Self> {
        let leading = Leading::default();
        let unheard = Killed::default();
        let (told, kept) = (leading.clone(), unheard.clone());
        let killed = move |kill: MemoryKill| match &*lock(&told) {
            Some(lead) => tell_kill(&lead.link, kill),
            None => {
                crate::diag_warn!(
                    "service",
                    "kodare: the computer ran out of memory while no window was open; Linux ended {:?} in a terminal",
                    kill.programs
                );
                let mut kept = lock(&kept);
                kept.push_back(kill);
                if kept.len() > MAX_KEPT {
                    kept.pop_front();
                }
            }
        };
        Arc::new(Service {
            ruling: RwLock::default(),
            coming: AtomicUsize::new(0),
            terminals: Arc::new(match group {
                Some(group) => PtyManager::in_scopes(group, killed),
                None => PtyManager::default(),
            }),
            gate: TerminalGate::default(),
            build: build.to_owned(),
            kodare,
            leading,
            ending: AtomicBool::default(),
            turns: Mutex::default(),
            windows: AtomicUsize::new(0),
            numbers: AtomicU64::new(1),
            life: Mutex::default(),
            ended: Condvar::new(),
            saving: Mutex::default(),
            saved: Condvar::new(),
            kept: Mutex::default(),
            killed: unheard,
            left: AtomicBool::default(),
        })
    }

    /// Serves until it is told to stop, or nothing has been there for `idle`.
    pub fn run(self: &Arc<Self>, door: Door, idle: Duration) {
        lock(&self.life).busy = Some(Instant::now());
        let door = Arc::new(door);
        let (service, open) = (self.clone(), door.clone());
        let accept = move || loop {
            match open.accept() {
                Ok(stream) => service.clone().welcome(stream),
                Err(_) if lock(&service.life).stopped => return,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                // Too many open files, say: not in a loop that takes a whole core.
                Err(e) => {
                    crate::diag_warn!("service", "kodare: no window was let in: {e}");
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
        };
        let started = std::thread::Builder::new()
            .name("kodare-service-door".into())
            .spawn(accept);
        if let Err(e) = started {
            crate::diag_warn!("service", "kodare: the service cannot listen: {e}");
            return;
        }
        let mut unneeded = false;
        let mut life = lock(&self.life);
        while !life.stopped {
            self.report();
            let look = idle.min(Duration::from_secs(1));
            life = self
                .ended
                .wait_timeout(life, look)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
            if self.windows.load(Ordering::SeqCst) > 0 || !self.terminals.shells().is_empty() {
                life.busy = Some(Instant::now());
            } else if life.busy.is_none_or(|at| at.elapsed() >= idle) {
                unneeded = self.ends_unneeded();
                life.stopped = unneeded;
            }
        }
        drop(life);
        if unneeded {
            // What the user has detached goes on without the service.
            self.terminals.close(false);
        }
        door.close();
    }

    /// Every second, to the window that leads.
    fn report(&self) {
        let leading = lock(&self.leading);
        let Some(lead) = &*leading else { return };
        for (source, text) in lock(&KEPT).drain(..) {
            let _ = lead.link.say(&Said::Warning { source, text });
        }
    }

    /// Ends the terminals and the service. `asked`: by the user, with the icon; not over a window, which its menu may not
    /// show yet.
    pub fn end(&self, asked: bool) {
        if self.close(asked, asked) {
            self.stop();
        }
    }

    /// From now on no window leads. False: one does, and it is not to be ended over (`alone`).
    fn ends(&self, alone: bool) -> bool {
        let leading = lock(&self.leading);
        if alone && leading.is_some() {
            return false;
        }
        self.ending.store(true, Ordering::SeqCst);
        true
    }

    /// False: a window comes in just now.
    fn ends_unneeded(&self) -> bool {
        // Set before the windows are counted, and a window is counted before it looks: one of the two sees the other.
        let ends = self.ends(true) && !self.has_windows();
        self.ending.store(ends, Ordering::SeqCst);
        ends
    }

    /// Ends the terminals. With no window to do it, Claude Code first saves its status when the user `asked`; there is no
    /// time for that at the end of the desktop session. False: a window leads and `alone` is set, or one opened meanwhile;
    /// nothing was ended.
    fn close(&self, asked: bool, alone: bool) -> bool {
        if !asked {
            self.stop_saving();
        } else if alone {
            self.save();
        }
        let ends = self.ends(alone);
        if ends {
            self.terminals.close(asked);
        }
        ends
    }

    /// Once after such a close: the terminals that go on.
    pub(super) fn left<'a>(&self, all: &'a [Listed]) -> Vec<&'a Listed> {
        if !self.left.swap(false, Ordering::SeqCst) {
            return Vec::new();
        }
        let kept = lock(&self.kept);
        let on = all.iter().filter(|t| kept.contains(&key(&t.project)));
        on.collect()
    }

    /// The window that leads closes. Whether nothing is left to be there for.
    fn close_window(&self, keep: &[ProjectRef]) -> bool {
        let mut kept = lock(&self.kept);
        kept.extend(keep.iter().map(key));
        let shells = self.terminals.shells().into_iter();
        let all: HashSet<String> = shells.map(|(_, project, ..)| project).collect();
        for project in all.difference(&kept) {
            self.terminals.kill_project(project);
        }
        kept.retain(|project| all.contains(project));
        let left = keep.iter().any(|project| kept.contains(&key(project)));
        self.left.store(left, Ordering::SeqCst);
        kept.is_empty()
    }

    /// Until Claude Code has, or a window opens.
    fn save(&self) {
        if lock(&self.leading).is_some() {
            return;
        }
        let stop = {
            let mut saving = lock(&self.saving);
            if let Some(first) = &*saving {
                // Asked again: the user does not want to wait.
                first.store(true, Ordering::SeqCst);
                None
            } else {
                Some(saving.insert(Arc::default()).clone())
            }
        };
        let Some(stop) = stop else {
            let saving = lock(&self.saving);
            drop(self.saved.wait_while(saving, |s| s.is_some()));
            return;
        };
        let _saving = Saving(self);
        let projects: Vec<(String, ProjectRef)> = self
            .terminals
            .shells()
            .into_iter()
            .filter(|(_, _, role, _)| *role == Role::Claude)
            .filter_map(|(_, key, ..)| project_of(&key).map(|p| (key, p)))
            .collect();
        let terminals = Terminals::over(self.terminals.clone());
        saving::save(&terminals, &projects, &stop);
    }

    fn stop_saving(&self) {
        if let Some(stop) = &*lock(&self.saving) {
            stop.store(true, Ordering::SeqCst);
        }
    }

    fn stop(&self) {
        lock(&self.life).stopped = true;
        self.ended.notify_all();
    }

    fn welcome(self: Arc<Self>, stream: UnixStream) {
        if self.windows.fetch_add(1, Ordering::SeqCst) >= MAX_WINDOWS {
            self.windows.fetch_sub(1, Ordering::SeqCst);
            crate::diag_warn!("service", "kodare: too many windows at the service");
            return;
        }
        // It hangs up: the window looks again, and starts another.
        if self.ending.load(Ordering::SeqCst) {
            self.windows.fetch_sub(1, Ordering::SeqCst);
            return;
        }
        let service = self.clone();
        let started = std::thread::Builder::new()
            .name("kodare-service-window".into())
            .spawn(move || {
                if let Err(why) = service.serve(&stream) {
                    crate::diag_warn!(
                        "service",
                        "kodare: a connection to the service ended: {why}"
                    );
                }
                let _ = stream.shutdown(std::net::Shutdown::Both);
                service.windows.fetch_sub(1, Ordering::SeqCst);
            });
        if started.is_err() {
            self.windows.fetch_sub(1, Ordering::SeqCst);
        }
    }

    /// Whether the process at the other end is a window of this user's Kodare.
    fn admit(&self, stream: &UnixStream) -> Result<Peer, String> {
        let peer = Peer::of(stream).map_err(|e| e.to_string())?;
        let image = self.kodare.check(&peer)?;
        let shells: Vec<u32> = self
            .terminals
            .shells()
            .iter()
            .filter_map(|(.., pid)| u32::try_from(*pid).ok())
            .collect();
        // One that has left its terminal's session is still in its scope.
        if self.terminals.is_in_scope(peer.pid) || below(&process::table(), peer.pid, &shells) {
            let away = Away {
                away: TURNED_AWAY.into(),
            };
            if let Ok(frame) = control(&away) {
                let _ = frame.write(&mut &*stream);
            }
            return Err(format!("process {} runs in a terminal", peer.pid));
        }
        self.kodare.seen(image);
        Ok(peer)
    }

    fn serve(self: &Arc<Self>, stream: &UnixStream) -> Result<(), String> {
        let peer = self.admit(stream)?;
        let text = |e: io::Error| e.to_string();
        let link = Link::new(stream).map_err(text)?;
        let ours = Hello::ours(&self.build);
        link.say(&ours).map_err(|e| e.to_string())?;
        let mut from = io::BufReader::new(stream);
        stream.set_read_timeout(Some(HELLO_WITHIN)).map_err(text)?;
        let theirs = match Frame::read(&mut from) {
            Ok(Frame::Control(json)) => {
                serde_json::from_slice::<Hello>(&json).map_err(|e| e.to_string())?
            }
            Ok(_) => return Err("it did not say hello".into()),
            Err(FrameError::Closed) => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        stream.set_read_timeout(None).map_err(text)?;
        let window = Arc::new(Window {
            service: self.clone(),
            number: self.numbers.fetch_add(1, Ordering::SeqCst),
            pid: peer.pid,
            link,
            speaks: ours.common(&theirs).is_some(),
            channels: Channels::default(),
            asked: Arc::default(),
            giving: Arc::default(),
        });
        let end = loop {
            match Frame::read(&mut from) {
                Ok(Frame::Bytes { channel, bytes }) => window.typed(channel, &bytes),
                Ok(Frame::Control(json)) => match Asked::read(&json) {
                    Ok(asked) => Window::take(&window, asked),
                    Err(NoRequest::Unknown { id, why }) => {
                        let error = AppError::Unavailable(format!(
                            "the terminals' service does not know this request: {why}"
                        ));
                        window.reply(id, Err(error));
                    }
                    Err(NoRequest::Broken(why)) => break Err(why),
                },
                Err(FrameError::Closed) => break Ok(()),
                // One that was killed.
                Err(FrameError::Io(e)) if e.kind() == io::ErrorKind::ConnectionReset => {
                    break Ok(())
                }
                Err(e) => break Err(e.to_string()),
            }
        };
        self.gone(window.number);
        end
    }

    /// The window has ended: its terminals go on without one.
    fn gone(&self, window: u64) {
        let mut leading = lock(&self.leading);
        if leading.as_ref().is_some_and(|l| l.window == window) {
            *leading = None;
            // Still under the lock: these are not the next window's.
            self.terminals.page_gone();
        }
    }

    fn turn(&self, project: &str, role: Role) -> Arc<Mutex<()>> {
        let name = format!("{role:?} {project}");
        lock(&self.turns).entry(name).or_default().clone()
    }

    /// None: a window leads. One that wants to waits until every such `f` is over, so they end soon once one
    /// [`Self::is_coming`]: what they did is done, and known to the window.
    pub fn while_alone<T>(&self, f: impl FnOnce(&Terminals) -> T) -> Option<T> {
        let _turn = self.ruling.read().unwrap_or_else(PoisonError::into_inner);
        if lock(&self.leading).is_some() {
            return None;
        }
        Some(f(&Terminals::over(self.terminals.clone())))
    }

    pub(super) fn is_saving(&self) -> bool {
        lock(&self.saving).is_some()
    }

    pub(super) fn is_coming(&self) -> bool {
        self.coming.load(Ordering::SeqCst) > 0
    }

    /// For the menu of the icon.
    pub fn now(&self) -> Now {
        if self.is_saving() {
            Now::Saving
        } else if self.has_windows() {
            Now::Open
        } else {
            Now::Alone
        }
    }

    pub fn has_windows(&self) -> bool {
        self.windows.load(Ordering::SeqCst) > 0
    }

    pub fn is_stopped(&self) -> bool {
        lock(&self.life).stopped
    }

    pub fn list(&self) -> Vec<Listed> {
        let all = self.terminals.shells().into_iter();
        // One that ended meanwhile is left out.
        all.filter_map(|(session, project, role, pid)| {
            let look = self.terminals.look(&session).ok()?;
            Some(Listed {
                project: project_of(&project)?,
                role,
                agent: look.agent,
                pid,
                server: self.terminals.server_of(&session),
                foreground: look.foreground,
                dir: look.dir.map(|d| d.as_os_str().into()),
                program: self.terminals.program(&session).ok()?,
                claude: look.claude,
                typed: look.typed,
                quiet_ms: Some(look.quiet_ms),
                agents: look.agents,
                session,
            })
        })
        .collect()
    }
}

/// While the service asks Claude Code to save. Whatever ends that, those who wait go on.
struct Saving<'a>(&'a Service);

impl Drop for Saving<'_> {
    fn drop(&mut self) {
        *lock(&self.0.saving) = None;
        self.0.saved.notify_all();
    }
}

fn tell_kill(link: &Link, kill: MemoryKill) {
    let Some(project) = project_of(&kill.project) else {
        return;
    };
    let _ = link.say(&Said::MemoryKill {
        session: kill.session_id,
        project,
        role: kill.role,
        programs: kill.programs,
    });
}

struct Window {
    service: Arc<Service>,
    number: u64,
    pid: u32,
    link: Link,
    /// Else only what never changes.
    speaks: bool,
    channels: Channels,
    /// Its requests that are not answered yet; the lines for Claude Code apart.
    asked: Arc<AtomicUsize>,
    giving: Arc<AtomicUsize>,
}

impl Window {
    /// `then` while no other window can take the lead. None: this one does not lead.
    fn while_leading<T>(&self, then: impl FnOnce() -> T) -> Option<T> {
        let leading = lock(&self.service.leading);
        let leads = leading.as_ref().is_some_and(|l| l.window == self.number);
        leads.then(then)
    }

    fn leads(&self) -> bool {
        self.while_leading(|| ()).is_some()
    }

    fn reply(&self, id: u64, answer: AppResult<Answer>) {
        // One that is too long: whoever asked is told so.
        if let Err(e @ AppError::Invalid(_)) = self.link.say(&Said::answer(id, answer)) {
            let _ = self.link.say(&Said::answer(id, Err(e)));
        }
    }

    /// What the user types. Only the window that leads types.
    fn typed(&self, channel: u32, bytes: &[u8]) {
        let session = lock(&self.channels).get(&channel).cloned();
        let written = match session {
            Some(session) => self
                .while_leading(|| self.service.terminals.write(&session, bytes))
                .unwrap_or_else(|| Err(not_leading())),
            None => Err(AppError::UnknownSession),
        };
        if let Err(e) = written {
            let _ = self.link.say(&Said::Refused {
                channel,
                error: (&e).into(),
            });
        }
    }

    /// Those that keep their order, with what is typed or among themselves, are done here, and take no time; the others do not hold it up.
    fn take(self: &Arc<Self>, asked: Asked) {
        use Request::{Ack, CallOff, Detach, Give, Lead, Resize, SetLimits};
        let Asked { id, request } = asked;
        if matches!(
            request,
            Ack { .. } | CallOff { .. } | Detach | Lead { .. } | Resize { .. } | SetLimits { .. }
        ) {
            return self.reply(id, self.answer(request));
        }
        let refuse = |why: &str| {
            let error = AppError::Unavailable(why.into());
            self.reply(id, Err(error));
        };
        // Lines can wait for a turn's end: they leave room for the rest.
        let count = match request {
            Give { .. } => self.giving.clone(),
            _ => self.asked.clone(),
        };
        if count.fetch_add(1, Ordering::SeqCst) >= MAX_ASKED {
            count.fetch_sub(1, Ordering::SeqCst);
            return refuse("the terminals' service has too much to do");
        }
        let (window, counted) = (self.clone(), count.clone());
        let started = std::thread::Builder::new()
            .name("kodare-service-answer".into())
            .spawn(move || {
                let stops = matches!(request, Request::Stop { .. });
                let answer = window.answer(request);
                let stop = match answer {
                    Ok(Answer::Ended) => true,
                    Ok(_) => stops,
                    Err(_) => false,
                };
                counted.fetch_sub(1, Ordering::SeqCst);
                window.reply(id, answer);
                if stop {
                    // The program ends with it, and the answer is written by another thread.
                    window.link.all_sent(HELLO_WITHIN);
                    window.service.stop();
                }
            });
        if started.is_err() {
            count.fetch_sub(1, Ordering::SeqCst);
            refuse("the terminals' service cannot start a thread");
        }
    }

    fn answer(&self, request: Request) -> AppResult<Answer> {
        let terminals = &self.service.terminals;
        let done = |()| Answer::Done;
        match request {
            Request::List => Ok(Answer::Terminals(self.service.list())),
            Request::Stop { asked } => {
                // The user can end it over a window that is open.
                let alone = asked && lock(&self.service.leading).is_none();
                if self.service.close(asked, alone) {
                    return Ok(Answer::Done);
                }
                Err(AppError::Unavailable(
                    "Kodare was opened meanwhile, so nothing was ended".into(),
                ))
            }
            _ if !self.speaks => Err(AppError::Unavailable(
                "the terminals run in a Kodare of another version".into(),
            )),
            Request::Lead { free } => self.lead(free).map(|()| Answer::Leads),
            _ if !self.leads() => Err(not_leading()),
            Request::Start {
                project,
                ask,
                resume,
                environment,
                started,
                channel,
            } => {
                // The window's word, each time: the user may have taken it back.
                let root = root_of(&project)?;
                if started {
                    self.service.gate.start(&root);
                } else {
                    self.service.gate.stop(&root);
                }
                let environment = Environment::new(variables(environment));
                self.start(&project, &root, ask, &resume, &environment, channel)
            }
            Request::Attach {
                project,
                role,
                channel,
            } => self.attach(&key(&project), role, channel),
            Request::Detach => {
                terminals.page_gone();
                lock(&self.channels).clear();
                Ok(Answer::Done)
            }
            Request::CloseProject { project } => {
                terminals.kill_project(&key(&project));
                Ok(Answer::Done)
            }
            Request::Close { keep } => {
                if self.service.close_window(&keep) && self.service.ends(false) {
                    terminals.close(true);
                    return Ok(Answer::Ended);
                }
                Ok(Answer::Done)
            }
            Request::Kill { session } => terminals.kill(&session).map(done),
            Request::Clear { session } => terminals.clear(&session).map(done),
            Request::Resize {
                session,
                cols,
                rows,
            } => terminals.resize(&session, cols, rows).map(done),
            Request::Ack { session, bytes } => terminals.ack(&session, bytes).map(done),
            Request::Give {
                session,
                name,
                line,
                kind,
            } => {
                self.shown(&session)?;
                let led = || !self.leads();
                let given = terminals.give(&session, &name, &line, kind, &led);
                Ok(Answer::Given(given))
            }
            Request::CallOff { name } => {
                terminals.call_off(&name);
                Ok(Answer::Done)
            }
            Request::SetLimits { session, limits } => {
                terminals.set_limits(&session, &limits).map(done)
            }
        }
    }

    fn start(
        &self,
        project: &ProjectRef,
        root: &Path,
        ask: Ask,
        resume: &Resume,
        environment: &Environment,
        channel: u32,
    ) -> AppResult<Answer> {
        let terminals = &self.service.terminals;
        let app = App {
            worklog: &|_, _, _| resume.clone(),
            environment: Some(environment),
            // The window ends one whose project it closed meanwhile.
            open: &|| true,
        };
        let key = key(project);
        let project = Project {
            id: &key,
            root,
            uuid: &project.uuid,
        };
        let turn = self.service.turn(&key, ask.role);
        let _turn = lock(&turn);
        // Else it would replace a terminal of the window that leads by now.
        if !self.leads() {
            return Err(not_leading());
        }
        self.tell_kills(&key);
        let sink = self.sink(channel);
        let gate = &self.service.gate;
        let start = start::start(terminals, gate, project, ask, app, sink)?;
        if !self.has(channel, &start.session_id) {
            let _ = terminals.kill(&start.session_id);
            return Err(not_leading());
        }
        lock(&self.service.kept).remove(&key);
        Ok(Answer::Started(start))
    }

    fn attach(&self, project: &str, role: Role, channel: u32) -> AppResult<Answer> {
        let terminals = &self.service.terminals;
        let turn = self.service.turn(project, role);
        let _turn = lock(&turn);
        if !self.leads() {
            return Err(not_leading());
        }
        self.tell_kills(project);
        let Some(mut start) = terminals.attach(project, role, self.sink(channel)) else {
            return Ok(Answer::None);
        };
        if !self.has(channel, &start.session_id) {
            terminals.page_gone_of(&start.session_id);
            return Err(not_leading());
        }
        // Of the first of its terminals.
        if lock(&self.service.kept).remove(project) {
            start.notice = Some(WENT_ON.into());
        }
        Ok(Answer::Started(start))
    }

    /// Those from before this window: it has the project open now, and can say it.
    fn tell_kills(&self, project: &str) {
        let mut killed = lock(&self.service.killed);
        let (told, left) = killed.drain(..).partition(|k| k.project == project);
        *killed = left;
        drop(killed);
        let told: VecDeque<MemoryKill> = told;
        for kill in told {
            tell_kill(&self.link, kill);
        }
    }

    /// Whether the terminal is this window's: it still leads. Else another window may have it already.
    fn has(&self, channel: u32, session: &str) -> bool {
        let note = || lock(&self.channels).insert(channel, session.to_owned());
        self.while_leading(note).is_some()
    }

    /// The one before is told, and gets nothing more; to type again it needs the screens as they are then.
    fn lead(&self, free: bool) -> AppResult<()> {
        self.service.coming.fetch_add(1, Ordering::SeqCst);
        let ruling = self.service.ruling.write();
        let _turn = ruling.unwrap_or_else(PoisonError::into_inner);
        self.service.coming.fetch_sub(1, Ordering::SeqCst);
        let mut leading = lock(&self.service.leading);
        if leading.as_ref().is_some_and(|l| l.window == self.number) {
            return Ok(());
        }
        if free && leading.is_some() {
            return Err(not_leading());
        }
        if self.service.ending.load(Ordering::SeqCst) {
            // As one that has ended.
            self.link.close();
            return Err(not_leading());
        }
        let before = leading.replace(Lead {
            window: self.number,
            pid: self.pid,
            link: self.link.clone(),
            channels: self.channels.clone(),
        });
        let Some(before) = before else {
            // The user is back: the end that was under way is called off.
            self.service.stop_saving();
            return Ok(());
        };
        self.service.terminals.page_gone();
        lock(&before.channels).clear();
        // Each of the two logs it.
        crate::diag_warn!(
            "service",
            "kodare: process {} has the terminals now, before it process {}",
            self.pid,
            before.pid
        );
        let _ = before.link.say(&Said::Led { by: self.pid });
        Ok(())
    }

    /// Whether the terminal's screen, and so a question on it, went to this window.
    fn shown(&self, session: &str) -> AppResult<()> {
        let shown = lock(&self.channels).values().any(|s| s == session);
        shown.then_some(()).ok_or(AppError::UnknownSession)
    }

    fn sink(&self, channel: u32) -> impl Fn(SessionEvent) + Send + 'static {
        let link = self.link.clone();
        // A failed send means the window is gone; the terminal goes on without it.
        move |event| match event {
            SessionEvent::Output(bytes) => send_all(&link, channel, &bytes),
            SessionEvent::Screen {
                columns,
                rows,
                bytes,
            } => {
                let _ = link.say(&Said::Screen {
                    channel,
                    cols: columns,
                    rows,
                    bytes: bytes.len(),
                });
                send_all(&link, channel, &bytes);
            }
            SessionEvent::Exit(exit) => drop(link.say(&Said::Exit { channel, exit })),
        }
    }
}

fn send_all(link: &Link, channel: u32, bytes: &[u8]) {
    for piece in Frame::pieces(channel, bytes) {
        if link.send(piece).is_err() {
            return;
        }
    }
}

const WENT_ON: &str = "The project's terminals went on while Kodare was closed.";

fn not_leading() -> AppError {
    AppError::Unavailable("another Kodare window has the terminals".into())
}

/// Canonical and there, or nothing starts: the gate knows folders by that.
fn root_of(project: &ProjectRef) -> AppResult<PathBuf> {
    use kodare_core::platform::os::Canonical;
    let root = project
        .root()
        .filter(|r| r.is_absolute())
        .ok_or_else(|| AppError::Invalid("the project's folder is not a path".into()))?;
    match root.canonical() {
        Ok(real) if real == root => Ok(root),
        Ok(_) => Err(AppError::Invalid(
            "the project's folder is not where it was".into(),
        )),
        Err(e) => Err(AppError::io_at(&root, e)),
    }
}

fn variables(sent: Vec<Variable>) -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    sent.into_iter()
        .filter_map(|(name, value)| Some((name.os()?, value.os()?)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asked_again_it_ends_nothing_once_a_window_leads() {
        let service = Service::new("26.4.1", Arc::new(Kodare::Beside("/kodare".into())), None);
        // The first to ask waits for Claude Code.
        *lock(&service.saving) = Some(Arc::default());
        let again = {
            let service = service.clone();
            std::thread::spawn(move || service.close(true, true))
        };
        let end = Instant::now() + Duration::from_secs(5);
        let called_off = || {
            let saving = lock(&service.saving);
            saving.as_ref().unwrap().load(Ordering::SeqCst)
        };
        while !called_off() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(called_off());
        let (ours, _theirs) = UnixStream::pair().unwrap();
        *lock(&service.leading) = Some(Lead {
            window: 1,
            pid: 1,
            link: Link::new(&ours).unwrap(),
            channels: Channels::default(),
        });
        drop(Saving(&service));
        assert!(!again.join().unwrap());
        assert!(!service.ending.load(Ordering::SeqCst));
    }

    #[test]
    fn a_service_that_ends_lets_no_window_in() {
        let kodare = Kodare::Beside(process::exe(std::process::id()).unwrap());
        let service = Service::new("26.4.1", Arc::new(kodare), None);
        service.windows.store(1, Ordering::SeqCst);
        assert!(!service.ends_unneeded(), "a window comes in");
        service.windows.store(0, Ordering::SeqCst);
        assert!(service.ends_unneeded());
        let (ours, theirs) = UnixStream::pair().unwrap();
        service.clone().welcome(theirs);
        assert!(matches!(Frame::read(&mut &ours), Err(FrameError::Closed)));
        assert!(!service.has_windows());
    }
}
