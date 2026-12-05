//! zsh and fish as the user's login shell (TASK-000066, T-INV-75c; AC-M2-27, AC-M3-37 rest): the upper terminal's
//! launcher (`pty/claude.rs` `LAUNCHER`, `quote`, `with_first_command`) and "Open in terminal" (`pty/cd.rs`) run
//! through each shell as Kodare starts it — a login shell in a PTY with an empty HOME — with a fake `claude`.
//!
//! The shells: `KODARE_TEST_SHELLS` (absolute paths, space-separated; each must exist), else zsh and fish where they
//! are installed (/usr/bin/zsh, /usr/bin/fish); none: the tests pass with a note. CI installs both in its test
//! container (ci.yml), and `build/login-shells-test.sh` runs these tests in a Fedora container with them.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::pty::cd::cd_in_terminal;
use kodare_lib::pty::claude::{session_spec_with_hooks, Hooks};
use kodare_lib::pty::manager::{Foreground, PtyManager, Role};
use kodare_lib::pty::session::{SessionEvent, SpawnSpec};
use kodare_lib::settings::ClaudeSettings;

mod support;

/// The shells to test (see the module comment).
fn shells() -> Vec<PathBuf> {
    if let Ok(list) = std::env::var("KODARE_TEST_SHELLS") {
        let shells: Vec<PathBuf> = list.split_whitespace().map(PathBuf::from).collect();
        for s in &shells {
            assert!(
                s.is_file(),
                "KODARE_TEST_SHELLS names {}, which does not exist",
                s.display()
            );
        }
        return shells;
    }
    let found: Vec<PathBuf> = ["/usr/bin/zsh", "/usr/bin/fish"]
        .into_iter()
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .collect();
    if found.is_empty() {
        eprintln!("login_shells: neither zsh nor fish is installed; nothing tested here");
    }
    found
}

fn name(shell: &Path) -> String {
    shell.file_name().unwrap().to_string_lossy().into_owned()
}

type Out = Arc<Mutex<Vec<u8>>>;

/// The session's output, collected; a terminal query the shell waits for (fish asks for the primary device
/// attributes) is answered as a terminal would, through `answer`.
fn sink(answer: Arc<Mutex<Option<String>>>) -> (Out, impl Fn(SessionEvent) + Send + 'static) {
    let out: Out = Arc::default();
    let o = out.clone();
    (out, move |e| {
        if let SessionEvent::Output(b) = e {
            let mut v = o.lock().unwrap();
            v.extend_from_slice(&b);
            let t = String::from_utf8_lossy(&b);
            if t.contains("\x1b[c") || t.contains("\x1b[0c") {
                *answer.lock().unwrap() = Some("\x1b[?62;22c".into());
            }
        }
    })
}

fn text(out: &Out) -> String {
    String::from_utf8_lossy(&out.lock().unwrap()).into_owned()
}

/// A shell in a PTY, as a test drives it.
struct Term {
    manager: Arc<PtyManager>,
    id: String,
    out: Out,
    answer: Arc<Mutex<Option<String>>>,
    shell: String,
}

impl Term {
    fn spawn(manager: &Arc<PtyManager>, role: Role, spec: SpawnSpec, shell: &Path) -> Term {
        let answer = Arc::new(Mutex::new(None));
        let (out, sink) = sink(answer.clone());
        let id = manager.spawn("p", role, spec, sink).unwrap();
        Term {
            manager: manager.clone(),
            id,
            out,
            answer,
            shell: name(shell),
        }
    }

    /// Waits until `f` holds for the output (answering the terminal queries meanwhile).
    fn wait(&self, what: &str, mut f: impl FnMut(&str) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(a) = self.answer.lock().unwrap().take() {
                self.manager.write(&self.id, a.as_bytes()).unwrap();
            }
            let t = text(&self.out);
            if f(&t) {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "{}: timed out: {what}; output: {t:?}",
                self.shell
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn foreground_becomes(&self, want: Foreground) {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(a) = self.answer.lock().unwrap().take() {
                self.manager.write(&self.id, a.as_bytes()).unwrap();
            }
            let now = self.manager.foreground(&self.id).unwrap();
            if now == want {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "{}: the foreground is {now:?}, not {want:?}; output: {:?}",
                self.shell,
                text(&self.out)
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn write(&self, s: &str) {
        self.manager.write(&self.id, s.as_bytes()).unwrap();
    }

    /// Checks that an interactive shell of this kind runs at its prompt in `dir` (each shell asked in its own words).
    fn shell_remains(&self, dir: &Path) {
        self.foreground_becomes(Foreground::Shell);
        let marker = format!("shell-after:{}:{}:interactive", dir.display(), self.shell);
        let ask = match self.shell.as_str() {
            "fish" => "if status is-interactive; echo shell-after:$PWD:fish:inter''active; end\r"
                .to_string(),
            _ => format!(
                "case $- in *i*) echo \"shell-after:$PWD:{}:inter\"active;; esac\r",
                self.shell
            ),
        };
        self.write(&ask);
        self.wait("an interactive shell remains", |t| t.contains(&marker));
    }
}

/// An empty HOME (zsh's own start files only: an empty ~/.zshrc, as a zsh user has, so zsh's new-user wizard does not
/// start), the fakes' folder first on PATH.
struct World {
    dir: tempfile::TempDir,
}

impl World {
    fn new() -> Self {
        let w = World {
            dir: tempfile::tempdir().unwrap(),
        };
        std::fs::create_dir_all(w.home()).unwrap();
        std::fs::write(w.home().join(".zshrc"), "").unwrap();
        std::fs::create_dir_all(w.bin()).unwrap();
        w
    }
    fn home(&self) -> PathBuf {
        self.dir.path().join("home")
    }
    fn bin(&self) -> PathBuf {
        self.dir.path().join("bin")
    }
    /// The project folder: a space, an apostrophe, `#` and `%` in its name.
    fn project(&self) -> PathBuf {
        let p = self.dir.path().join("it's a #project %1");
        std::fs::create_dir_all(&p).unwrap();
        p.canonical().unwrap()
    }
    fn env(&self, spec: &mut SpawnSpec) {
        let path = format!("{}:/usr/local/bin:/usr/bin:/bin", self.bin().display());
        spec.env.push(("HOME".into(), self.home().into_os_string()));
        spec.env.push(("PATH".into(), path.into()));
        spec.env.push((
            "XDG_CONFIG_HOME".into(),
            self.home().join(".config").into_os_string(),
        ));
        spec.env.push((
            "XDG_DATA_HOME".into(),
            self.home().join(".local/share").into_os_string(),
        ));
        spec.env_remove.push("ZDOTDIR".into());
    }
}

fn claude_settings(path: Option<&str>) -> ClaudeSettings {
    ClaudeSettings {
        auto_start: true,
        auto_install: false,
        path: path.map(str::to_string),
        resume_from_worklog: true,
        ..ClaudeSettings::default()
    }
}

/// The fake `claude`: prints its directory and arguments, then waits for a line (Claude Code in the foreground)
/// and ends (`/exit`).
const FAKE_CLAUDE: &str = "#!/bin/sh\nprintf 'fake-claude-in:%s\\n' \"$(pwd)\"\nprintf 'fake-claude-args:%s:' \"$#\"\nfor a in \"$@\"; do printf '[%s]' \"$a\"; done\nprintf '\\n'\nread line\necho fake-claude-exit\n";

#[test]
fn claude_starts_in_the_project_with_its_arguments_and_leaving_it_keeps_the_login_shell() {
    // AC-M2-27: with zsh or fish as the login shell, the launcher starts Claude Code (from PATH, and a configured
    // claude.path with a space and an apostrophe) in the project with the resume line and the hooks' settings file as
    // single arguments; Claude Code is the terminal's foreground program; leaving it keeps that shell, interactive,
    // in the project.
    for shell in shells() {
        let w = World::new();
        support::write_program(&w.bin().join("claude"), FAKE_CLAUDE);
        let configured = support::write_program(
            &w.dir.path().join("it's my claude/claude"),
            &FAKE_CLAUDE.replace("fake-claude-in", "configured-claude-in"),
        );
        let prompt = "Kodare: read w/worklog/worklog.md (\"Current state\" first); it's $HOME `x` #1 %s ; done";
        const ARG: &str = "be brief; it's $HOME `id` #2 %s * \"q\"";
        let settings_file = w.dir.path().join("run dir/pty/abc-1.settings.json");
        let hooks = Hooks {
            settings: &settings_file,
            pty_id: "abc-1",
        };
        let project = w.project();
        for (claude_path, label) in [
            (None, "fake-claude-in"),
            (Some(configured.to_str().unwrap()), "configured-claude-in"),
        ] {
            // TASK-000114: start arguments, each one argument between the hooks' file and the prompt.
            let mut settings = claude_settings(claude_path);
            settings.args = vec!["--append-system-prompt".into(), ARG.into()];
            let (mut spec, notice, hooked) = session_spec_with_hooks(
                &settings,
                true,
                shell.clone(),
                project.clone(),
                80,
                24,
                Some(prompt),
                Some(hooks),
            );
            assert_eq!(notice, None, "{}", shell.display());
            assert!(hooked);
            w.env(&mut spec);
            let manager = Arc::new(PtyManager::default());
            let term = Term::spawn(&manager, Role::Claude, spec, &shell);
            term.wait("claude ran in the project", |t| {
                t.contains(&format!("{label}:{}", project.display()))
            });
            term.wait("claude got its arguments", |t| {
                t.contains(&format!(
                    "fake-claude-args:5:[--settings][{}][--append-system-prompt][{ARG}][{prompt}]",
                    settings_file.display()
                ))
            });
            term.foreground_becomes(Foreground::Claude);
            term.write("/exit\r");
            term.wait("claude ended", |t| t.contains("fake-claude-exit"));
            term.shell_remains(&project);
            manager.kill_all();
        }
    }
}

#[test]
fn open_in_terminal_changes_the_login_shells_folder() {
    // AC-M3-37 rest: "Open in terminal" types `cd -- '<folder>'` into the lower terminal; zsh and fish (their line
    // editors and quoting) go there, also with half a command on the line before it.
    for shell in shells() {
        let w = World::new();
        let root = w.project();
        let target = root.join("it's a #dir %x");
        std::fs::create_dir(&target).unwrap();
        let mut spec = SpawnSpec::login_shell(shell.clone(), root.clone(), 80, 24);
        w.env(&mut spec);
        let manager = Arc::new(PtyManager::default());
        let term = Term::spawn(&manager, Role::Personal, spec, &shell);
        term.foreground_becomes(Foreground::Shell);
        // The prompt is up when the shell answers.
        term.write("echo ready-\"\"ok\r");
        term.wait("the shell is ready", |t| t.contains("ready-ok"));
        // A half-typed command is cleared first (Ctrl+E Ctrl+U): appended to it, the `cd` would only be echoed.
        term.write("echo leftover");
        cd_in_terminal(&manager, &root, "p", Path::new("it's a #dir %x"))
            .unwrap_or_else(|e| panic!("{}: {e}", shell.display()));
        let pid = manager.pid(&term.id).unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while kodare_lib::platform::process::cwd(pid) != Some(target.clone()) {
            assert!(
                Instant::now() < deadline,
                "{}: the shell did not change to {}; output: {:?}",
                shell.display(),
                target.display(),
                text(&term.out)
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        manager.kill_all();
    }
}
