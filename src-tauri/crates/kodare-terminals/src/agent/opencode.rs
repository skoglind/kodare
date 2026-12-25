//! opencode 2 over a server of its own for each terminal: `opencode serve --stdio`, which ends with its stdin, and the usual
//! window as its client. Kodare is another: it makes the session, hears the server's events and gives the first prompt.
//!
//! The server and its connection belong to the process that has the terminal. The password is only in the environment of the two
//! programs and in memory. It keeps other users out, not the agent: a command of the agent's can find it in `/proc`, and so
//! answer opencode's questions itself. Those protect nothing.

mod events;
mod http;

use std::collections::BTreeSet;
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::ChildStdout;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use kodare_core::process::Companion;
use kodare_core::sync::lock;
use kodare_core::time::now_ms;
use serde_json::{json, Value};

use super::launch::{line, Program};
use super::{cli, program, AgentId};
use crate::claude_hooks::ClaudeState;
use crate::pty::hooks::ClaudeStatus;
use crate::pty::interrupted::offered;
use crate::pty::session::{changes, SpawnSpec};
use crate::pty::shell::{forget, only_command, refusal, with_first_command, Start};
use crate::session_keep::{self, Kept};
use crate::session_tell::{Message, Told};
use crate::usage_rules_hook::Agents;
use events::{unknown, Asked, End, Sessions};
use http::{is_no, Address, Events};

const AGENT: AgentId = AgentId::Opencode;
const USER: &str = "opencode";
const PASSWORD: &str = "OPENCODE_PASSWORD";
/// The first with this interface.
const OLDEST: u32 = 2;
/// With the user's shell before it. Also for the first call about a folder, which loads the project's plugins and `mcp`
/// commands.
const STARTS_WITHIN: Duration = Duration::from_secs(10);
/// Between two tries to connect again.
const FIRST_PAUSE: Duration = Duration::from_millis(100);
const LONGEST_PAUSE: Duration = Duration::from_secs(10);

/// What is known of the sessions.
enum Known {
    Heard(Sessions),
    /// The connection is lost: what was heard last is not told any more.
    Lost(Sessions),
    /// The server has ended.
    Gone,
}

struct Shared {
    address: Address,
    known: Mutex<Known>,
    /// Where the session is kept, to go on in it later, and what stands there. None: not any more.
    keeping: Mutex<Option<(PathBuf, Kept)>>,
}

/// The server of one terminal, and Kodare's connection to it. The server ends when this is dropped.
pub struct Connection {
    shared: Arc<Shared>,
    server: Arc<Companion>,
    /// The one it started with.
    session: String,
    goes_on: bool,
    kept: Option<PathBuf>,
    /// The messages that got no answer: the session may have them.
    unsure: Mutex<BTreeSet<String>>,
}

/// What the server is started with, to be given the terminal's environment. `trusted`: the project.
pub fn server_spec(trusted: bool, start: Start) -> SpawnSpec {
    let mut spec = SpawnSpec::login_shell(start.shell, start.dir, start.cols, start.rows);
    let untrusted = program(AGENT).and_then(|p| p.untrusted);
    if let Some(untrusted) = untrusted.filter(|_| !trusted) {
        spec.env.push((untrusted.variable.into(), "1".into()));
    }
    spec
}

/// Its arguments decide which server it is.
fn bare() -> Option<Program> {
    Some(Program {
        option: None,
        ..program(AGENT)?
    })
}

/// The status without a connection. `runs`: one that Kodare does not hear does, as after a start by hand.
pub fn unheard(runs: bool) -> ClaudeStatus {
    ClaudeStatus {
        unhooked: runs,
        ..unknown(ClaudeState::Unknown)
    }
}

fn no_connection(why: &str) -> String {
    format!(
        "{} {why}, so Kodare does not see what it does and tells it nothing. It is started without that.",
        AGENT.name()
    )
}

impl Connection {
    /// Starts the server in the login shell of `spec`, and makes a session or goes on in the one of `last`; with a notice when it
    /// may not. `trusted`: the project. `place` is told the server's process id at once. An error is a notice, if there is
    /// something to say: the agent is then started alone.
    pub fn start(
        spec: SpawnSpec,
        trusted: bool,
        last: Option<&Kept>,
        place: impl FnOnce(u32),
    ) -> Result<(Connection, Option<String>), Option<String>> {
        // That it is untried on Windows is no news to the user.
        let can = cfg!(unix) && refusal(&spec.program, "", "").is_none();
        let (Some(program), Some(dir), true) = (bare(), spec.cwd.to_str(), can) else {
            return Err(None);
        };
        let version = cli::version(AGENT);
        let major = |v: &String| v.split('.').next()?.parse::<u32>().ok();
        if let Some(old) = version
            .as_ref()
            .filter(|v| major(v).is_some_and(|m| m < OLDEST))
        {
            let why = format!("{old} is older than version {OLDEST}");
            // Without trust it is not started at all, which the terminal says.
            return Err(trusted.then(|| no_connection(&why)));
        }
        Self::open(&program, &spec, dir, last, place).map_err(|e| {
            crate::diag_warn!("opencode", "kodare: opencode's server: {e}");
            // Not found: the start in the terminal says so.
            version.map(|_| no_connection("could not be started with a server for Kodare"))
        })
    }

    fn open(
        program: &Program,
        spec: &SpawnSpec,
        dir: &str,
        last: Option<&Kept>,
        place: impl FnOnce(u32),
    ) -> io::Result<(Connection, Option<String>)> {
        let password = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let mut env = changes(spec);
        env.push((PASSWORD.into(), Some(password.clone().into())));
        let serve = ["serve", "--stdio", "--port", "0"].map(str::to_owned);
        let args = only_command(&line(program, &serve, None));
        let (server, out) = Companion::start(&spec.program, &args, &spec.cwd, env)?;
        place(server.pid());
        let address = address_from(out, password)?;
        let events = address.events("/api/event")?;
        let last = last.and_then(|kept| Some((kept, kept.session.as_deref()?)));
        let found = match last {
            Some((kept, session)) => Some(look_for(&address, kept, session)?),
            None => None,
        };
        let goes_on = found == Some(Found::Free);
        let session = match last {
            Some((_, session)) if goes_on => session.to_owned(),
            _ => {
                let session = new_session();
                let begin = json!({ "id": session, "location": { "directory": dir } });
                address.call_within(STARTS_WITHIN, "POST", "/api/session", Some(&begin))?;
                session
            }
        };
        let elsewhere = (found == Some(Found::InWork)).then(|| ELSEWHERE.to_owned());
        let shared = Arc::new(Shared {
            address,
            known: Mutex::new(Known::Heard(Sessions::new(&session, now_ms()))),
            keeping: Mutex::default(),
        });
        let server = Arc::new(server);
        let (follower, alive) = (shared.clone(), Arc::downgrade(&server));
        std::thread::Builder::new()
            .name("kodare-opencode".into())
            .spawn(move || follow(&follower, &alive, events))?;
        let connection = Connection {
            shared,
            server,
            session,
            goes_on,
            kept: None,
            unsure: Mutex::default(),
        };
        Ok((connection, elsewhere))
    }

    /// Whether it is in the session it was to go on in.
    pub fn goes_on(&self) -> bool {
        self.goes_on
    }

    /// Keeps the session in `path` from its first prompt on, or from now when it goes on. `kept`: what is known of it.
    pub fn keep(&mut self, path: PathBuf, kept: &Kept) {
        let kept = Kept {
            claude: Some(self.server.pid()),
            session: Some(self.session.clone()),
            ..kept.clone()
        };
        if self.goes_on {
            write(&path, &kept);
        }
        self.kept = Some(path.clone());
        *lock(&self.shared.keeping) = Some((path, kept));
    }

    pub fn kept(&self) -> Option<&Path> {
        self.kept.as_deref()
    }

    /// Kodare is about to close the terminal: the next start goes on in the session. As [`crate::pty::interrupted::closed`].
    pub fn closed(&self, asked: bool) {
        let kept = lock(&self.shared.keeping).take();
        if let Some((path, kept)) = kept.filter(|(path, _)| path.exists()) {
            if !(asked && self.has_ended()) {
                let kept = Kept {
                    closed: true,
                    ..kept
                };
                write(&path, &kept);
            }
        }
    }

    /// The user is done with the session: another start does not go on in it, unless it was killed before.
    pub fn ended(&self) {
        let kept = lock(&self.shared.keeping).take();
        if let Some((path, _)) = kept.filter(|_| !self.has_ended()) {
            let _ = std::fs::remove_file(path);
        }
    }

    /// The window is gone, and with it the server. Where that cut a turn, the user can go on in it.
    pub fn left(&self) {
        if self.shared.is_working() {
            drop(lock(&self.shared.keeping).take());
        } else {
            self.ended();
        }
        self.end();
    }

    /// Has `spec`, a terminal's login shell, open the window first. The shell after it does not get the password.
    pub fn show_in(&self, spec: SpawnSpec) -> SpawnSpec {
        let Some(program) = bare() else {
            return spec;
        };
        let session = ["--session", &self.session];
        let url = self.shared.address.url();
        let args: Vec<String> = ["--server", &url]
            .into_iter()
            .chain(session)
            .map(str::to_owned)
            .collect();
        let command = format!(
            "{}; {}",
            line(&program, &args, None),
            forget(&spec.program, PASSWORD)
        );
        let mut spec = with_first_command(spec, &command);
        let password = OsString::from(self.shared.address.password());
        spec.env.push((PASSWORD.into(), password));
        spec
    }

    /// Whether the command line of `pid` is the window's, or of the shell that has still to go on after it.
    pub fn is_window(&self, pid: i32) -> bool {
        let url = self.shared.address.url();
        let line = crate::platform::process::cmdline(pid);
        line.is_some_and(|l| l.windows(url.len()).any(|w| w == url.as_bytes()))
    }

    /// `runs`: its window is in front.
    pub fn status(&self, runs: bool) -> ClaudeStatus {
        match &*lock(&self.shared.known) {
            Known::Heard(sessions) => sessions.status(),
            Known::Lost(_) => unknown(ClaudeState::Unknown),
            Known::Gone => ClaudeStatus {
                interrupted: self.kept().filter(|_| !runs).and_then(offered),
                ..unknown(ClaudeState::Ended)
            },
        }
    }

    /// Only when it worked: it counts no agents of its own for Kodare.
    pub fn agents(&self) -> Agents {
        let acted = match &*lock(&self.shared.known) {
            Known::Heard(sessions) | Known::Lost(sessions) => sessions.acted(),
            Known::Gone => 0,
        };
        Agents {
            acted,
            ..Agents::default()
        }
    }

    /// The user's own words, as the session's next prompt.
    pub fn prompt(&self, text: &str) -> io::Result<()> {
        let id = uuid::Uuid::new_v4().to_string();
        self.say_as(&id, &self.session, "prompt", json!({ "text": text }))
    }

    fn say(&self, session: &str, how: &str, body: &Value) -> io::Result<()> {
        let path = format!("/api/session/{session}/{how}");
        self.shared.address.call("POST", &path, Some(body))?;
        Ok(())
    }

    /// [`Self::say`], and once more where no answer came: the same id twice is one message. Only after an error that [`is_no`] is
    /// it certain that it was not taken.
    fn say_as(&self, id: &str, session: &str, how: &str, mut body: Value) -> io::Result<()> {
        body["id"] = format!("msg_{}", id.replace('-', "")).into();
        match self.say(session, how, &body) {
            Err(e) if !is_no(&e) => self.say(session, how, &body).map_err(io::Error::other),
            done => done,
        }
    }

    /// Tells the session `text` together with its next prompt; it does not wake.
    pub fn tell_at_start(&self, text: &str) -> io::Result<()> {
        let body = json!({ "text": text, "description": text, "resume": false });
        self.say(&self.session, "synthetic", &body)
    }

    /// Tells the session the user is in `message`: it wakes one at rest and reaches a turn before its next step. What the user
    /// has begun to write in the window stays.
    pub fn tell(&self, message: &Message) -> io::Result<Told> {
        let Some((session, state)) = self.shared.now() else {
            return Ok(Told::No);
        };
        match state {
            ClaudeState::Idle => {}
            // It is looked at again.
            ClaudeState::Busy if message.idle => return Ok(Told::Waiting),
            ClaudeState::Busy => {}
            ClaudeState::Unknown if !message.idle => {}
            ClaudeState::Unknown | ClaudeState::Asking | ClaudeState::Ended => return Ok(Told::No),
        }
        let body = json!({ "text": message.text, "description": message.text });
        match self.say_as(&message.id, &session, "synthetic", body) {
            Ok(()) => Ok(Told::Given),
            Err(e) if is_no(&e) => {
                crate::diag_warn!("opencode", "kodare: a message was not taken: {e}");
                Ok(Told::No)
            }
            Err(e) => {
                lock(&self.unsure).insert(message.id.clone());
                Err(e)
            }
        }
    }

    /// A message that was given cannot be taken back; an error: it may have been.
    pub fn untell(&self, message: &str) -> io::Result<bool> {
        if lock(&self.unsure).contains(message) {
            return Err(io::Error::other("the server did not answer"));
        }
        Ok(false)
    }

    /// The server's; the agent's commands run below it.
    pub fn pid(&self) -> Option<i32> {
        let running = !self.has_ended();
        i32::try_from(self.server.pid()).ok().filter(|_| running)
    }

    /// Has the server end, which stops what it does. Returns at once.
    pub fn end(&self) {
        self.server.end();
    }

    pub fn has_ended(&self) -> bool {
        self.server.has_ended()
    }

    pub fn kill(&self) {
        self.server.kill();
    }
}

/// A server refuses an id that does not begin so.
const SESSION: &str = "ses_";

fn new_session() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    format!("{SESSION}{}", &id[..26])
}

const ELSEWHERE: &str =
    "The last session seems to be in work in another opencode, and two at once would spoil it: a new one is started.";
/// So much later than Kodare heard of it can work still have been recorded.
const RECORDED_WITHIN: i64 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Found {
    Free,
    Missing,
    InWork,
}

/// Servers do not see what the others run, but all write to one database when a session began and stopped working. One that
/// ends at work, killed or not, leaves that as it was: what began later than Kodare last heard its own begin is another's.
fn look_for(address: &Address, kept: &Kept, session: &str) -> io::Result<Found> {
    match address.call("GET", &format!("/api/session/{session}"), None) {
        Ok(found) => {
            let time = |name: &str| found["data"]["time"][name].as_i64().unwrap_or(0);
            // Gone on in, what only a line of Kodare's began is not kept as work.
            let cut = kept.working || kept.resumed;
            let late = if cut { RECORDED_WITHIN } else { 0 };
            let in_work = time("busy") > time("idle").max(kept.seen + late);
            Ok(if in_work { Found::InWork } else { Found::Free })
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Found::Missing),
        Err(e) => Err(e),
    }
}

fn write(path: &Path, kept: &Kept) {
    if let Err(e) = session_keep::write(path, kept) {
        crate::diag_warn!("opencode", "kodare: the session is not kept: {e}");
    }
}

/// The server's first line of JSON says where it is; a profile may have written before it. What it writes later is read and
/// dropped, as a full pipe would stop it.
fn address_from(out: ChildStdout, password: String) -> io::Result<Address> {
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("kodare-opencode-out".into())
        .spawn(move || {
            let mut out = BufReader::new(out);
            let mut line = Vec::new();
            loop {
                line.clear();
                if out.read_until(b'\n', &mut line).unwrap_or(0) == 0 {
                    return;
                }
                let said = serde_json::from_slice::<Value>(&line).ok();
                if let Some(url) = said.as_ref().and_then(|s| s["url"].as_str()) {
                    if let Some(address) = Address::of(url, USER, &password) {
                        let _ = tx.send(address);
                        break;
                    }
                }
            }
            let _ = io::copy(&mut out, &mut io::sink());
        })?;
    rx.recv_timeout(STARTS_WITHIN).map_err(|e| match e {
        RecvTimeoutError::Timeout => io::ErrorKind::TimedOut.into(),
        RecvTimeoutError::Disconnected => io::Error::other("it ended at once"),
    })
}

/// Hears the events until the server has ended.
fn follow(shared: &Shared, server: &Weak<Companion>, events: Events) {
    let mut events = Some(events);
    let mut pause = FIRST_PAUSE;
    loop {
        if let Some(events) = events.take() {
            pause = FIRST_PAUSE;
            for event in events {
                shared.heard(&event);
            }
            shared.lost();
        }
        std::thread::sleep(pause);
        pause = (pause * 2).min(LONGEST_PAUSE);
        if server.upgrade().is_none_or(|s| s.has_ended()) {
            *lock(&shared.known) = Known::Gone;
            return;
        }
        events = shared.again().ok();
    }
}

impl Shared {
    fn heard(&self, event: &Value) {
        if let Known::Heard(sessions) = &mut *lock(&self.known) {
            sessions.heard(event, now_ms());
            self.keep(sessions);
        }
    }

    /// The session the user is in, and its state; None while that is not known.
    fn now(&self) -> Option<(String, ClaudeState)> {
        match &*lock(&self.known) {
            Known::Heard(sessions) => {
                Some((sessions.current().to_owned(), sessions.status().state))
            }
            Known::Lost(_) | Known::Gone => None,
        }
    }

    fn is_working(&self) -> bool {
        match &*lock(&self.known) {
            Known::Heard(sessions) | Known::Lost(sessions) => sessions.is_working(),
            Known::Gone => false,
        }
    }

    fn keep(&self, sessions: &Sessions) {
        let mut keeping = lock(&self.keeping);
        let Some((path, kept)) = keeping.as_mut() else {
            return;
        };
        let seen = kept.seen.max(sessions.began());
        let now = if sessions.has_begun() {
            Kept {
                session: Some(sessions.current().to_owned()),
                working: sessions.is_working(),
                seen,
                resumed: false,
                ..kept.clone()
            }
        } else if path.exists() {
            // Gone on in, and only a line of Kodare's since.
            Kept {
                seen,
                ..kept.clone()
            }
        } else {
            return;
        };
        if now != *kept || !path.exists() {
            write(path, &now);
            *kept = now;
        }
    }

    fn lost(&self) {
        let mut known = lock(&self.known);
        if let Known::Heard(sessions) = &*known {
            *known = Known::Lost(sessions.clone());
        }
    }

    /// Connects again and asks what the events since would have said. They are heard first, so that nothing falls between.
    fn again(&self) -> io::Result<Events> {
        let events = self.address.events("/api/event")?;
        let current = match &*lock(&self.known) {
            Known::Heard(sessions) | Known::Lost(sessions) => sessions.current().to_owned(),
            Known::Gone => return Err(io::ErrorKind::NotConnected.into()),
        };
        let asked = self.ask(&current)?;
        let mut known = lock(&self.known);
        if let Known::Lost(sessions) = &*known {
            let mut sessions = sessions.clone();
            sessions.answered(asked, now_ms());
            self.keep(&sessions);
            *known = Known::Heard(sessions);
        }
        Ok(events)
    }

    fn ask(&self, current: &str) -> io::Result<Asked> {
        let get = |path: String| self.address.call("GET", &path, None);
        let mut asked = Asked {
            running: Vec::new(),
            asks: Vec::new(),
            end: end_of(&get(format!("/api/session/{current}"))?["data"]),
        };
        let mut ids = Vec::new();
        sessions_in(&get("/api/session/active".into())?, &mut ids);
        for id in ids {
            let session = get(format!("/api/session/{id}"))?;
            for what in ["permission", "form"] {
                let open = get(format!("/api/session/{id}/{what}"))?;
                let open = open["data"].as_array().into_iter().flatten();
                let open = open.filter_map(|o| Some((id.clone(), o["id"].as_str()?.to_owned())));
                asked.asks.extend(open);
            }
            asked
                .running
                .push((id, session["data"]["parentID"].is_string()));
        }
        Ok(asked)
    }
}

/// How the last turn of a session ended that does not run.
fn end_of(session: &Value) -> End {
    match session["outcome"].as_str() {
        None => End::Fresh,
        Some("succeeded") => End::Done,
        Some("failed") => End::Failed { quota: false },
        Some(_) => End::Stopped,
    }
}

/// The ids in the list of those that run, whether they are its keys or stand in it.
fn sessions_in(value: &Value, ids: &mut Vec<String>) {
    let mut add = |text: &str| {
        if is_session(text) && !ids.iter().any(|id| id == text) {
            ids.push(text.to_owned());
        }
    };
    match value {
        Value::String(text) => add(text),
        Value::Array(all) => all.iter().for_each(|v| sessions_in(v, ids)),
        Value::Object(all) => {
            all.keys().for_each(|k| add(k));
            all.values().for_each(|v| sessions_in(v, ids));
        }
        _ => {}
    }
}

/// Nothing else becomes an argument or part of a path.
pub fn is_session(id: &str) -> bool {
    let rest = id.strip_prefix(SESSION).unwrap_or_default();
    (1..=60).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric())
}
