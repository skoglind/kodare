//! The terminals' service as the program Kodare starts, when a window, a connection or the service is lost. This test's own
//! program stands in for the window, under the name `kodare`, beside `kodare-service`.
#![cfg(target_os = "linux")]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use kodare_core::platform::process;
use kodare_lib::pty::manager::{PtyManager, Role};
use kodare_lib::pty::session::session_members;
use kodare_lib::pty::start::{App, Ask, Project, Resume};
use kodare_lib::terminals::{Place, Terminals};
use kodare_terminals::service::launch::{Launch, PROGRAM};
use kodare_terminals::terminal_gate::TerminalGate;
use kodare_testkit::part_args;
use uuid::Uuid;

use super::support::term::{eventually, eventually_text, sink, Out};

/// What the copy of this program is to do; else it is a usual test run.
const PART: &str = "TEST_WINDOW_PART";
const ROOT: &str = "TEST_WINDOW_ROOT";
const UUID: &str = "TEST_WINDOW_UUID";
const NAME: &str = "app.kodare.Test";
const NO_BUS: &str = "unix:path=/nowhere";

struct World {
    dir: tempfile::TempDir,
    /// Beside the programs, which are too large to copy for each test.
    bin: tempfile::TempDir,
}

impl World {
    fn new() -> World {
        use std::os::unix::fs::PermissionsExt;
        let private = || std::fs::Permissions::from_mode(0o700);
        let w = World {
            dir: tempfile::tempdir().unwrap(),
            bin: tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap(),
        };
        for name in ["home", "run", "p"] {
            std::fs::create_dir(w.path(name)).unwrap();
            std::fs::set_permissions(w.path(name), private()).unwrap();
        }
        let own = process::exe(std::process::id()).unwrap();
        std::fs::hard_link(own, w.bin("kodare")).unwrap();
        std::fs::hard_link(env!("CARGO_BIN_EXE_kodare-service"), w.bin(PROGRAM)).unwrap();
        for file in [".profile", ".bash_profile"] {
            std::fs::write(w.path("home").join(file), "PS1='$ '\nunset HISTFILE\n").unwrap();
        }
        w
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().canonicalize().unwrap().join(name)
    }

    fn bin(&self, name: &str) -> PathBuf {
        self.bin.path().canonicalize().unwrap().join(name)
    }

    /// The window: this program's `part`, in this world. `systemd`: the user's own user manager can be reached.
    fn window(&self, part: &str, uuid: &Uuid, systemd: bool) -> Command {
        let mut cmd = Command::new(self.bin("kodare"));
        cmd.args(part_args("terminal_service::the_windows_part"))
            .env(PART, part)
            .env(ROOT, self.path("p"))
            .env(UUID, uuid.to_string())
            .env("ONLY_THE_WINDOW", "yes")
            .env("XDG_RUNTIME_DIR", self.path("run"))
            .stdout(Stdio::piped());
        for name in [
            "HOME",
            "ZDOTDIR",
            "XDG_CONFIG_HOME",
            "XDG_STATE_HOME",
            "XDG_DATA_HOME",
            "XDG_CACHE_HOME",
        ] {
            cmd.env(name, self.path("home"));
        }
        if !systemd {
            cmd.env("DBUS_SESSION_BUS_ADDRESS", NO_BUS);
        } else if let Some(real) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from) {
            for name in ["systemd", "bus"] {
                let link = self.path("run").join(name);
                let _ = std::os::unix::fs::symlink(real.join(name), link);
            }
        }
        cmd
    }

    fn socket(&self) -> PathBuf {
        self.path("run/kodare/service").join(format!("{NAME}.sock"))
    }
}

/// A test that failed leaves no service behind.
impl Drop for World {
    fn drop(&mut self) {
        let own = self.bin("");
        for pid in process::pids() {
            let Some(exe) = process::exe(pid as u32) else {
                continue;
            };
            if exe.starts_with(&own) && exe.file_name() == Some(PROGRAM.as_ref()) {
                process::signal(pid, libc::SIGTERM);
            }
        }
    }
}

/// Reads what a window says, line by line.
struct Window {
    child: Child,
    lines: std::io::Lines<std::io::BufReader<std::process::ChildStdout>>,
}

impl Window {
    fn open(mut cmd: Command) -> Window {
        use std::io::BufRead;
        let mut child = cmd.spawn().unwrap();
        let out = child.stdout.take().unwrap();
        Window {
            child,
            lines: std::io::BufReader::new(out).lines(),
        }
    }

    /// The rest of the line that begins with `key`.
    fn says(&mut self, key: &str) -> String {
        for line in self.lines.by_ref() {
            let line = line.unwrap();
            if let Some(rest) = line.split_once(&format!("@{key} ")) {
                return rest.1.to_owned();
            }
        }
        panic!("the window ended without {key}");
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn ask(role: Role) -> Ask {
    Ask {
        role,
        agent: Default::default(),
        cwd: None,
        size: (80, 24),
        install: false,
        prompt: None,
        choice: None,
    }
}

fn start(terminals: &Terminals, id: &str, root: &Path, uuid: &Uuid, role: Role) -> (String, Out) {
    let gate = TerminalGate::default();
    gate.start(root);
    let app = App {
        worklog: &|_, _, _| Resume::default(),
        environment: None,
        open: &|| true,
    };
    let (out, to) = sink();
    let project = Project { id, root, uuid };
    let started = terminals.start(&gate, project, ask(role), app, to).unwrap();
    terminals
        .write(&started.session_id, b"echo re''ady\n")
        .unwrap();
    eventually_text("the shell", &out, |t| t.contains("ready"));
    (started.session_id, out)
}

fn with_service() -> Terminals {
    let launch = Launch::of_this(NAME, "26.4.1").map_err(|e| e.to_string());
    Terminals::over(Arc::new(PtyManager::default())).with_service(launch, true, |_| {})
}

/// The window's side, in the copy.
#[test]
#[ignore = "run by the tests that need a window"]
fn the_windows_part() {
    let part = std::env::var(PART).unwrap();
    let root = PathBuf::from(std::env::var_os(ROOT).unwrap());
    let uuid: Uuid = std::env::var(UUID).unwrap().parse().unwrap();
    let terminals = with_service();
    match part.as_str() {
        "first" => {
            assert_eq!(terminals.place(), Place::Later);
            let (session, out) = start(&terminals, "p1", &root, &uuid, Role::Personal);
            terminals
                .write(&session, b"KEPT=\"<$ONLY_THE_WINDOW>\"; echo se''t\n")
                .unwrap();
            eventually_text("the variable", &out, |t| t.contains("set"));
            let Place::Service { pid, .. } = terminals.place() else {
                panic!("{:?}", terminals.place());
            };
            println!("@service {pid}");
            println!("@session {session}");
            println!("@shell {}", terminals.shells()[0].3);
            println!("@alone yes");
            std::thread::sleep(Duration::from_secs(60));
        }
        "second" => {
            // Another opening of the project, in a window that knows nothing of the first.
            terminals.know("p2", uuid, &root);
            assert!(terminals.runs("p2", Role::Personal));
            assert!(!terminals.runs("p2", Role::Claude));
            let (out, to) = sink();
            let found = terminals.attach("p2", Role::Personal, to).unwrap().unwrap();
            println!("@session {}", found.session_id);
            terminals
                .write(&found.session_id, b"echo \"$KEPT-$$\"\n")
                .unwrap();
            eventually_text("the shell", &out, |t| t.contains("<yes>-"));
            println!("@shell {}", terminals.shells()[0].3);
            terminals.close(true);
            println!("@closed now");
        }
        // The service itself is killed under the window.
        "killed" => {
            start(&terminals, "p1", &root, &uuid, Role::Personal);
            let shell = terminals.shells()[0].3;
            let Place::Service { pid, .. } = terminals.place() else {
                panic!("{:?}", terminals.place());
            };
            process::signal(pid as i32, libc::SIGKILL);
            eventually("the page is told", Duration::from_secs(5), || {
                terminals.shells().is_empty()
            });
            eventually("the shell ends", Duration::from_secs(5), || {
                session_members(shell).is_empty()
            });
            // Nothing to end, and nothing to wait for.
            let before = Instant::now();
            terminals.kill_project("p1");
            assert!(before.elapsed() < Duration::from_secs(3));
            // The next terminal has a service again.
            start(&terminals, "p1", &root, &uuid, Role::Personal);
            assert!(matches!(terminals.place(), Place::Service { pid: now, .. } if now != pid));
            terminals.close(true);
            println!("@killed done");
        }
        other => panic!("{other}"),
    }
}

fn is_there(pid: i32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

fn cgroup(pid: i32) -> String {
    std::fs::read_to_string(format!("/proc/{pid}/cgroup")).unwrap_or_default()
}

/// `kill -9` on the window, and the next one goes on in the same shell. Closing that one ends everything.
fn outlives_its_window(systemd: bool) {
    let (w, uuid) = (World::new(), Uuid::new_v4());
    let mut first = Window::open(w.window("first", &uuid, systemd));
    let service: i32 = first.says("service").parse().unwrap();
    let session = first.says("session");
    let shell: i32 = first.says("shell").parse().unwrap();
    let window = first.child.id();
    first.says("alone");
    if systemd {
        let below = kodare_core::platform::process_tree::descendants(&process::table(), window);
        assert!(!below.contains(&(service as u32)));
        let unit = format!("{NAME}.terminals-");
        assert!(cgroup(service).contains(&unit), "{}", cgroup(service));
        assert!(!cgroup(window as i32).contains(&unit));
    }

    first.child.kill().unwrap();
    first.child.wait().unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert!(is_there(service) && !session_members(shell).is_empty());

    let mut second = Window::open(w.window("second", &uuid, systemd));
    assert_eq!(second.says("session"), session);
    assert_eq!(second.says("shell").parse::<i32>().unwrap(), shell);
    second.says("closed");
    eventually("the service has ended", Duration::from_secs(10), || {
        !is_there(service) && session_members(shell).is_empty() && !w.socket().exists()
    });
}

#[test]
fn the_terminals_outlive_a_killed_window() {
    outlives_its_window(false);
}

/// Also in a unit of its own, where the user has systemd.
#[test]
fn the_service_has_a_unit_of_its_own() {
    let reached = Command::new("systemctl")
        .args(["--user", "show-environment"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if kodare_testkit::need_that(reached, "a systemd user manager") {
        outlives_its_window(true);
    }
}

#[test]
fn a_service_that_was_killed_is_followed_by_another() {
    let w = World::new();
    let mut window = Window::open(w.window("killed", &Uuid::new_v4(), false));
    window.says("killed");
}
