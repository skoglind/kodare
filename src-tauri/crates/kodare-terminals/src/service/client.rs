//! The window's side: the terminals of the service, with the same calls as [`PtyManager`] has. What must keep its order
//! with the user's keys is sent at once and not waited for.
//!
//! [`PtyManager`]: crate::pty::manager::PtyManager

use std::collections::HashMap;
use std::io;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kodare_core::sync::lock;
use kodare_core::usage_rules::Limits;

use super::door::{Peer, Place};
use super::frame::{Frame, FrameError};
use super::known::Programs;
use super::link::Link;
use super::messages::{
    Answer, Away, Failure, Hello, Listed, ProjectRef, Request, Said, Variable, WITH_AGENTS,
};
use crate::agent::AgentId;
use crate::error::{AppError, AppResult};
use crate::pty::claude_input::typing::{Given, Kind};
use crate::pty::manager::{Role, SpawnResult};
use crate::pty::session::{ExitInfo, SessionEvent};
use crate::pty::start::{Ask, Environment, Resume};

/// For an answer. A start asks Claude Code for its version and may wait for an earlier session to end.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
const START_WITHIN: Duration = Duration::from_secs(60);
/// Claude Code has two minutes, and then the terminals end.
const SAVED_WITHIN: Duration = Duration::from_secs(140);
/// A line can wait for a turn's end; the end of the connection ends the wait too.
const GIVEN_WITHIN: Duration = Duration::from_secs(24 * 60 * 60);
const HELLO_WITHIN: Duration = Duration::from_secs(5);

/// What the service says of its own accord.
#[derive(Debug, Clone, PartialEq)]
pub enum News {
    /// Another window has the terminals: that of the process `by`.
    Led { by: u32 },
    MemoryKill {
        session: String,
        project: ProjectRef,
        role: Role,
        programs: Vec<String>,
    },
    /// The connection has ended, and with it what the window knew of the terminals.
    Gone,
}

type Sink = Box<dyn Fn(SessionEvent) + Send>;
/// To whoever waits for one.
type Tell = Sender<Result<Answer, Failure>>;

enum Waits {
    For(Tell),
    /// Nobody any more. A terminal that starts after all is ended: nothing would show it.
    Late,
}

/// For a request whose answer nobody looks at; the others are counted from 1.
const UNHEEDED: u64 = 0;

struct Channel {
    sink: Sink,
    /// Known once the start is answered.
    session: Option<String>,
    /// What is still to come of a screen: its size and bytes.
    screen: Option<(usize, usize, usize, Vec<u8>)>,
    /// Why what was typed last did not arrive, for the next that is typed.
    refused: Option<Failure>,
}

#[derive(Default)]
struct Shared {
    channels: Mutex<HashMap<u32, Channel>>,
    waiting: Mutex<Option<HashMap<u64, Waits>>>,
    /// Another window has the terminals.
    led: AtomicBool,
}

pub struct Client {
    link: Link,
    shared: Arc<Shared>,
    /// The service's; its version and its process.
    pub build: String,
    pub pid: u32,
    /// Else it can only be listed and stopped.
    pub speaks: bool,
    /// It keeps a terminal's agent.
    agents: bool,
    requests: AtomicU64,
    channels: AtomicU32,
}

fn gone() -> AppError {
    AppError::Unavailable("the terminals' service does not answer".into())
}

fn unexpected() -> AppError {
    AppError::Unavailable("the terminals' service gave an answer to something else".into())
}

impl Client {
    /// `programs`: the service's own; `news` is called on a thread of its own. Err: none is there, or it is not Kodare's.
    pub fn connect(
        place: &Place,
        programs: &Programs,
        build: &str,
        news: impl Fn(News) + Send + 'static,
    ) -> io::Result<Self> {
        let stream = place.connect()?;
        let peer = Peer::of(&stream)?;
        programs.check(&peer).map_err(io::Error::other)?;
        Self::over(stream, peer.pid, build, news)
    }

    fn over(
        stream: UnixStream,
        pid: u32,
        build: &str,
        news: impl Fn(News) + Send + 'static,
    ) -> io::Result<Self> {
        let link = Link::new(&stream)?;
        let ours = Hello::ours(build);
        link.say(&ours).map_err(io::Error::other)?;
        stream.set_read_timeout(Some(HELLO_WITHIN))?;
        let mut from = io::BufReader::new(stream.try_clone()?);
        let theirs: Hello = match Frame::read(&mut from) {
            Ok(Frame::Control(json)) => match serde_json::from_slice::<Away>(&json) {
                Ok(Away { away }) => {
                    return Err(io::Error::new(io::ErrorKind::PermissionDenied, away))
                }
                Err(_) => serde_json::from_slice(&json)?,
            },
            Ok(_) => return Err(io::Error::other("the service did not say hello")),
            // It is about to end, or an older one turns this window away.
            Err(FrameError::Closed) => return Err(io::ErrorKind::ConnectionReset.into()),
            Err(FrameError::Io(e)) => return Err(e),
            Err(e) => return Err(io::Error::other(e.to_string())),
        };
        stream.set_read_timeout(None)?;
        let shared = Arc::new(Shared {
            channels: Mutex::default(),
            waiting: Mutex::new(Some(HashMap::new())),
            led: AtomicBool::new(false),
        });
        let (heard, answers) = (shared.clone(), link.clone());
        std::thread::Builder::new()
            .name("kodare-service-read".into())
            .spawn(move || {
                while let Ok(frame) = Frame::read(&mut from) {
                    if let Some(new) = heard.take(frame, &answers) {
                        news(new);
                    }
                }
                // Whoever waits for an answer gets none.
                *lock(&heard.waiting) = None;
                heard.end();
                news(News::Gone);
            })?;
        Ok(Client {
            speaks: ours.common(&theirs).is_some(),
            agents: theirs.protocol >= WITH_AGENTS,
            link,
            shared,
            build: theirs.build,
            pid,
            requests: AtomicU64::new(1),
            channels: AtomicU32::new(1),
        })
    }

    fn post(&self, request: Request) -> AppResult<(u64, Receiver<Result<Answer, Failure>>)> {
        let id = self.requests.fetch_add(1, Ordering::SeqCst);
        let (tell, told) = mpsc::channel();
        lock(&self.shared.waiting)
            .as_mut()
            .ok_or_else(gone)?
            .insert(id, Waits::For(tell));
        let sent = self.link.say(&super::messages::Asked { id, request });
        if sent.is_err() {
            self.shared.forget(id);
        }
        sent.map(|()| (id, told))
    }

    fn ask_within(&self, request: Request, within: Duration) -> AppResult<Answer> {
        let starts = matches!(request, Request::Start { .. });
        let (id, told) = self.post(request)?;
        let answer = match told.recv_timeout(within) {
            Err(RecvTimeoutError::Timeout) if self.shared.give_up(id, starts) => None,
            // It came at the last moment.
            Err(RecvTimeoutError::Timeout) => told.recv().ok(),
            answer => answer.ok(),
        };
        answer.ok_or_else(gone)?.map_err(AppError::from)
    }

    fn ask(&self, request: Request) -> AppResult<Answer> {
        self.ask_within(request, ANSWER_WITHIN)
    }

    fn done(&self, request: Request) -> AppResult<()> {
        self.ask(request).map(|_| ())
    }

    /// Without waiting; its answer is passed over.
    fn send(&self, request: Request) -> AppResult<()> {
        self.link.say(&super::messages::Asked {
            id: UNHEEDED,
            request,
        })
    }

    /// Its terminals may go on: it can be only the connection that ended.
    pub fn is_gone(&self) -> bool {
        lock(&self.shared.waiting).is_none()
    }

    pub fn leads(&self) -> bool {
        !self.shared.led.load(Ordering::SeqCst)
    }

    pub fn list(&self) -> AppResult<Vec<Listed>> {
        match self.ask(Request::List)? {
            Answer::Terminals(all) => Ok(all),
            _ => Err(unexpected()),
        }
    }

    pub fn lead(&self) -> AppResult<()> {
        self.done(Request::Lead { free: false })
    }

    /// Err when another window does. What was attached before is not any more.
    pub fn lead_if_free(&self) -> AppResult<()> {
        self.done(Request::Lead { free: true })
    }

    /// Ends the terminals and the service.
    pub fn stop(&self, asked: bool) -> AppResult<()> {
        self.done(Request::Stop { asked })
    }

    /// The user closes this window. Refused by a service that does not know the request.
    pub fn close(&self, keep: Vec<ProjectRef>) -> AppResult<()> {
        self.done(Request::Close { keep })
    }

    /// As [`Self::stop`] for the user, with no window there: Claude Code saves its status first. Refused when a window opens
    /// meanwhile. Asked again meanwhile, it ends at once.
    pub fn stop_after_saving(&self) -> AppResult<()> {
        self.ask_within(Request::Stop { asked: true }, SAVED_WITHIN)
            .map(|_| ())
    }

    fn open(&self, sink: Sink) -> u32 {
        let channel = self.channels.fetch_add(1, Ordering::SeqCst);
        let opened = Channel {
            sink,
            session: None,
            screen: None,
            refused: None,
        };
        lock(&self.shared.channels).insert(channel, opened);
        channel
    }

    /// The channel is the session's from now on, and the only one; without a session it is closed.
    fn opened(&self, channel: u32, session: Option<&str>) {
        let mut channels = lock(&self.shared.channels);
        let Some(session) = session else {
            channels.remove(&channel);
            return;
        };
        channels.retain(|c, held| *c == channel || held.session.as_deref() != Some(session));
        if let Some(held) = channels.get_mut(&channel) {
            held.session = Some(session.to_owned());
        }
    }

    /// `started`: the user has started the terminals of a folder Kodare does not know.
    pub fn start(
        &self,
        project: ProjectRef,
        ask: Ask,
        resume: Resume,
        environment: &Environment,
        started: bool,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<SpawnResult> {
        if ask.role == Role::Claude && ask.agent != AgentId::Claude && !self.agents {
            return Err(AppError::Unavailable(format!(
                "{} cannot be started: the terminals still run in Kodare {}. End them with kodare --service stop, and try again",
                ask.agent.name(),
                self.build
            )));
        }
        let channel = self.open(Box::new(sink));
        let environment: Vec<Variable> = environment
            .vars()
            .iter()
            .map(|(k, v)| (k.as_os_str().into(), v.as_os_str().into()))
            .collect();
        let request = Request::Start {
            project,
            ask,
            resume,
            environment,
            started,
            channel,
        };
        let result = match self.ask_within(request, START_WITHIN) {
            Ok(Answer::Started(start)) => Ok(start),
            Ok(_) => Err(unexpected()),
            Err(e) => Err(e),
        };
        self.opened(channel, result.as_ref().ok().map(|s| s.session_id.as_str()));
        result
    }

    /// None when there is none to attach to.
    pub fn attach(
        &self,
        project: ProjectRef,
        role: Role,
        sink: impl Fn(SessionEvent) + Send + 'static,
    ) -> AppResult<Option<SpawnResult>> {
        let channel = self.open(Box::new(sink));
        let request = Request::Attach {
            project,
            role,
            channel,
        };
        let result = match self.ask(request) {
            Ok(Answer::Started(start)) => Ok(Some(start)),
            Ok(Answer::None) => Ok(None),
            Ok(_) => Err(unexpected()),
            Err(e) => Err(e),
        };
        let session = result.as_ref().ok().and_then(Option::as_ref);
        self.opened(channel, session.map(|s| s.session_id.as_str()));
        result
    }

    /// The page is gone or loads anew.
    pub fn page_gone(&self) {
        lock(&self.shared.channels).clear();
        let _ = self.send(Request::Detach);
    }

    /// The user's own input. An error may be that of what was typed before, as this is not waited for: these bytes are
    /// sent all the same.
    pub fn write(&self, session: &str, bytes: &[u8]) -> AppResult<()> {
        let (channel, refused) = {
            let mut channels = lock(&self.shared.channels);
            let (channel, held) = channels
                .iter_mut()
                .find(|(_, held)| held.session.as_deref() == Some(session))
                .ok_or(AppError::UnknownSession)?;
            (*channel, held.refused.take())
        };
        Frame::pieces(channel, bytes).try_for_each(|piece| self.link.send(piece))?;
        refused.map_or(Ok(()), |before| Err(before.into()))
    }

    pub fn resize(&self, session: &str, cols: u16, rows: u16) -> AppResult<()> {
        self.send(Request::Resize {
            session: session.into(),
            cols,
            rows,
        })
    }

    pub fn ack(&self, session: &str, bytes: u64) -> AppResult<()> {
        self.send(Request::Ack {
            session: session.into(),
            bytes,
        })
    }

    pub fn clear(&self, session: &str) -> AppResult<()> {
        self.done(Request::Clear {
            session: session.into(),
        })
    }

    pub fn kill(&self, session: &str) -> AppResult<()> {
        self.done(Request::Kill {
            session: session.into(),
        })
    }

    pub fn close_project(&self, project: ProjectRef) -> AppResult<()> {
        self.done(Request::CloseProject { project })
    }

    /// Waits for as long as the line does.
    pub fn give(&self, session: &str, name: &str, line: &str, kind: Kind) -> AppResult<Given> {
        let request = Request::Give {
            session: session.into(),
            name: name.into(),
            line: line.into(),
            kind,
        };
        match self.ask_within(request, GIVEN_WITHIN)? {
            Answer::Given(given) => Ok(given),
            _ => Err(unexpected()),
        }
    }

    pub fn call_off(&self, name: &str) -> AppResult<()> {
        self.send(Request::CallOff { name: name.into() })
    }

    pub fn set_limits(&self, session: &str, limits: &Limits) -> AppResult<()> {
        self.send(Request::SetLimits {
            session: session.into(),
            limits: Box::new(limits.clone()),
        })
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.link.close();
    }
}

impl Shared {
    /// For the page every terminal has ended.
    fn end(&self) {
        let left = std::mem::take(&mut *lock(&self.channels));
        for held in left.into_values() {
            (held.sink)(SessionEvent::Exit(ExitInfo {
                code: None,
                signal: None,
            }));
        }
    }

    fn forget(&self, id: u64) {
        if let Some(waiting) = lock(&self.waiting).as_mut() {
            waiting.remove(&id);
        }
    }

    /// The time is up. False: the answer came meanwhile, or the connection ended.
    fn give_up(&self, id: u64, starts: bool) -> bool {
        let mut waiting = lock(&self.waiting);
        let Some(waiting) = waiting.as_mut() else {
            return false;
        };
        let waited = waiting.remove(&id).is_some();
        if waited && starts {
            waiting.insert(id, Waits::Late);
        }
        waited
    }

    fn answered(&self, id: u64, answer: Result<Answer, Failure>, link: &Link) {
        let waits = lock(&self.waiting).as_mut().and_then(|w| w.remove(&id));
        match (waits, answer) {
            (Some(Waits::For(told)), answer) => drop(told.send(answer)),
            (Some(Waits::Late), Ok(Answer::Started(late))) => {
                let end = Request::Kill {
                    session: late.session_id,
                };
                let _ = link.say(&super::messages::Asked {
                    id: UNHEEDED,
                    request: end,
                });
            }
            _ => {}
        }
    }

    /// The sinks are called under the lock, by the one thread that reads: they only pass on.
    fn take(&self, frame: Frame, link: &Link) -> Option<News> {
        let said = match frame {
            Frame::Bytes { channel, bytes } => {
                if let Some(held) = lock(&self.channels).get_mut(&channel) {
                    held.output(bytes);
                }
                return None;
            }
            Frame::Control(json) => Said::read(&json),
        };
        match said {
            Said::Answer { id, answer } => {
                if answer == Answer::Leads {
                    self.led.store(false, Ordering::SeqCst);
                }
                self.answered(id, Ok(answer), link);
            }
            Said::Failed { id, error } => self.answered(id, Err(error), link),
            Said::Screen {
                channel,
                cols,
                rows,
                bytes,
            } => {
                if let Some(held) = lock(&self.channels).get_mut(&channel) {
                    held.screen = Some((cols, rows, bytes, Vec::new()));
                    held.output(Vec::new());
                }
            }
            Said::Exit { channel, exit } => {
                if let Some(held) = lock(&self.channels).remove(&channel) {
                    (held.sink)(SessionEvent::Exit(exit));
                }
            }
            Said::Refused { channel, error } => {
                if let Some(held) = lock(&self.channels).get_mut(&channel) {
                    held.refused = Some(error);
                }
            }
            Said::Led { by } => {
                self.led.store(true, Ordering::SeqCst);
                self.end();
                return Some(News::Led { by });
            }
            Said::MemoryKill {
                session,
                project,
                role,
                programs,
            } => {
                return Some(News::MemoryKill {
                    session,
                    project,
                    role,
                    programs,
                })
            }
            Said::Warning { source, text } => crate::diag_warn!(&source, "{text}"),
            Said::Unknown => {}
        }
        None
    }
}

impl Channel {
    /// The pieces of a screen are put together again: a page draws it at once.
    fn output(&mut self, bytes: Vec<u8>) {
        let Some((columns, rows, length, mut screen)) = self.screen.take() else {
            return (self.sink)(SessionEvent::Output(bytes));
        };
        screen.extend(bytes);
        if screen.len() < length {
            self.screen = Some((columns, rows, length, screen));
            return;
        }
        (self.sink)(SessionEvent::Screen {
            columns,
            rows,
            bytes: screen,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::super::messages::{control, Asked};
    use super::*;
    use serde_json::json;

    /// A window, and the service's end of its connection.
    fn window() -> (Client, UnixStream) {
        window_of(Hello::ours("26.4.2"))
    }

    fn window_of(service: Hello) -> (Client, UnixStream) {
        let (ours, theirs) = UnixStream::pair().unwrap();
        control(&service).unwrap().write(&mut &theirs).unwrap();
        let client = Client::over(ours, 1, "26.4.2", |_| {}).unwrap();
        theirs
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        // The window's hello.
        Frame::read(&mut &theirs).unwrap();
        (client, theirs)
    }

    fn asked(service: &UnixStream) -> Asked {
        match Frame::read(&mut &*service).unwrap() {
            Frame::Control(json) => Asked::read(&json).ok().unwrap(),
            other => panic!("{other:?}"),
        }
    }

    fn say(service: &UnixStream, message: &impl serde::Serialize) {
        control(message).unwrap().write(&mut &*service).unwrap();
    }

    #[test]
    fn a_terminal_that_starts_too_late_is_ended() {
        let (client, service) = window();
        let start = Request::Start {
            project: ProjectRef::new(uuid::Uuid::nil(), std::path::Path::new("/p")),
            ask: Ask {
                role: Role::Personal,
                agent: AgentId::Claude,
                cwd: None,
                size: (80, 24),
                install: false,
                prompt: None,
                choice: None,
            },
            resume: Resume::default(),
            environment: Vec::new(),
            started: true,
            channel: 1,
        };
        client
            .ask_within(start, Duration::from_millis(20))
            .unwrap_err();
        let id = asked(&service).id;
        let late = json!({ "sessionId": "s", "cwd": ".", "resumed": false });
        let answer = json!({ "say": "answer", "id": id, "answer": { "started": late } });
        say(&service, &answer);
        assert_eq!(
            asked(&service).request,
            Request::Kill {
                session: "s".into()
            }
        );
    }

    #[test]
    fn an_older_service_is_not_asked_for_an_agent_it_would_take_for_claude_code() {
        let old = Hello {
            protocol: WITH_AGENTS - 1,
            oldest: 2,
            build: "26.4.1".into(),
        };
        let (client, _service) = window_of(old);
        assert!(client.speaks);
        let ask = Ask {
            role: Role::Claude,
            agent: AgentId::Codex,
            cwd: None,
            size: (80, 24),
            install: false,
            prompt: None,
            choice: None,
        };
        let project = ProjectRef::new(uuid::Uuid::nil(), std::path::Path::new("/p"));
        let environment = Environment::new(Vec::new());
        let e = client
            .start(project, ask, Resume::default(), &environment, true, |_| {})
            .unwrap_err()
            .to_string();
        assert!(
            e.contains("Codex") && e.contains("26.4.1") && e.contains("--service stop"),
            "{e}"
        );
    }
}
