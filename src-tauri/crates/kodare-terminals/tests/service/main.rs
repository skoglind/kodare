//! The terminals' service over its real socket, with real shells: what a window can do, what stays when it goes, and who is
//! turned away. The service runs in this process, so the only program it lets in is this one.
#![cfg(target_os = "linux")]

mod recorded;

use std::io::Write;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use kodare_core::error::AppResult;
use kodare_core::platform::process;
use kodare_core::time::now_ms;
use kodare_terminals::agent::claude::hooks::hook_run_from;
use kodare_terminals::agent::AgentId;
use kodare_terminals::private_file::write_private;
use kodare_terminals::pty::claude_input::follow::clock;
use kodare_terminals::pty::claude_input::state::Clock;
use kodare_terminals::pty::manager::{Foreground, Role, SpawnResult};
use kodare_terminals::pty::session::{session_members, SessionEvent};
use kodare_terminals::pty::start::{Ask, Environment, Resume};
use kodare_terminals::service::client::{Client, News};
use kodare_terminals::service::door::{Door, Place};
use kodare_terminals::service::frame::{Frame, FrameError};
use kodare_terminals::service::known::{Kodare, Programs};
use kodare_terminals::service::launch::Launch;
use kodare_terminals::service::messages::{ProjectRef, Said};
use kodare_terminals::service::rules::Rules;
use kodare_terminals::service::server::Service;
use kodare_terminals::statusline::{snapshot_path, SNAPSHOT_VERSION};
use kodare_terminals::terminals::Terminals;
use kodare_terminals::usage_control::{UsageControl, STATE_FILE};
use kodare_testkit::part_args;
use serde_json::{json, Value};
use uuid::Uuid;

/// Names the socket to this test's own copy in a terminal.
const FROM_A_TERMINAL: &str = "TEST_SERVICE_RUNTIME";
const NAME: &str = "app.kodare.Test";

/// A home of the tests' own, before anything reads the environment: a login shell runs the user's files.
fn home() -> &'static Path {
    static HOME: OnceLock<tempfile::TempDir> = OnceLock::new();
    HOME.get_or_init(|| {
        let dir = private();
        kodare_testkit::remove_at_end(dir.path());
        // `slow`: a profile that takes its time.
        let profile = "PS1='$ '\nunset HISTFILE\n[ ! -e \"$HOME/slow\" ] || sleep 1\n";
        for name in [".profile", ".bash_profile"] {
            std::fs::write(dir.path().join(name), profile).unwrap();
        }
        for name in [
            "HOME",
            "XDG_CONFIG_HOME",
            "XDG_STATE_HOME",
            "XDG_DATA_HOME",
            "XDG_CACHE_HOME",
            "ZDOTDIR",
            "XDG_RUNTIME_DIR",
        ] {
            std::env::set_var(name, dir.path());
        }
        // Never the developer's own Claude Code.
        let path = std::env::var_os("PATH").unwrap();
        let without = std::env::split_paths(&path).filter(|dir| !dir.join("claude").exists());
        std::env::set_var("PATH", std::env::join_paths(without).unwrap());
        std::env::set_var("ONLY_THE_SERVICE", "1");
        dir
    })
    .path()
}

fn private() -> tempfile::TempDir {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    dir
}

fn own_program() -> PathBuf {
    process::exe(std::process::id()).unwrap()
}

struct Running {
    service: Arc<Service>,
    runtime: tempfile::TempDir,
    place: Place,
    thread: Option<std::thread::JoinHandle<()>>,
}

fn service_for(program: PathBuf, idle: Duration) -> Running {
    home();
    let runtime = private();
    let place = Place::new(runtime.path(), NAME).unwrap();
    running(program, idle, place, runtime)
}

fn running(program: PathBuf, idle: Duration, place: Place, runtime: tempfile::TempDir) -> Running {
    let door = Door::open(place.clone()).unwrap().unwrap();
    let service = Service::new("26.4.1", Arc::new(Kodare::Beside(program)), None);
    let runs = service.clone();
    let thread = std::thread::spawn(move || runs.run(door, idle));
    Running {
        service,
        runtime,
        place,
        thread: Some(thread),
    }
}

fn service() -> Running {
    service_for(own_program(), Duration::from_secs(60))
}

impl Running {
    fn window(&self) -> (Client, mpsc::Receiver<News>) {
        let (tell, told) = mpsc::channel();
        let news = move |new| drop(tell.send(new));
        let client = Client::connect(
            &self.place,
            &Programs::Beside(own_program()),
            "26.4.2",
            news,
        )
        .unwrap();
        (client, told)
    }

    fn leading(&self) -> Client {
        let (client, _) = self.window();
        client.lead().unwrap();
        client
    }

    fn raw(&self) -> UnixStream {
        let stream = self.place.connect().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream
    }

    fn ended(mut self) -> bool {
        let thread = self.thread.take().unwrap();
        let end = Instant::now() + Duration::from_secs(10);
        while !thread.is_finished() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        thread.is_finished() && !self.place.socket().exists()
    }
}

/// Its shells end with it, also when the test failed.
impl Drop for Running {
    fn drop(&mut self) {
        if self.thread.is_some() {
            if let Ok(client) =
                Client::connect(&self.place, &Programs::Beside(own_program()), "", |_| {})
            {
                let _ = client.stop(true);
            }
        }
    }
}

struct Project {
    _dir: tempfile::TempDir,
    root: PathBuf,
    uuid: Uuid,
}

fn project() -> Project {
    let dir = private();
    let root = dir.path().canonicalize().unwrap();
    Project {
        _dir: dir,
        root,
        uuid: Uuid::new_v4(),
    }
}

impl Project {
    fn sent(&self) -> ProjectRef {
        ProjectRef::new(self.uuid, &self.root)
    }
}

type Seen = Arc<Mutex<Vec<SessionEvent>>>;

fn sink() -> (Seen, impl Fn(SessionEvent) + Send + 'static) {
    let seen = Seen::default();
    let to = seen.clone();
    (seen, move |event| to.lock().unwrap().push(event))
}

fn text(seen: &Seen) -> String {
    let mut out = Vec::new();
    for event in seen.lock().unwrap().iter() {
        match event {
            SessionEvent::Output(bytes) | SessionEvent::Screen { bytes, .. } => out.extend(bytes),
            SessionEvent::Exit(_) => {}
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn eventually(what: &str, seen: &Seen, mut wanted: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(15);
    while !wanted() {
        assert!(Instant::now() < end, "timed out: {what}\n{}", text(seen));
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Within a moment: what the shell started and left is there until init has reaped it.
fn gone(shell: i32) -> bool {
    (0..200).any(|_| {
        std::thread::sleep(Duration::from_millis(10));
        session_members(shell).is_empty()
    })
}

fn ask() -> Ask {
    Ask {
        role: Role::Personal,
        agent: AgentId::Claude,
        cwd: None,
        size: (80, 24),
        install: false,
        prompt: None,
        choice: None,
    }
}

fn environment() -> Environment {
    let mut vars: Vec<_> = Environment::own().vars().to_vec();
    vars.retain(|(k, _)| k != "ONLY_THE_SERVICE");
    vars.push(("ONLY_THE_WINDOW".into(), "yes".into()));
    Environment::new(vars)
}

/// A script that a terminal finds as `name` in [`environment_with`] `bin`.
fn program(bin: &Path, name: &str, body: &str) {
    std::fs::create_dir_all(bin).unwrap();
    let path = bin.join(name);
    std::fs::write(&path, body).unwrap();
    let mode = std::os::unix::fs::PermissionsExt::from_mode(0o700);
    std::fs::set_permissions(path, mode).unwrap();
}

/// The programs in `bin` are found, and none of the developer's own.
fn environment_with(bin: &Path) -> Environment {
    let mut vars = environment().vars().to_vec();
    vars.retain(|(k, _)| k != "PATH");
    let path = format!("{}:/usr/bin:/bin", bin.display());
    vars.push(("PATH".into(), path.into()));
    Environment::new(vars)
}

/// In a project that the user has let in.
fn starts(
    client: &Client,
    project: &Project,
    ask: Ask,
    environment: &Environment,
) -> (AppResult<SpawnResult>, Seen) {
    let (seen, to) = sink();
    let resume = Resume::default();
    let started = client.start(project.sent(), ask, resume, environment, true, to);
    (started, seen)
}

/// With a prompt to type at.
fn start(client: &Client, project: &Project) -> (String, Seen) {
    let (started, seen) = starts(client, project, ask(), &environment());
    let started = started.unwrap();
    client
        .write(&started.session_id, b"echo re''ady\n")
        .unwrap();
    eventually("the shell", &seen, || text(&seen).contains("ready"));
    (started.session_id, seen)
}

fn pid_of(client: &Client, session: &str) -> i32 {
    let all = client.list().unwrap();
    all.iter().find(|t| t.session == session).unwrap().pid
}

/// Two projects, each with a shell in the service: their process ids. No window has them any more.
fn two_that_run(service: &Running) -> ([Project; 2], [i32; 2]) {
    let projects = [project(), project()];
    let client = service.leading();
    let pids = projects.each_ref().map(|project| {
        let (session, _) = start(&client, project);
        pid_of(&client, &session)
    });
    (projects, pids)
}

#[test]
fn nothing_starts_in_a_folder_the_user_has_not_let_in() {
    let (service, project) = (service(), project());
    let client = service.leading();
    let link = project.root.join("link");
    std::os::unix::fs::symlink(&project.root, &link).unwrap();
    for (let_in, root, answer) in [
        (false, project.root.as_path(), Err("Gated")),
        (true, &project.root, Ok(())),
        // The window says so each time.
        (false, &project.root, Err("Gated")),
        (true, &link, Err("Invalid")),
        (true, Path::new("x"), Err("Invalid")),
    ] {
        let project = ProjectRef::new(project.uuid, root);
        let resume = Resume::default();
        let started = client.start(project, ask(), resume, &environment(), let_in, |_| {});
        let is = started.map(drop).map_err(|e| e.kind());
        assert_eq!(is, answer, "{let_in} {}", root.display());
    }
}

/// D-Bus is no GUI: systemd gives each terminal a scope of its own over it.
#[test]
fn the_terminals_have_no_gui_dependency() {
    let root = env!("CARGO_MANIFEST_DIR");
    kodare_testkit::assert_no_gui_in_tree_but(root, "kodare-terminals", &["zbus"]);
}

#[test]
fn only_the_window_that_leads_has_the_terminals() {
    let (service, project) = (service(), project());
    let (first, told) = service.window();
    let (refused, _) = starts(&first, &project, ask(), &environment());
    assert_eq!(refused.unwrap_err().kind(), "Unavailable");
    first.lead().unwrap();
    let (session, seen) = start(&first, &project);

    let second = service.leading();
    let by = std::process::id();
    assert_eq!(
        told.recv_timeout(Duration::from_secs(5)),
        Ok(News::Led { by })
    );
    let before = text(&seen);
    assert_eq!(
        first.write(&session, b"echo no\n").unwrap_err().kind(),
        "UnknownSession"
    );
    for refused in [
        first.kill(&session),
        first.clear(&session),
        first.close_project(project.sent()),
        first.close(Vec::new()),
    ] {
        assert_eq!(refused.unwrap_err().kind(), "Unavailable");
    }
    let (seen_now, to) = sink();
    second
        .attach(project.sent(), Role::Personal, to)
        .unwrap()
        .unwrap();
    second.write(&session, b"echo se''cond\n").unwrap();
    eventually("the second window", &seen_now, || {
        text(&seen_now).contains("second")
    });
    assert_eq!(text(&seen), before, "the first one gets nothing more");
}

/// Claude Code is looked for first, which can take a while. Whoever leads by then hears of no terminal it did not
/// start, and none is left that nobody has.
#[test]
fn a_start_that_was_overtaken_leaves_no_terminal() {
    // In a process of its own: the login shell's answer is kept for the run, and the looking is then quick.
    let out = kodare_testkit::part("a_start_overtaken_while_it_looks").output();
    kodare_testkit::assert_part_passed(&out.unwrap());
}

#[test]
#[ignore = "run by a_start_that_was_overtaken_leaves_no_terminal"]
fn a_start_overtaken_while_it_looks() {
    let (service, project) = (service(), project());
    // The user's own Claude Code is not found there.
    let slow = Environment::new(vec![("PATH".into(), "/usr/bin:/bin".into())]);
    let marker = home().join("slow");
    std::fs::write(&marker, "").unwrap();
    let first = service.leading();
    let sent = project.sent();
    let started = std::thread::spawn(move || {
        let ask = Ask {
            role: Role::Claude,
            ..ask()
        };
        first.start(sent, ask, Resume::default(), &slow, true, |_| {})
    });
    std::thread::sleep(Duration::from_millis(100));
    let second = service.leading();
    let started = started.join().unwrap();
    std::fs::remove_file(marker).unwrap();
    assert_eq!(started.unwrap_err().kind(), "Unavailable");
    let found = second.attach(project.sent(), Role::Claude, |_| {});
    assert_eq!(found.unwrap(), None);
    assert!(second.list().unwrap().is_empty());
}

/// Its answer to a question it was never shown would be blind.
#[test]
fn a_window_types_only_where_it_has_been_given_the_screen() {
    let (service, project) = (service(), project());
    let first = service.leading();
    let (session, _) = start(&first, &project);
    drop(first);

    let mut raw = service.raw();
    let mut say = |value: Value| control(&mut raw, &value);
    say(json!({ "protocol": 2, "oldest": 2, "build": "x" }));
    say(json!({ "id": 1, "do": "lead" }));
    say(
        json!({ "id": 2, "do": "give", "session": session, "name": "n", "line": "y", "kind": { "kind": "prompt" } }),
    );
    Frame::Bytes {
        channel: 1,
        bytes: b"echo bl''ind\n".to_vec(),
    }
    .write(&mut raw)
    .unwrap();
    // In either order: a line is answered when it is done with.
    let left = std::cell::Cell::new(2);
    until(&mut raw, |said| {
        let one = matches!(said, Said::Refused { .. })
            || matches!(said, Said::Failed { id: 2, error } if error.kind == "UnknownSession");
        left.set(left.get() - i32::from(one));
        left.get() == 0
    });
    drop(raw);

    let after = service.leading();
    let (seen, to) = sink();
    after
        .attach(project.sent(), Role::Personal, to)
        .unwrap()
        .unwrap();
    after.write(&session, b"echo la''st\n").unwrap();
    eventually("the shell", &seen, || text(&seen).contains("last"));
    assert!(!text(&seen).contains("blind"));
}

#[test]
fn a_close_ends_all_but_what_is_kept_and_the_next_window_has_it() {
    let service = service();
    let (kept, ended) = (project(), project());
    let client = service.leading();
    let (goes_on, _) = start(&client, &kept);
    let (over, _) = start(&client, &ended);
    let (pid, other) = (pid_of(&client, &goes_on), pid_of(&client, &over));
    client.close(vec![kept.sent()]).unwrap();
    drop(client);
    assert!(gone(other));
    assert!(!session_members(pid).is_empty());

    // Another window that has other projects open leaves it alone, also when it keeps nothing.
    let client = service.leading();
    start(&client, &ended);
    client.close(Vec::new()).unwrap();
    drop(client);
    assert!(!session_members(pid).is_empty());

    // The one that has taken it back ends it as any other.
    let client = service.leading();
    let (_, to) = sink();
    let again = client.attach(kept.sent(), Role::Personal, to).unwrap();
    let again = again.unwrap();
    assert_eq!(again.session_id, goes_on);
    assert!(again.notice.unwrap().contains("went on"));
    client.close(Vec::new()).unwrap();
    assert!(gone(pid));
    assert!(service.ended());
}

/// Keeps what is typed to it in `input`, and writes the worklog once `save` is there.
const CLAUDE: &str = r#"#!/bin/sh
[ "$1" != --version ] || exec echo '2.1.357 (Claude Code)'
cd "$(dirname "$0")"
stty raw -echo
printf 'ready\r\n> '
exec 3<&0
cat <&3 >> input &
while [ ! -e save ]; do sleep 0.02; done
echo new >> .kodare/worklog/worklog.md
while :; do sleep 1; done
"#;

struct Working {
    service: Running,
    project: Project,
    session: String,
    pid: i32,
}

/// A Claude Code of a project with a worklog, and no window any more.
fn claude_alone(worklog: bool) -> Working {
    claude(worklog).0
}

/// A Claude Code of a project, and the window that has it.
fn claude(worklog: bool) -> (Working, Client) {
    let (service, project) = (service(), project());
    if worklog {
        std::fs::create_dir_all(project.root.join(".kodare/worklog")).unwrap();
        std::fs::write(project.root.join(".kodare/worklog/worklog.md"), "old\n").unwrap();
        let settings = r#"{ "aiWorkspace": { "directory": ".kodare" } }"#;
        std::fs::write(project.root.join(".kodare/settings.json"), settings).unwrap();
    }
    program(&project.root, "claude", CLAUDE);
    let client = service.leading();
    let ask = Ask {
        role: Role::Claude,
        ..ask()
    };
    let environment = environment_with(&project.root);
    let (started, seen) = starts(&client, &project, ask, &environment);
    let started = started.unwrap();
    eventually("Claude Code", &seen, || {
        text(&seen).contains("ready\r\n> ")
            && client.list().unwrap()[0].foreground == Foreground::Claude
    });
    let pid = pid_of(&client, &started.session_id);
    let working = Working {
        service,
        project,
        session: started.session_id,
        pid,
    };
    (working, client)
}

impl Working {
    /// Claude Code runs Kodare's hook with `event`: what it is answered.
    fn hook(&self, event: &str) -> String {
        // Of two events in the same millisecond the busier one stands.
        std::thread::sleep(Duration::from_millis(2));
        self.hook_at(event, json!({ "prompt": "go" }), now_ms())
    }

    /// `more`: the event's own fields.
    fn hook_at(&self, event: &str, more: Value, at: i64) -> String {
        let mut message = more;
        message["hook_event_name"] = event.into();
        message["session_id"] = "s".into();
        let (input, mut said) = (message.to_string(), Vec::new());
        let id = Some(self.session.as_str());
        hook_run_from(input.as_bytes(), Some(&runtime()), id, None, at, &mut said);
        String::from_utf8(said).unwrap()
    }

    /// The window's end is told by its connection.
    fn is_alone(&self) {
        eventually("the window is gone", &Seen::default(), || {
            self.service.service.while_alone(|_| ()).is_some()
        });
    }

    fn input(&self) -> String {
        std::fs::read_to_string(self.project.root.join("input")).unwrap_or_default()
    }

    fn is_asked(&self) {
        let none = Seen::default();
        eventually("it is asked to save", &none, || {
            self.input().ends_with('\r')
        });
        let line = "Kodare is about to close: bring .kodare/worklog/worklog.md up to date";
        assert!(self.input().starts_with(line), "{}", self.input());
    }

    /// Another program than the window, as `kodare --service stop`.
    fn stop(&self) -> std::thread::JoinHandle<Result<(), String>> {
        let (client, _) = self.service.window();
        std::thread::spawn(move || client.stop_after_saving().map_err(|e| e.to_string()))
    }
}

/// The tests' own, also when no service was started yet: never the developer's.
fn config() -> PathBuf {
    let home = home();
    let dir = kodare_core::xdg::config_dir().unwrap();
    assert!(dir.starts_with(home), "{dir:?}");
    dir
}

fn runtime() -> PathBuf {
    let home = home();
    let dir = kodare_core::platform::runtime_dir().unwrap();
    assert!(dir.starts_with(home), "{dir:?}");
    dir
}

/// The figures are the account's, so every test's: held by one that sets them or goes by them.
static ACCOUNT: Mutex<()> = Mutex::new(());

fn account() -> std::sync::MutexGuard<'static, ()> {
    ACCOUNT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The account's figures, as Claude Code's statusline gave them.
fn five_hour(percent: f64, resets_in: i64) {
    let runtime = runtime();
    let now = kodare_core::time::now_ms();
    let figures = json!({
        "version": SNAPSHOT_VERSION,
        "capturedAt": now,
        "fiveHour": { "usedPercentage": percent, "resetsAt": now / 1000 + resets_in },
    });
    let file = snapshot_path(Some(&runtime)).unwrap();
    write_private(&file, figures.to_string().as_bytes()).unwrap();
}

/// A Claude Code of no window that the account's limit stopped, which is reset in an hour; the user trusts its project.
fn stopped_by_the_limit(trusted: bool) -> Working {
    let config = config();
    let _ = std::fs::remove_file(config.join(STATE_FILE));
    five_hour(100.0, 3600);
    let alone = claude_alone(false);
    let Project { root, uuid, .. } = &alone.project;
    kodare_core::project_trust::set(&config, uuid, root, trusted).unwrap();
    alone.hook("UserPromptSubmit");
    let limit = json!({ "error": "rate_limit" });
    alone.hook_at("StopFailure", limit, now_ms() + 1);
    alone.is_alone();
    alone
}

impl Working {
    fn after(&self, rules: &mut Rules, seconds: i64) {
        let Clock { now, wall } = clock();
        let ms = seconds * 1000;
        let then = Clock {
            now: now + ms,
            wall: wall + ms,
        };
        rules.step(&self.service.service, then);
    }

    fn told_to_go_on(&self) -> usize {
        self.input().matches("Kodare: the usage is back").count()
    }

    fn is_held(&self) -> bool {
        let control = UsageControl::new(Some(config()), Some(runtime()));
        control.with(&self.project.uuid, |entry| entry.held.is_some())
    }
}

#[test]
fn without_a_window_what_the_limit_stopped_goes_on_once_after_the_reset() {
    let _account = account();
    let alone = stopped_by_the_limit(true);
    let mut rules = Rules::default();
    for seconds in [0, 60, 3500] {
        alone.after(&mut rules, seconds);
        assert!(alone.is_held(), "{seconds}");
    }
    assert_eq!(alone.told_to_go_on(), 0);
    alone.after(&mut rules, 3700);
    eventually("it is told", &Seen::default(), || {
        alone.input().ends_with('\r') && !alone.is_held()
    });
    for seconds in [3710, 3800] {
        alone.after(&mut rules, seconds);
    }
    assert_eq!(alone.told_to_go_on(), 1);
    // Nor by a window, or a service that starts anew.
    alone.after(&mut Rules::default(), 3900);
    assert_eq!(alone.told_to_go_on(), 1);
}

#[test]
fn without_a_window_nothing_goes_on_that_the_user_stopped_or_does_not_trust() {
    let _account = account();
    for trusted in [false, true] {
        let alone = stopped_by_the_limit(trusted);
        let mut rules = Rules::default();
        alone.after(&mut rules, 0);
        if trusted {
            let control = UsageControl::new(Some(config()), Some(runtime()));
            control.with(&alone.project.uuid, |entry| {
                entry.held.as_mut().unwrap().cancelled = true;
            });
        }
        for seconds in [3700, 3800] {
            alone.after(&mut rules, seconds);
        }
        assert_eq!(alone.input(), "", "{trusted}");
        // The window asks the user when it opens.
        assert_eq!(alone.is_held(), !trusted);
    }
}

#[test]
fn without_a_window_claude_code_saves_its_status_before_the_end() {
    let alone = claude_alone(true);
    let stopping = alone.stop();
    alone.is_asked();
    assert!(!stopping.is_finished() && !session_members(alone.pid).is_empty());
    std::fs::write(alone.project.root.join("save"), "").unwrap();
    assert_eq!(stopping.join().unwrap(), Ok(()));
    assert!(gone(alone.pid));
    assert!(alone.service.ended());
}

fn is_not_waited_for(once_asked: impl FnOnce(&Working)) {
    let alone = claude_alone(true);
    let stopping = alone.stop();
    alone.is_asked();
    once_asked(&alone);
    let asked = Instant::now();
    assert_eq!(stopping.join().unwrap(), Ok(()));
    assert!(asked.elapsed() < Duration::from_secs(30));
    assert!(alone.service.ended());
}

#[test]
fn a_claude_code_that_ends_is_not_waited_for() {
    is_not_waited_for(|alone| {
        let claude = session_members(alone.pid).into_iter();
        let claude = claude.filter(|pid| *pid != alone.pid);
        claude.for_each(|pid| process::signal(pid, libc::SIGKILL));
    });
}

#[test]
fn a_claude_code_that_does_not_write_is_not_waited_for() {
    is_not_waited_for(|alone| {
        alone.hook("UserPromptSubmit");
        alone.hook("Stop");
    });
}

#[test]
fn a_window_that_opens_meanwhile_calls_the_end_off() {
    let alone = claude_alone(true);
    let stopping = alone.stop();
    alone.is_asked();
    let client = alone.service.leading();
    let refused = stopping.join().unwrap().unwrap_err();
    assert!(refused.contains("Kodare was opened"), "{refused}");
    assert!(!session_members(alone.pid).is_empty());
    // It has saved with its own way of asking before it closes.
    client.stop(true).unwrap();
    assert!(gone(alone.pid));
    assert!(alone.service.ended());
}

/// A Kodare with the terminals of two projects, `a` and `b`, in the service.
fn kodare_at(place: Place, a: &Project, b: &Project) -> Terminals {
    let launch = Launch {
        place,
        name: NAME.into(),
        programs: Programs::Beside(own_program()),
        build: "26.4.2".into(),
    };
    let kodare = Terminals::over(Arc::default()).with_service(Ok(launch), true, |_| {});
    for (id, project) in [("a", a), ("b", b)] {
        let sent = project.sent();
        kodare.know(id, sent.uuid, &sent.root().unwrap());
    }
    kodare
}

#[test]
fn closing_kodare_keeps_the_projects_it_was_told_to_but_not_at_logout() {
    for asked in [true, false] {
        let service = service();
        let ([a, b], [pid, other]) = two_that_run(&service);
        let kodare = kodare_at(service.place.clone(), &a, &b);
        kodare.keep(&["b".into()]);
        kodare.keep(&["a".into(), "not open".into()]);
        kodare.close(asked);
        assert!(gone(other));
        if asked {
            assert!(!session_members(pid).is_empty());
        } else {
            assert!(gone(pid));
        }
        if asked {
            service.window().0.stop(true).unwrap();
        }
        assert!(service.ended());
    }
}

#[test]
fn the_service_ends_when_it_has_nothing_to_be_there_for() {
    let idle = Duration::from_millis(300);
    assert!(
        service_for(own_program(), idle).ended(),
        "without any window"
    );

    let (service, project) = (service_for(own_program(), idle), project());
    let client = service.leading();
    std::thread::sleep(idle * 3);
    let (session, _) = start(&client, &project);
    drop(client);
    std::thread::sleep(idle * 3);
    let client = service.leading();
    client.kill(&session).unwrap();
    drop(client);
    assert!(service.ended());
}

#[test]
fn long_output_comes_whole_and_waits_for_the_page() {
    const LINES: u32 = 900_000;
    let (service, project) = (service(), project());
    let client = service.leading();
    let (session, seen) = start(&client, &project);
    let length = || -> usize {
        let of = |event: &SessionEvent| match event {
            SessionEvent::Output(bytes) => bytes.len(),
            SessionEvent::Screen { .. } => panic!("the page was left behind"),
            SessionEvent::Exit(_) => 0,
        };
        seen.lock().unwrap().iter().map(of).sum()
    };
    let begun = length();
    let line = format!("stty -onlcr; echo be''gin; seq 1 {LINES}; echo en''d\n");
    client.write(&session, line.as_bytes()).unwrap();
    // Not acknowledged, the program waits: at most what the page may hold.
    eventually("the page is full", &Seen::default(), || {
        length() - begun >= 4 << 20
    });
    std::thread::sleep(Duration::from_millis(300));
    let held = length() - begun;
    assert!(held < 5 << 20, "{held}");
    let mut done = 0;
    let ends = |seen: &Seen| match seen.lock().unwrap().last() {
        Some(SessionEvent::Output(bytes)) => bytes.ends_with(b"$ "),
        _ => false,
    };
    eventually("the rest", &Seen::default(), || {
        let now = length();
        client.ack(&session, (now - done) as u64).unwrap();
        done = now;
        ends(&seen) && text(&seen).contains("\nend\n")
    });
    let all = text(&seen);
    let (_, output) = all.split_once("begin\n").unwrap();
    let mut lines = output.lines();
    for n in 1..=LINES {
        assert_eq!(lines.next(), Some(n.to_string().as_str()));
    }
}

#[test]
fn another_program_is_turned_away() {
    let service = service_for("/bin/sh".into(), Duration::from_millis(500));
    let connected = Client::connect(
        &service.place,
        &Programs::Beside(own_program()),
        "x",
        |_| {},
    );
    assert!(connected.is_err());
    // The window asks the same of the service.
    let service = self::service();
    let error = Client::connect(
        &service.place,
        &Programs::Beside("/bin/sh".into()),
        "x",
        |_| {},
    );
    assert!(error.err().unwrap().to_string().contains("not Kodare"));
}

#[test]
#[ignore = "run by kodare_itself_is_turned_away_in_a_terminal"]
fn helper_in_a_terminal() {
    let runtime = std::env::var_os(FROM_A_TERMINAL).unwrap();
    let place = Place::new(Path::new(&runtime), NAME).unwrap();
    let connected = Client::connect(&place, &Programs::Beside(own_program()), "x", |_| {});
    println!(
        "in the terminal: {}",
        match connected {
            Ok(_) => "let in".into(),
            Err(e) => format!("{:?}, {e}", e.kind()),
        }
    );
}

#[test]
fn kodare_itself_is_turned_away_in_a_terminal() {
    let (service, project) = (service(), project());
    let client = service.leading();
    let (session, seen) = start(&client, &project);
    let line = format!(
        "{FROM_A_TERMINAL}='{}' '{}' {}\n",
        service.runtime.path().display(),
        own_program().display(),
        part_args("helper_in_a_terminal").join(" ")
    );
    client.write(&session, line.as_bytes()).unwrap();
    eventually("the answer", &seen, || {
        text(&seen).contains("in the terminal: ")
    });
    // Not only hung up on, as by a service that is about to end: nobody tries again.
    let said = text(&seen).replace(['\r', '\n'], "");
    assert!(
        said.contains("PermissionDenied, the terminals' service turned this process away"),
        "{said}"
    );
}

fn control(to: &mut UnixStream, value: &Value) {
    Frame::Control(value.to_string().into_bytes())
        .write(to)
        .unwrap();
}

/// Reads until `last`, without the service's hello.
fn until(from: &mut UnixStream, last: impl Fn(&Said) -> bool) -> Vec<Said> {
    let mut said = Vec::new();
    loop {
        let Frame::Control(json) = Frame::read(from).unwrap() else {
            continue;
        };
        let Ok(one) = serde_json::from_slice::<Said>(&json) else {
            continue;
        };
        said.push(one);
        if last(said.last().unwrap()) {
            return said;
        }
    }
}

#[test]
fn a_kodare_of_another_version_can_list_and_stop_and_nothing_else() {
    let (service, project) = (service(), project());
    let client = service.leading();
    let (session, _) = start(&client, &project);
    let pid = pid_of(&client, &session);

    let mut later = service.raw();
    control(
        &mut later,
        &json!({ "protocol": 9, "oldest": 8, "build": "27.1.1", "more": true }),
    );
    control(&mut later, &json!({ "id": 1, "do": "list" }));
    control(&mut later, &json!({ "id": 2, "do": "lead" }));
    control(
        &mut later,
        &json!({ "id": 3, "do": "kill", "session": session }),
    );
    let mut said = Vec::new();
    // Each is answered when it is done, in any order.
    while said.len() < 3 {
        said.extend(until(&mut later, |_| true));
    }
    let listed = |s: &Said| matches!(s, Said::Answer { id: 1, .. });
    assert!(
        said.iter().any(listed) && format!("{said:?}").contains(&session),
        "{said:?}"
    );
    let failed = |n: u64| {
        said.iter()
            .any(|s| matches!(s, Said::Failed { id, .. } if *id == n))
    };
    assert!(failed(2) && failed(3), "{said:?}");
    assert!(!session_members(pid).is_empty());
    control(
        &mut later,
        &json!({ "id": 4, "do": "stop", "asked": false }),
    );
    let none = Seen::default();
    eventually("the shells", &none, || session_members(pid).is_empty());
    assert!(service.ended());
}

#[test]
fn an_unknown_request_is_answered_and_nonsense_ends_the_connection() {
    let service = service();
    let hello = json!({ "protocol": 2, "oldest": 2, "build": "x" });
    let mut raw = service.raw();
    control(&mut raw, &hello);
    control(
        &mut raw,
        &json!({ "id": 5, "do": "typeThis", "text": "rm -rf" }),
    );
    until(&mut raw, |s| matches!(s, Said::Failed { id: 5, .. }));
    control(&mut raw, &json!({ "id": 6, "do": "list" }));
    until(&mut raw, |s| matches!(s, Said::Answer { id: 6, .. }));

    let ends = |mut raw: UnixStream| loop {
        match Frame::read(&mut raw) {
            Ok(_) => {}
            Err(FrameError::Closed) => return true,
            // What it had not read of ours is lost: also an end.
            Err(FrameError::Io(e)) => return e.kind() == std::io::ErrorKind::ConnectionReset,
            Err(_) => return false,
        }
    };
    Frame::Control(b"{".to_vec()).write(&mut raw).unwrap();
    assert!(ends(raw));
    for nonsense in [
        &b"GET / HTTP/1.1\r\n\r\n"[..],
        b"\x01\xff\xff\xff\xff",
        b"\x01\0\0\0\x02{}",
    ] {
        let mut raw = service.raw();
        raw.write_all(nonsense).unwrap();
        assert!(ends(raw), "{nonsense:?}");
    }
    // It serves the others as before.
    assert!(service.leading().list().unwrap().is_empty());
}
