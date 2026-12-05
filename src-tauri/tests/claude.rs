//! T-M2-09 — Claude Code in the upper terminal (AC-M2-27, AC-M2-28; D-023). Fake `claude`, `curl` and installer
//! scripts stand in for the real ones; nothing is downloaded. The integration tests run bash as a login shell with an
//! empty HOME and a PATH of fakes plus /usr/bin:/bin.
//!
//! Unix only: the POSIX launcher in bash, zsh and fish. The Windows launcher (PowerShell, TASK-000132) is tested in
//! `pty::claude`'s unit tests.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::pty::claude::{
    launch, launch_with_prompt, quote, session_spec, session_spec_with_hooks,
    session_spec_with_prompt, with_first_command, Hooks, Launch, LAUNCHER,
};
use kodare_lib::pty::manager::{Foreground, PtyManager, Role};
use kodare_lib::pty::session::{SessionEvent, SpawnSpec};
use kodare_lib::settings::ClaudeSettings;

mod support;

/// An executable file, safe to run at once (see `support`).
fn executable(path: &Path, body: &str) -> PathBuf {
    support::write_program(path, body)
}

fn settings(auto_start: bool, auto_install: bool, path: Option<&str>) -> ClaudeSettings {
    ClaudeSettings {
        auto_start,
        auto_install,
        path: path.map(str::to_string),
        resume_from_worklog: true,
        ..ClaudeSettings::default()
    }
}

// ---- decisions -------------------------------------------------------------------------------------------------

#[test]
fn the_launcher_can_be_single_quoted_in_every_supported_shell() {
    assert!(!LAUNCHER.contains('\''));
    assert!(!LAUNCHER.contains('\\'));
}

#[test]
fn launch_decisions() {
    let bash = Path::new("/bin/bash");
    assert_eq!(launch(&settings(false, true, None), bash), Launch::Shell);
    let Launch::Command(cmd) = launch(&settings(true, true, None), bash) else {
        panic!("expected the launcher");
    };
    assert!(cmd.starts_with("/bin/sh -c '"), "{cmd}");
    // The configured path, the first prompt and the hooks' settings file (T-HOOK-02), all empty.
    assert!(cmd.ends_with(" kodare-claude 1 '' '' ''"), "{cmd}");
    let Launch::Command(cmd) = launch(&settings(true, false, None), bash) else {
        panic!("expected the launcher");
    };
    assert!(cmd.ends_with(" kodare-claude 0 '' '' ''"), "{cmd}");
    for shell in ["/bin/zsh", "/usr/bin/fish", "/bin/sh"] {
        assert!(matches!(
            launch(&settings(true, true, None), Path::new(shell)),
            Launch::Command(_)
        ));
    }
    assert!(matches!(
        launch(&settings(true, true, None), Path::new("/usr/bin/nu")),
        Launch::ShellWithNotice(n) if n.contains("nu")
    ));
}

#[test]
fn a_configured_path_is_used_as_is_and_never_replaced_by_an_installation() {
    // F-T-M2-09-04.
    let t = tempfile::tempdir().unwrap();
    let ok = executable(&t.path().join("it's/claude"), "#!/bin/sh\n");
    let bash = Path::new("/bin/bash");
    let Launch::Command(cmd) = launch(&settings(true, true, Some(ok.to_str().unwrap())), bash)
    else {
        panic!("expected the launcher");
    };
    assert!(
        cmd.ends_with(&format!(" 1 {} '' ''", quote(ok.to_str().unwrap()))),
        "{cmd}"
    );
    let missing = t.path().join("gone/claude");
    assert!(matches!(
        launch(&settings(true, true, Some(missing.to_str().unwrap())), bash),
        Launch::ShellWithNotice(n) if n.contains("not an executable file")
    ));
}

#[test]
fn start_arguments_follow_the_hooks_file_each_quoted_as_one_argument() {
    // TASK-000114: none by default; each `claude.args` entry single-quoted after the four fixed arguments.
    let bash = Path::new("/bin/bash");
    assert!(ClaudeSettings::default().args.is_empty());
    let mut s = settings(true, true, None);
    s.args = vec![
        "--model".into(),
        "opus".into(),
        "--append-system-prompt".into(),
        "it's a $HOME `x`; rm -rf /".into(),
    ];
    let Launch::Command(cmd) = launch_with_prompt(&s, bash, Some("resume")) else {
        panic!("expected the launcher");
    };
    assert!(
        cmd.ends_with(&format!(
            " kodare-claude 1 '' 'resume' '' '--model' 'opus' '--append-system-prompt' {}",
            quote("it's a $HOME `x`; rm -rf /")
        )),
        "{cmd}"
    );
    // What cannot be passed on unchanged (a value not read through the settings reader) starts no Claude Code.
    for bad in ["a\\b", "line\nbreak", ""] {
        s.args = vec![bad.into()];
        assert!(
            matches!(launch(&s, bash), Launch::ShellWithNotice(n) if n.contains("claude.args")),
            "{bad:?}"
        );
    }
}

#[test]
fn quoting_survives_spaces_and_apostrophes() {
    assert_eq!(quote("/a b/it's"), r"'/a b/it'\''s'");
    assert_eq!(quote(""), "''");
}

#[test]
fn the_first_command_runs_then_an_interactive_shell_takes_over_without_a_second_login() {
    let spec = SpawnSpec::login_shell("/bin/bash".into(), "/tmp".into(), 80, 24);
    let spec = with_first_command(spec, "true");
    assert_eq!(spec.args, ["-l", "-i", "-c", "true; exec '/bin/bash' -i"]);
    // fish gives the command a foreground process group of its own only with full job control (TASK-000066).
    let fish = SpawnSpec::login_shell("/usr/bin/fish".into(), "/tmp".into(), 80, 24);
    let fish = with_first_command(fish, "true");
    assert_eq!(
        fish.args,
        [
            "-l",
            "-i",
            "-c",
            "status job-control full; true; exec '/usr/bin/fish' -i"
        ]
    );
}

#[test]
fn only_the_upper_terminal_gets_the_launcher() {
    let s = settings(true, true, None);
    let (lower, notice) = session_spec(&s, false, "/bin/bash".into(), "/tmp".into(), 80, 24);
    assert_eq!(lower.args, ["-l"]);
    assert_eq!(notice, None);
    let (upper, notice) = session_spec(&s, true, "/bin/bash".into(), "/tmp".into(), 80, 24);
    assert_eq!(upper.args.len(), 4);
    assert_eq!(notice, None);
    let (plain, notice) = session_spec(&s, true, "/usr/bin/nu".into(), "/tmp".into(), 80, 24);
    assert_eq!(plain.args, ["-l"]);
    assert!(notice.is_some());
}

// ---- integration -----------------------------------------------------------------------------------------------

type Out = Arc<Mutex<Vec<u8>>>;

fn sink() -> (Out, impl Fn(SessionEvent) + Send + 'static) {
    let out: Out = Arc::default();
    let o = out.clone();
    (out, move |e| {
        if let SessionEvent::Output(b) = e {
            if let Ok(mut v) = o.lock() {
                v.extend_from_slice(&b);
            }
        }
    })
}

fn text(out: &Out) -> String {
    String::from_utf8_lossy(&out.lock().unwrap()).into_owned()
}

fn eventually(what: &str, out: &Out, mut f: impl FnMut(&str) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let t = text(out);
        if f(&t) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out: {what}; output: {t:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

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
        // home's own profile, read after it, puts the fakes first again (TASK-000023).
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
        let (mut spec, _) = session_spec(s, true, "/bin/bash".into(), self.project(), 80, 24);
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
        spec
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
        executable(
            &self.bin().join("curl"),
            &format!(
                "#!/bin/sh\nout=\nwhile [ $# -gt 0 ]; do [ \"$1\" = -o ] && out=$2; shift; done\n{behaviour}\n"
            ),
        );
    }
    /// A fake installer that records each run and installs a fake `claude` into ~/.local/bin after a moment.
    fn fake_installer(&self) -> (PathBuf, PathBuf) {
        let runs = self.dir.path().join("installer-runs");
        let script = executable(
            &self.dir.path().join("install.sh"),
            &format!(
                "echo run >> '{}'\nsleep 1\nmkdir -p \"$HOME/.local/bin\"\nprintf '#!/bin/sh\\necho \"installed-claude-in:$(pwd)\"\\n' > \"$HOME/.local/bin/claude\"\nchmod +x \"$HOME/.local/bin/claude\"\n",
                runs.display()
            ),
        );
        (script, runs)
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
fn claude_from_path_runs_in_the_directory_and_leaving_it_keeps_a_shell_there() {
    // AC-M2-27.
    let w = World::new();
    executable(
        &w.bin().join("claude"),
        "#!/bin/sh\necho \"fake-claude-in:$(pwd)\"\n",
    );
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(true, true, None)),
            sink,
        )
        .unwrap();
    let dir = w.project();
    eventually("claude ran", &out, |t| {
        t.contains(&format!("fake-claude-in:{}", dir.display()))
    });
    shell_remains(&manager, &id, &out, &dir);
    manager.kill_all();
}

#[test]
fn claude_starts_with_the_resume_prompt_as_one_argument_and_without_one_when_none() {
    // REQ-WLOG-03, D-069: the resume line is Claude Code's first prompt, not typed into it (F-T-M4-15-02).
    let w = World::new();
    executable(
        &w.bin().join("claude"),
        "#!/bin/sh\necho \"fake-claude-args:$#:[$1]\"\n",
    );
    let prompt = "Kodare: read w/worklog/README.md (\"Current state\" first); it's $HOME `x`";
    let manager = PtyManager::default();
    let (out, first) = sink();
    let mut spec = w.upper(&settings(true, true, None));
    let (with, _) = session_spec_with_prompt(
        &settings(true, true, None),
        true,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        Some(prompt),
    );
    spec.args = with.args;
    let id = manager.spawn("p", Role::Claude, spec, first).unwrap();
    eventually("claude got the prompt", &out, |t| {
        t.contains(&format!("fake-claude-args:1:[{prompt}]"))
    });
    manager.kill(&id).ok();

    let (out, sink) = sink();
    manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(true, true, None)),
            sink,
        )
        .unwrap();
    eventually("claude got no argument", &out, |t| {
        t.contains("fake-claude-args:0:[]")
    });
    manager.kill_all();
}

#[test]
fn claude_starts_with_kodares_hook_settings_and_its_terminal_id_and_without_them_otherwise() {
    // T-HOOK-02: `--settings <runtime file>` before the prompt, `KODARE_PTY_ID` in Claude Code's environment.
    let w = World::new();
    executable(
        &w.bin().join("claude"),
        "#!/bin/sh\necho \"fake-claude-args:$#:[$1][$2][$3]:pty=[${KODARE_PTY_ID:-}]\"\n",
    );
    let settings_file = w.dir.path().join("run dir/pty/abc-1.settings.json");
    let hooks = Hooks {
        settings: &settings_file,
        pty_id: "abc-1",
    };
    let s = settings(true, true, None);
    let (with, _, hooked) = session_spec_with_hooks(
        &s,
        true,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        Some("resume"),
        Some(hooks),
    );
    assert!(hooked);
    let mut spec = w.upper(&s);
    spec.args = with.args;
    spec.env.extend(with.env);
    let manager = PtyManager::default();
    let (out, first) = sink();
    let id = manager.spawn("p", Role::Claude, spec, first).unwrap();
    eventually("claude got the settings", &out, |t| {
        t.contains(&format!(
            "fake-claude-args:3:[--settings][{}][resume]:pty=[abc-1]",
            settings_file.display()
        ))
    });
    manager.kill(&id).ok();

    // A terminal id that is not one of Kodare's, or the lower terminal: no hooks.
    let bad = Hooks {
        settings: &settings_file,
        pty_id: "../x",
    };
    let (_, _, hooked) = session_spec_with_hooks(
        &s,
        true,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        None,
        Some(bad),
    );
    assert!(!hooked);
    let (lower, _, hooked) = session_spec_with_hooks(
        &s,
        false,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        None,
        Some(hooks),
    );
    assert!(!hooked);
    assert!(!lower.env.iter().any(|(k, _)| k == "KODARE_PTY_ID"));
    // Auto-start off: a plain shell, the hooks are not used.
    let (_, _, hooked) = session_spec_with_hooks(
        &settings(false, true, None),
        true,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        None,
        Some(hooks),
    );
    assert!(!hooked);

    // Without hooks: no `--settings`, no id.
    let (out, sink) = sink();
    manager.spawn("p", Role::Claude, w.upper(&s), sink).unwrap();
    eventually("claude got no settings", &out, |t| {
        t.contains("fake-claude-args:0:[][][]:pty=[]")
    });
    manager.kill_all();
}

#[test]
fn claude_gets_its_start_arguments_one_by_one_between_the_hooks_and_the_prompt() {
    // TASK-000114: `claude --settings <file> <claude.args…> <prompt>`, nothing split or expanded by a shell; the
    // personal terminal starts no Claude Code, so it never gets them.
    let w = World::new();
    executable(
        &w.bin().join("claude"),
        "#!/bin/sh\nprintf 'fake-claude-args:%s:' \"$#\"\nfor a in \"$@\"; do printf '[%s]' \"$a\"; done\nprintf '\\n'\n",
    );
    let settings_file = w.dir.path().join("pty/abc-2.settings.json");
    let hooks = Hooks {
        settings: &settings_file,
        pty_id: "abc-2",
    };
    let mut s = settings(true, true, None);
    s.args = vec![
        "--model".into(),
        "opus".into(),
        "--append-system-prompt".into(),
        "two  words; $HOME `id` it's *".into(),
    ];
    let (with, _, hooked) = session_spec_with_hooks(
        &s,
        true,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        Some("resume line"),
        Some(hooks),
    );
    assert!(hooked);
    let mut spec = w.upper(&s);
    spec.args = with.args;
    let manager = PtyManager::default();
    let (out, first) = sink();
    manager.spawn("p", Role::Claude, spec, first).unwrap();
    eventually("claude got the arguments in order", &out, |t| {
        t.contains(&format!(
            "fake-claude-args:7:[--settings][{}][--model][opus][--append-system-prompt][two  words; $HOME `id` it's *][resume line]",
            settings_file.display()
        ))
    });
    manager.kill_all();

    let (lower, _, _) = session_spec_with_hooks(
        &s,
        false,
        "/bin/bash".into(),
        w.project(),
        80,
        24,
        None,
        Some(hooks),
    );
    assert_eq!(lower.args, ["-l"]);
}

#[test]
fn without_auto_install_a_missing_claude_is_explained_and_nothing_is_downloaded() {
    let w = World::new();
    w.fake_curl("echo CURL-CALLED; exit 1");
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(true, false, None)),
            sink,
        )
        .unwrap();
    eventually("explanation", &out, |t| {
        t.contains("Claude Code is not installed. To install it, run:")
    });
    shell_remains(&manager, &id, &out, &w.project());
    assert!(!text(&out).contains("CURL-CALLED"));
    manager.kill_all();
}

#[test]
fn many_terminals_starting_at_once_install_once_and_all_start_claude() {
    // AC-M2-28, F-T-M2-09-01: one installation under the lock; the others wait and then start it.
    let w = World::new();
    let (installer, runs) = w.fake_installer();
    w.fake_curl(&format!("cp '{}' \"$out\"", installer.display()));
    let manager = PtyManager::default();
    let mut outs = vec![];
    for project in ["p1", "p2", "p3"] {
        let (out, sink) = sink();
        manager
            .spawn(
                project,
                Role::Claude,
                w.upper(&settings(true, true, None)),
                sink,
            )
            .unwrap();
        outs.push(out);
    }
    let dir = w.project();
    for out in &outs {
        eventually("claude started after the installation", out, |t| {
            t.contains(&format!("installed-claude-in:{}", dir.display()))
        });
    }
    assert_eq!(std::fs::read_to_string(&runs).unwrap().lines().count(), 1);
    assert!(w.tmp_is_empty(), "the downloaded installer is removed");
    assert!(outs
        .iter()
        .any(|o| text(o).contains("installing it with the official installer")));
    manager.kill_all();
}

impl World {
    /// A PATH of the fakes and links to the few tools the launcher and the fake installer use — without `flock`, as
    /// on macOS (TASK-000023).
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

    /// The launcher run directly by `/bin/sh` (no terminal) with auto-install on and `path`.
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

    fn lock_folder(&self) -> PathBuf {
        self.dir.path().join("cache/kodare/claude-install.lock.d")
    }
}

#[test]
fn without_flock_a_lock_folder_still_installs_once() {
    // TASK-000023: macOS has no flock(1); the launcher locks with a `mkdir` lock folder instead.
    let w = World::new();
    let (installer, runs) = w.fake_installer();
    w.fake_curl(&format!("cp '{}' \"$out\"", installer.display()));
    let path = w.path_without_flock();
    let children: Vec<_> = (0..3).map(|_| w.launcher(&path)).collect();
    let mut waited = false;
    for child in children {
        let out = child.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("installed-claude-in:"), "{text}");
        waited |= text.contains("Waiting for the Claude Code installation in another terminal");
    }
    assert_eq!(std::fs::read_to_string(&runs).unwrap().lines().count(), 1);
    assert!(waited, "the others waited for the lock");
    assert!(!w.lock_folder().exists(), "the lock folder is removed");
    assert!(w.tmp_is_empty(), "the downloaded installer is removed");
}

#[test]
fn without_flock_a_lock_left_by_a_closed_terminal_is_taken_over() {
    // TASK-000023: the owner of the lock folder is gone (its terminal was closed mid-install).
    let w = World::new();
    let (installer, runs) = w.fake_installer();
    w.fake_curl(&format!("cp '{}' \"$out\"", installer.display()));
    let mut gone = std::process::Command::new("/bin/sh")
        .args(["-c", "exit 0"])
        .spawn()
        .unwrap();
    let pid = gone.id();
    gone.wait().unwrap();
    std::fs::create_dir_all(w.lock_folder()).unwrap();
    std::fs::write(w.lock_folder().join("pid"), format!("{pid}\n")).unwrap();
    let out = w
        .launcher(&w.path_without_flock())
        .wait_with_output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(text.contains("installed-claude-in:"), "{text}");
    assert_eq!(std::fs::read_to_string(&runs).unwrap().lines().count(), 1);
    assert!(!w.lock_folder().exists());
}

#[test]
fn a_failed_download_is_reported_and_the_shell_remains() {
    // F-T-M2-09-03: no network → curl fails; nothing half-downloaded is run.
    let w = World::new();
    w.fake_curl("echo 'curl: (6) Could not resolve host' >&2; exit 6");
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(true, true, None)),
            sink,
        )
        .unwrap();
    eventually("failure message", &out, |t| {
        t.contains("The installation of Claude Code failed.")
    });
    shell_remains(&manager, &id, &out, &w.project());
    manager.kill_all();
}

#[test]
fn ctrl_c_cancels_the_installation_and_leaves_the_shell() {
    // F-T-M2-09-02: the session must not end (and auto-restart the installer).
    let w = World::new();
    w.fake_curl("echo DOWNLOADING; sleep 30");
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(true, true, None)),
            sink,
        )
        .unwrap();
    eventually("download started", &out, |t| t.contains("DOWNLOADING"));
    manager.write(&id, b"\x03").unwrap();
    eventually("cancelled", &out, |t| {
        t.contains("Claude Code installation cancelled.")
    });
    shell_remains(&manager, &id, &out, &w.project());
    assert!(
        w.tmp_is_empty(),
        "the partial download is removed (F-M2-Q-12)"
    );
    manager.kill_all();
}

#[test]
fn the_foreground_tells_claude_from_the_shell_and_other_programs() {
    // F-M2-A-01 / AC-M2-08: busy stays raw (Claude counts as a running job); `foreground` says what runs, so the tab
    // marker can ignore Claude and "send only when the shell is idle" never types into Claude.
    let w = World::new();
    executable(
        &w.bin().join("claude"),
        "#!/bin/sh\necho fake-claude-started\nread line\n",
    );
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(true, true, None)),
            sink,
        )
        .unwrap();
    eventually("fake claude started", &out, |t| {
        t.contains("fake-claude-started")
    });
    let wait_for = |want: Foreground| {
        let deadline = Instant::now() + Duration::from_secs(5);
        while manager.foreground(&id).unwrap() != want {
            assert!(Instant::now() < deadline, "never {want:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    wait_for(Foreground::Claude);
    assert!(manager.busy(&id).unwrap());
    manager.write(&id, b"\n").unwrap(); // Claude exits normally
    wait_for(Foreground::Shell);
    assert!(!manager.busy(&id).unwrap());
    manager.write(&id, b"sleep 30\n").unwrap();
    wait_for(Foreground::Other);
    manager.kill_all();
}

#[test]
fn a_file_named_claude_opened_in_another_program_is_not_claude() {
    // F-T-M2-09-07: `tail claude -f` is not Claude Code.
    let w = World::new();
    std::fs::write(w.project().join("claude"), "notes\n").unwrap();
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let id = manager
        .spawn(
            "p",
            Role::Claude,
            w.upper(&settings(false, false, None)),
            sink,
        )
        .unwrap();
    manager.write(&id, b"echo ready\n").unwrap();
    eventually("shell ready", &out, |t| t.contains("ready"));
    // argv[1] is the file name; `cat claude -` then waits on the terminal. (The report was `tail claude -f`, which
    // only GNU tail accepts: BSD tail on macOS takes no option after a file and ends at once.)
    manager.write(&id, b"cat claude -\n").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while manager.foreground(&id).unwrap() != Foreground::Other {
        assert!(
            Instant::now() < deadline,
            "cat on a file named claude never reported as another program"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    manager.kill_all();
}

#[test]
fn a_claude_planted_in_an_untrusted_project_is_never_run() {
    // F-M2-S-02 / REQ-SEC-04: an empty or relative PATH entry would find `./claude` in the project directory.
    let w = World::new();
    let project = w.project();
    executable(&project.join("claude"), "#!/bin/sh\necho PLANTED-RAN\n");
    executable(
        &project.join("node_modules/.bin/claude"),
        "#!/bin/sh\necho PLANTED-RAN\n",
    );
    let manager = PtyManager::default();
    let (out, sink) = sink();
    let mut spec = w.upper(&settings(true, false, None));
    let path = format!("node_modules/.bin:.:{}:/usr/bin:/bin:", w.bin().display());
    spec.env.retain(|(k, _)| k != "PATH");
    spec.env.push(("PATH".into(), path.into()));
    let id = manager.spawn("p", Role::Claude, spec, sink).unwrap();
    eventually("not installed (the planted files are ignored)", &out, |t| {
        t.contains("Claude Code is not installed. To install it, run:")
    });
    shell_remains(&manager, &id, &out, &project);
    assert!(!text(&out).contains("PLANTED-RAN"));
    manager.kill_all();
}

#[test]
fn only_the_upper_role_runs_the_launcher_and_terminal_shell_overrides_the_login_shell() {
    // F-M2-T-03: the wiring from role and settings to the spawned program.
    use kodare_lib::pty::commands::spec_for;
    use kodare_lib::settings::{merge, GlobalSettings};
    let mut global = GlobalSettings::default();
    global.terminal.shell = Some("/bin/bash".into());
    let settings = merge(global, None);
    let (upper, _) = spec_for(Role::Claude, &settings, "/tmp".into(), 80, 24);
    let (lower, _) = spec_for(Role::Personal, &settings, "/tmp".into(), 80, 24);
    assert_eq!(upper.program, PathBuf::from("/bin/bash"));
    assert_eq!(lower.program, PathBuf::from("/bin/bash"));
    assert_eq!(upper.args.len(), 4, "upper runs the launcher");
    assert_eq!(lower.args, ["-l"], "lower is a plain login shell");
}

#[test]
fn new_shells_get_the_short_prompt_unless_it_is_turned_off() {
    // Source 14, F14-09: PS1 "> " in the environment of both terminals; a fixed value.
    use kodare_lib::pty::commands::spec_for;
    use kodare_lib::settings::{merge, GlobalSettings};
    let ps1 = |s: &kodare_lib::pty::session::SpawnSpec| {
        s.env
            .iter()
            .find(|(k, _)| k == "PS1")
            .map(|(_, v)| v.to_string_lossy().into_owned())
    };
    let settings = merge(GlobalSettings::default(), None);
    for role in [Role::Claude, Role::Personal] {
        let (spec, _) = spec_for(role, &settings, "/tmp".into(), 80, 24);
        assert_eq!(ps1(&spec).as_deref(), Some("> "));
    }
    let mut global = GlobalSettings::default();
    global.terminal.prompt = String::new();
    let (spec, _) = spec_for(Role::Personal, &merge(global, None), "/tmp".into(), 80, 24);
    assert_eq!(ps1(&spec), None);
    // A prompt of the user's own (D-106); one the shell would expand is never passed on.
    let mut global = GlobalSettings::default();
    global.terminal.prompt = "kodare » ".into();
    let (spec, _) = spec_for(Role::Personal, &merge(global, None), "/tmp".into(), 80, 24);
    assert_eq!(ps1(&spec).as_deref(), Some("kodare » "));
    let mut global = GlobalSettings::default();
    global.terminal.prompt = "$(touch /tmp/x) ".into();
    let (spec, _) = spec_for(Role::Personal, &merge(global, None), "/tmp".into(), 80, 24);
    assert_eq!(ps1(&spec), None);
}
