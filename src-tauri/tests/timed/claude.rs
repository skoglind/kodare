//! Claude Code in the upper terminal. Fake `claude`, `curl` and installer
//! scripts stand in for the real ones; nothing is downloaded. The integration tests run bash as a login shell with an
//! empty HOME and a PATH of fakes plus /usr/bin:/bin.
//!
//! Unix only: the POSIX launcher in bash, zsh and fish. The Windows launcher (PowerShell) is tested in
//! `agent::claude`'s unit tests.
#![cfg(unix)]

use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::agent::claude::{session_spec_with_hooks, LAUNCHER};
use kodare_lib::agent::{GoOn, Hooks};
use kodare_lib::pty::manager::{PtyManager, Role};
use kodare_lib::pty::session::SpawnSpec;
use kodare_lib::pty::shell::Start;
use kodare_lib::settings::ClaudeSettings;

use crate::support;
use support::term::{eventually_text as eventually, sink, text, Out};

/// A test world: empty HOME, a `bin` directory first on PATH for fakes.
struct World {
    dir: tempfile::TempDir,
}

impl World {
    fn new() -> Self {
        let w = World {
            dir: tempfile::tempdir().unwrap(),
        };
        std::fs::create_dir_all(w.home()).unwrap();
        std::fs::create_dir_all(w.bin()).unwrap();
        // macOS: the login shell's /etc/profile runs path_helper, which puts /etc/paths (/usr/bin …) before the PATH
        // it was given, so the real curl and claude would win over the fakes (and the real installer would run). The
        // home's own profile, read after it, puts the fakes first again.
        #[cfg(target_os = "macos")]
        std::fs::write(
            w.home().join(".bash_profile"),
            format!("PATH='{}':\"$PATH\"\n", w.bin().display()),
        )
        .unwrap();
        w
    }
    fn home(&self) -> PathBuf {
        self.dir.path().join("home")
    }
    fn bin(&self) -> PathBuf {
        self.dir.path().join("bin")
    }
    fn project(&self) -> PathBuf {
        let p = self.dir.path().join("project/sub");
        std::fs::create_dir_all(&p).unwrap();
        p.canonical().unwrap()
    }
    /// The upper terminal's spec with the given settings.
    fn upper(&self, s: &ClaudeSettings) -> SpawnSpec {
        self.with_hooks(s, None, None).0
    }
    /// With a first prompt and hooks, and whether it got the hooks.
    fn with_hooks(
        &self,
        s: &ClaudeSettings,
        prompt: Option<&str>,
        hooks: Option<Hooks>,
    ) -> (SpawnSpec, bool) {
        let start = Start {
            shell: "/bin/bash".into(),
            dir: self.project(),
            cols: 80,
            rows: 24,
        };
        let (mut spec, _, hooked) = session_spec_with_hooks(s, start, prompt, hooks);
        let path = format!("{}:/usr/bin:/bin", self.bin().display());
        spec.env.push(("HOME".into(), self.home().into_os_string()));
        spec.env.push(("PATH".into(), path.into()));
        spec.env.push(("PS1".into(), "$ ".into()));
        spec.env.push((
            "XDG_CACHE_HOME".into(),
            self.dir.path().join("cache").into_os_string(),
        ));
        std::fs::create_dir_all(self.tmp()).unwrap();
        spec.env
            .push(("TMPDIR".into(), self.tmp().into_os_string()));
        (spec, hooked)
    }
    /// Where the launcher's `mktemp` puts the downloaded installer.
    fn tmp(&self) -> PathBuf {
        self.dir.path().join("tmp")
    }
    fn tmp_is_empty(&self) -> bool {
        std::fs::read_dir(self.tmp()).unwrap().next().is_none()
    }
    /// A fake `curl`: `$out` is the `-o` file; `behaviour` decides what happens.
    fn fake_curl(&self, behaviour: &str) {
        support::write_program(
            &self.bin().join("curl"),
            &format!(
                "#!/bin/sh\nout=\nwhile [ $# -gt 0 ]; do [ \"$1\" = -o ] && out=$2; shift; done\n{behaviour}\n"
            ),
        );
    }
    /// Installs a fake `claude` into ~/.local/bin after a moment. Returns the file with a line for each run.
    fn fake_installer(&self) -> PathBuf {
        let runs = self.dir.path().join("installer-runs");
        let script = support::write_program(
            &self.dir.path().join("install.sh"),
            &format!(
                "echo run >> '{}'\nsleep 0.3\nmkdir -p \"$HOME/.local/bin\"\nprintf '#!/bin/sh\\necho \"installed-claude-in:$(pwd)\"\\n' > \"$HOME/.local/bin/claude\"\nchmod +x \"$HOME/.local/bin/claude\"\n",
                runs.display()
            ),
        );
        self.fake_curl(&format!("cp '{}' \"$out\"", script.display()));
        runs
    }
}

/// Checks that an interactive shell took over in `dir` (`i` in `$-`). Prompt escape sequences may share the line.
fn shell_remains(manager: &PtyManager, id: &str, out: &Out, dir: &Path) {
    manager
        .write(id, b"echo \"shell-after:$(pwd):$-\"\n")
        .unwrap();
    let marker = format!("shell-after:{}:", dir.display());
    eventually("an interactive shell remains", out, |t| {
        t.match_indices(&marker).any(|(i, m)| {
            t[i + m.len()..]
                .chars()
                .take_while(|c| c.is_ascii_alphabetic())
                .any(|c| c == 'i')
        })
    });
}

#[test]
fn claude_gets_its_terminals_id_the_hooks_file_and_the_prompt_after_a_double_dash() {
    let w = World::new();
    support::write_program(
        &w.bin().join("claude"),
        "#!/bin/sh\nprintf 'fake-claude %s %s:' \"$KODARE_PTY_ID\" \"$#\"\nfor a in \"$@\"; do printf '[%s]' \"$a\"; done\nprintf '\\n'\n",
    );
    let settings_file = w.dir.path().join("pty/abc-2.settings.json");
    let hooks = Hooks {
        settings: &settings_file,
        pty_id: "abc-2",
        resume: None,
    };
    let s = ClaudeSettings::default();
    let hooked = |prompt, hooks| w.with_hooks(&s, Some(prompt), Some(hooks));
    let manager = PtyManager::default();
    let runs = |spec: SpawnSpec, arguments: &str| {
        let (out, first) = sink();
        manager.spawn("p", Role::Claude, spec, first).unwrap();
        let file = settings_file.display();
        let told = format!(
            "fake-claude abc-2 {}",
            arguments.replace("FILE", &file.to_string())
        );
        eventually("claude got it in order", &out, |t| t.contains(&told));
        manager.kill_all();
    };
    // It is typed nowhere, so nothing in it is the shell's.
    let prompt = "it's \"$HOME\" `x`";
    let (spec, with) = hooked(prompt, hooks);
    assert!(with);
    runs(spec, &format!("4:[--settings][FILE][--][{prompt}]"));

    // Going on in a session.
    let id = "4a61ca38-b6e2-46cd-b37e-eb87e660de41";
    let resume = Some(GoOn {
        session: id,
        began: w.dir.path(),
        otherwise: None,
    });
    let (spec, _) = hooked("go on", Hooks { resume, ..hooks });
    runs(
        spec,
        &format!("6:[--settings][FILE][--resume][{id}][--][go on]"),
    );

    // An id that is not one of Kodare's own.
    let foreign = Hooks {
        pty_id: "../x",
        ..hooks
    };
    assert!(!hooked("x", foreign).1);
}

impl World {
    /// Without `flock`, as on macOS: only the fakes and the tools that the launcher and the fake installer use.
    fn path_without_flock(&self) -> String {
        let tools = self.dir.path().join("tools");
        std::fs::create_dir_all(&tools).unwrap();
        for tool in [
            "mkdir", "cat", "rm", "sleep", "mktemp", "bash", "chmod", "printf", "cp",
        ] {
            let found = ["/usr/bin", "/bin"]
                .iter()
                .map(|d| Path::new(d).join(tool))
                .find(|p| p.exists())
                .unwrap_or_else(|| panic!("{tool} not found"));
            kodare_core::platform::os::symlink(found, tools.join(tool)).unwrap();
        }
        format!("{}:{}", self.bin().display(), tools.display())
    }

    /// The launcher run directly by `/bin/sh` (no terminal), which may install.
    fn launcher(&self, path: &str) -> std::process::Child {
        std::fs::create_dir_all(self.tmp()).unwrap();
        std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(LAUNCHER)
            .args(["sh", "1", "", "", ""])
            .env_clear()
            .env("HOME", self.home())
            .env("PATH", path)
            .env("XDG_CACHE_HOME", self.dir.path().join("cache"))
            .env("TMPDIR", self.tmp())
            .current_dir(self.project())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap()
    }

    /// Each of `terminals` that start at once has its Claude Code, installed once.
    fn installs_once(&self, path: &str, terminals: usize) {
        let runs = self.fake_installer();
        let children: Vec<_> = (0..terminals).map(|_| self.launcher(path)).collect();
        for child in children {
            let out = child.wait_with_output().unwrap();
            let text = String::from_utf8_lossy(&out.stdout);
            assert!(text.contains("installed-claude-in:"), "{text}");
        }
        assert_eq!(std::fs::read_to_string(&runs).unwrap(), "run\n");
        assert!(self.tmp_is_empty(), "the downloaded installer is removed");
    }
}

#[test]
fn terminals_that_start_at_once_install_claude_code_once() {
    let w = World::new();
    w.installs_once(&format!("{}:/usr/bin:/bin", w.bin().display()), 3);
}

#[test]
fn without_flock_a_lock_folder_holds_and_one_left_behind_is_taken_over() {
    let w = World::new();
    w.installs_once(&w.path_without_flock(), 3);
    let lock = "cache/kodare/claude-install.lock.d";
    assert!(!w.dir.path().join(lock).exists());

    // Its terminal was closed in the middle.
    let w = World::new();
    let mut gone = std::process::Command::new("true").spawn().unwrap();
    gone.wait().unwrap();
    let lock = w.dir.path().join(lock);
    std::fs::create_dir_all(&lock).unwrap();
    std::fs::write(lock.join("pid"), format!("{}\n", gone.id())).unwrap();
    w.installs_once(&w.path_without_flock(), 1);
    assert!(!lock.exists());
}

#[test]
fn half_an_installer_is_never_run() {
    let w = World::new();
    w.fake_curl("echo 'echo PARTIAL-RAN' > \"$out\"; exit 6");
    let path = format!("{}:/usr/bin:/bin", w.bin().display());
    let out = w.launcher(&path).wait_with_output().unwrap();
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(said.contains("The installation of Claude Code failed."));
    assert!(!said.contains("PARTIAL-RAN"), "{said}");
    assert!(w.tmp_is_empty());
}

#[test]
fn ctrl_c_cancels_the_installation_and_leaves_the_shell() {
    // The session must not end (and auto-restart the installer).
    let w = World::new();
    w.fake_curl("echo DOWNLOADING; sleep 30");
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn("p", Role::Claude, w.upper(&ClaudeSettings::default()), sink)
        .unwrap();
    eventually("download started", &out, |t| t.contains("DOWNLOADING"));
    manager.write(&id, b"\x03").unwrap();
    eventually("cancelled", &out, |t| {
        t.contains("Claude Code installation cancelled.")
    });
    shell_remains(&manager, &id, &out, &w.project());
    assert!(w.tmp_is_empty(), "the partial download is removed");
    manager.kill_all();
}

/// An empty or relative PATH entry would find `./claude` in the project.
#[test]
fn a_missing_claude_is_neither_taken_from_the_project_nor_downloaded_unasked() {
    let w = World::new();
    let project = w.project();
    for planted in ["claude", "node_modules/.bin/claude"] {
        support::write_program(&project.join(planted), "#!/bin/sh\necho PLANTED-RAN\n");
    }
    w.fake_curl("echo CURL-CALLED; exit 1");
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let unasked = ClaudeSettings {
        auto_install: false,
        ..ClaudeSettings::default()
    };
    let mut spec = w.upper(&unasked);
    let path = format!("node_modules/.bin:.:{}:/usr/bin:/bin:", w.bin().display());
    spec.env.retain(|(k, _)| k != "PATH");
    spec.env.push(("PATH".into(), path.into()));
    let id = manager.spawn("p", Role::Claude, spec, sink).unwrap();
    eventually("it says so", &out, |t| {
        t.contains("Claude Code is not installed. To install it, run:")
    });
    shell_remains(&manager, &id, &out, &project);
    let said = text(&out);
    assert!(
        !said.contains("PLANTED-RAN") && !said.contains("CURL-CALLED"),
        "{said}"
    );
    manager.kill_all();
}
