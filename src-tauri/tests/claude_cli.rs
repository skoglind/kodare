//! T-M10-01 — Claude CLI discovery, version and test with a fake `claude` (AC-M10-01, AC-M10-02).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use kodare_lib::claude_cli::{self, AiToolState, Discovery, Source};
#[cfg(unix)]
use kodare_lib::proc::{self, ProcError, Spec};
use kodare_lib::settings::ClaudeSettings;

mod support;

/// A fake `claude` script in `dir` with `body` (sh), safe to run at once (see `support`).
#[cfg(unix)]
fn fake(dir: &Path, name: &str, body: &str) -> PathBuf {
    support::write_script(&dir.join(name), body)
}

/// A program `name` in `dir` that discovery takes as executable: a script (Unix), a batch file `name.cmd` (Windows).
/// Only for finding; it prints `word` when run.
fn program(dir: &Path, name: &str, word: &str) -> PathBuf {
    if cfg!(windows) {
        support::write_cmd(&dir.join(format!("{name}.cmd")), &format!("echo {word}"))
    } else {
        support::write_script(&dir.join(name), &format!("echo {word}"))
    }
}

/// The login shell the upper terminal starts Claude Code in: bash (Unix); PowerShell (Windows, TASK-000132).
fn login_shell() -> &'static Path {
    Path::new(if cfg!(windows) {
        "pwsh.exe"
    } else {
        "/bin/bash"
    })
}

#[test]
fn discovery_order_setting_then_path_then_installer() {
    let tmp = tempfile::tempdir().unwrap();
    let bin = tmp.path().join("bin");
    let local = tmp.path().join("local");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&local).unwrap();
    let on_path = program(&bin, "claude", "path");
    let installed = program(&local, "claude", "installed");
    let configured = program(tmp.path(), "my-claude", "mine");
    let search = std::env::join_paths(["relative/bin".as_ref(), bin.as_path()]).unwrap();
    assert_eq!(
        claude_cli::discover_in(configured.to_str(), &search, Some(&installed)),
        Discovery::Found {
            path: configured.display().to_string(),
            source: Source::Setting
        }
    );
    assert_eq!(
        claude_cli::discover_in(None, &search, Some(&installed)),
        Discovery::Found {
            path: on_path.display().to_string(),
            source: Source::Path
        }
    );
    assert_eq!(
        claude_cli::discover_in(None, OsStr::new("/nonexistent"), Some(&installed)),
        Discovery::Found {
            path: installed.display().to_string(),
            source: Source::Installer
        }
    );
    // A configured path that is missing or not executable is "not found" with that path, never a fallback.
    let plain = tmp.path().join("not-exec");
    std::fs::write(&plain, "x").unwrap();
    for c in [
        "/nonexistent/claude",
        plain.to_str().unwrap(),
        "relative/claude",
    ] {
        assert_eq!(
            claude_cli::discover_in(Some(c), &search, Some(&installed)),
            Discovery::NotFound {
                configured: Some(c.to_owned())
            }
        );
    }
}

#[test]
#[cfg(unix)] // a /bin/sh fake; Windows' twin is a batch file (below)
fn version_and_test_with_a_fake_cli() {
    let tmp = tempfile::tempdir().unwrap();
    let good = fake(
        tmp.path(),
        "good",
        r#"case "$1" in --version) echo "2.1.332 (Claude Code)";; agents) echo '[{"id":"a"},{"id":"b"}]';; esac"#,
    );
    assert_eq!(
        claude_cli::version_at(&good),
        (Some("2.1.332".into()), None)
    );
    let t = claude_cli::test_at(&good);
    assert!(t.ok, "{t:?}");
    assert!(t.message.contains("2 sessions"));
    let old = fake(
        tmp.path(),
        "old",
        r#"echo "unknown command: $1" >&2; exit 2"#,
    );
    let t = claude_cli::test_at(&old);
    assert!(
        !t.ok
            && t.message
                .contains("exited with code 2: unknown command: agents"),
        "{t:?}"
    );
    let (v, problem) = claude_cli::version_at(&old);
    assert_eq!(v, None);
    assert!(problem.unwrap().contains("code 2"));
    let not_list = fake(tmp.path(), "obj", r#"echo '{"sessions":[]}'"#);
    assert!(!claude_cli::test_at(&not_list).ok);
    // A changed format is "not understood" with the version (M10-03, T-INV-31), the way the Agents widget reads it.
    let renamed = fake(
        tmp.path(),
        "renamed",
        r#"case "$1" in --version) echo "9.0.1 (Claude Code)";; agents) echo '[{"session_id":"a"}]';; esac"#,
    );
    let t = claude_cli::test_at(&renamed);
    assert!(!t.ok, "{t:?}");
    assert!(
        t.message
            .contains("The output of Claude Code 9.0.1 (claude agents --json) was not understood"),
        "{t:?}"
    );
    assert_eq!(
        claude_cli::parse_version("claude v1.0.3"),
        Some("1.0.3".into())
    );
    assert_eq!(claude_cli::parse_version("no version"), None);
}

/// [`version_and_test_with_a_fake_cli`] on Windows (TASK-000132), with a `claude.cmd` as npm installs one.
#[test]
#[cfg(windows)]
fn version_and_test_with_a_fake_cmd_cli() {
    let tmp = tempfile::tempdir().unwrap();
    let fake = |name: &str, version: &str, agents: &str| {
        support::write_cmd(
            &tmp.path().join(format!("{name}.cmd")),
            &format!(
                "if \"%~1\"==\"--version\" goto version\nif \"%~1\"==\"agents\" goto agents\nexit /b 0\n\
                 :version\n{version}\nexit /b 0\n:agents\n{agents}\nexit /b 0"
            ),
        )
    };
    let good = fake(
        "good",
        "echo 2.1.332 (Claude Code)",
        r#"echo [{"id":"a"},{"id":"b"}]"#,
    );
    assert_eq!(
        claude_cli::version_at(&good),
        (Some("2.1.332".into()), None)
    );
    let t = claude_cli::test_at(&good);
    assert!(t.ok, "{t:?}");
    assert!(t.message.contains("2 sessions"), "{t:?}");
    let failing = "echo unknown command: %~1 1>&2\nexit /b 2";
    let old = fake("old", failing, failing);
    let t = claude_cli::test_at(&old);
    assert!(
        !t.ok
            && t.message
                .contains("exited with code 2: unknown command: agents"),
        "{t:?}"
    );
    let (v, problem) = claude_cli::version_at(&old);
    assert_eq!(v, None);
    assert!(problem.unwrap().contains("code 2"));
    let renamed = fake(
        "renamed",
        "echo 9.0.1 (Claude Code)",
        r#"echo [{"session_id":"a"}]"#,
    );
    let t = claude_cli::test_at(&renamed);
    assert!(!t.ok, "{t:?}");
    assert!(
        t.message
            .contains("The output of Claude Code 9.0.1 (claude agents --json) was not understood"),
        "{t:?}"
    );
}

#[test]
#[cfg(unix)] // /bin/sh fakes
fn arguments_reach_the_cli_verbatim_without_a_shell() {
    // AC-M10-02.
    let tmp = tempfile::tempdir().unwrap();
    let out_file = tmp.path().join("args");
    let echo = fake(
        tmp.path(),
        "echo-args",
        &format!(
            r#"for a in "$@"; do printf '%s\n' "$a"; done > '{}'"#,
            out_file.display()
        ),
    );
    let args = [
        "with space",
        "quote'\"",
        "semi;colon",
        "$(touch pwned)",
        "`x`",
    ];
    let res = proc::run(&Spec {
        program: echo.as_os_str(),
        args: args.iter().map(OsStr::new).collect(),
        cwd: tmp.path(),
        env: vec![],
        env_remove: vec![],
        timeout: std::time::Duration::from_secs(5),
        max_stdout: 1024,
    })
    .unwrap();
    assert!(res.success());
    let got = std::fs::read_to_string(&out_file).unwrap();
    assert_eq!(got.lines().collect::<Vec<_>>(), args);
    assert!(!tmp.path().join("pwned").exists());
    // Timeout and output cap (as for git).
    let slow = fake(tmp.path(), "slow", "sleep 30");
    assert!(matches!(
        proc::run(&spec(&slow, tmp.path(), 10)),
        Err(ProcError::Timeout(_, 1))
    ));
    let big = fake(tmp.path(), "big", "yes");
    assert!(matches!(
        proc::run(&spec(&big, tmp.path(), 1000)),
        Err(ProcError::OutputTooLarge(_))
    ));
}

#[cfg(unix)]
fn spec<'a>(p: &'a Path, cwd: &'a Path, cap: usize) -> Spec<'a> {
    Spec {
        program: p.as_os_str(),
        args: vec![],
        cwd,
        env: vec![],
        env_remove: vec![],
        timeout: std::time::Duration::from_secs(1),
        max_stdout: cap,
    }
}

#[test]
#[cfg(unix)] // /bin/sh fakes
fn a_long_or_unfinished_output_keeps_its_end() {
    // F-M10-R-01: `claude logs` longer than the cap, or still writing at the timeout.
    let tmp = tempfile::tempdir().unwrap();
    let long = fake(tmp.path(), "long", "seq 1 200000; echo THE-END");
    let t = proc::run_tail(&spec(&long, tmp.path(), 10_000)).unwrap();
    assert!(t.truncated && !t.timed_out);
    assert!(t.output.stdout.len() <= 10_000);
    assert!(String::from_utf8_lossy(&t.output.stdout).ends_with("THE-END\n"));
    let follows = fake(tmp.path(), "follows", "echo first; echo second; sleep 30");
    let started = std::time::Instant::now();
    let t = proc::run_tail(&spec(&follows, tmp.path(), 10_000)).unwrap();
    assert!(t.timed_out && !t.truncated);
    assert_eq!(String::from_utf8_lossy(&t.output.stdout), "first\nsecond\n");
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
}

#[test]
#[cfg(unix)] // /bin/sh fakes and `setsid`
fn a_process_that_left_the_group_cannot_hold_a_call_open() {
    // F-M10-S-02: a `setsid` child keeps the pipes; the call still returns.
    let tmp = tempfile::tempdir().unwrap();
    let detach = fake(tmp.path(), "detach", "setsid sleep 20 & echo started");
    let started = std::time::Instant::now();
    // A script written just now can be "text file busy" while another test forks: tried again.
    let out = (0..5)
        .find_map(|_| match proc::run(&spec(&detach, tmp.path(), 1000)) {
            Err(ProcError::Io(_, e)) if e.contains("busy") => {
                std::thread::sleep(std::time::Duration::from_millis(50));
                None
            }
            other => Some(other),
        })
        .unwrap()
        .unwrap();
    assert!(
        started.elapsed() < std::time::Duration::from_secs(4),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(String::from_utf8_lossy(&out.stdout), "started\n");
}

// ---- T-INV-11 (D-023 amended): the upper pane's AI tool ---------------------------------------------------------

fn claude_settings(auto_start: bool, auto_install: bool, path: Option<&str>) -> ClaudeSettings {
    ClaudeSettings {
        auto_start,
        auto_install,
        path: path.map(str::to_owned),
        ..ClaudeSettings::default()
    }
}

#[test]
fn a_missing_claude_shows_the_chooser_and_a_found_one_starts() {
    let bash = login_shell();
    let not_found = || Discovery::NotFound { configured: None };
    let s = claude_cli::ai_tool_status_with(&claude_settings(true, true, None), bash, not_found);
    assert_eq!(s.state, AiToolState::Missing);
    assert_eq!(s.tools.len(), 1);
    let tool = &s.tools[0];
    assert_eq!(
        (tool.id.as_str(), tool.installed, tool.can_install),
        ("claude", false, true)
    );
    let command = if cfg!(windows) {
        "irm https://claude.ai/install.ps1 | iex"
    } else {
        "curl -fsSL https://claude.ai/install.sh | bash"
    };
    assert_eq!(tool.install_command, command);
    // Kodare's installer turned off: the chooser only shows the command.
    let off = claude_cli::ai_tool_status_with(&claude_settings(true, false, None), bash, not_found);
    assert!(!off.tools[0].can_install);
    let found = claude_cli::ai_tool_status_with(&claude_settings(true, true, None), bash, || {
        Discovery::Found {
            path: "/usr/bin/claude".into(),
            source: Source::Path,
        }
    });
    assert_eq!(found.state, AiToolState::Ready);
    assert!(found.tools[0].installed);
}

#[test]
fn a_plain_upper_shell_or_a_configured_path_never_asks_for_a_tool() {
    let tmp = tempfile::tempdir().unwrap();
    let mine = program(tmp.path(), "my-claude", "mine");
    let never = || -> Discovery { panic!("no discovery needed") };
    let bash = login_shell();
    // claude.autoStart off: a plain shell.
    let s = claude_cli::ai_tool_status_with(&claude_settings(false, true, None), bash, never);
    assert_eq!(s.state, AiToolState::Off);
    // A shell Kodare cannot start Claude Code in, or an unusable claude.path: a plain shell with a notice.
    let s = claude_cli::ai_tool_status_with(
        &claude_settings(true, true, None),
        Path::new("/usr/bin/nu"),
        never,
    );
    assert_eq!(s.state, AiToolState::Off);
    let s = claude_cli::ai_tool_status_with(
        &claude_settings(true, true, Some("/nonexistent/claude")),
        bash,
        never,
    );
    assert_eq!(s.state, AiToolState::Off);
    // A configured, executable claude.path is the user's choice: started as it is.
    let s =
        claude_cli::ai_tool_status_with(&claude_settings(true, true, mine.to_str()), bash, never);
    assert_eq!(s.state, AiToolState::Ready);
}
