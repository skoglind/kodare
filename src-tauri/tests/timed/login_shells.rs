//! zsh and fish as the user's login shell: the upper terminal's launcher (`agent/claude.rs`) runs through each as Kodare
//! starts it, a login shell in a PTY with an empty HOME, with a fake `claude`.
//!
//! The shells: `KODARE_TEST_SHELLS` (absolute paths, space-separated; each must exist), else zsh and fish where they
//! are installed (/usr/bin/zsh, /usr/bin/fish); none: the tests fail (`KODARE_TEST_MAY_SKIP=1` lets them pass).
//! `build/login-shells-test.sh` runs these tests in a Fedora container with them.
//! Not on Windows: neither shell is a login shell there.

#![cfg(unix)]

use std::path::PathBuf;
use std::time::Duration;

use kodare_core::platform::os::Canonical;
use kodare_lib::agent::claude::session_spec_with_hooks;
use kodare_lib::agent::Hooks;
use kodare_lib::pty::manager::{Foreground, PtyManager, Role};
use kodare_lib::pty::session::SessionEvent;
use kodare_lib::pty::shell::Start;
use kodare_lib::settings::ClaudeSettings;

use super::support;
use super::support::term::{eventually, eventually_text, sink};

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
    let zsh = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/usr/bin/zsh"
    };
    let found: Vec<PathBuf> = [zsh, "/usr/bin/fish"]
        .into_iter()
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .collect();
    support::need_that(!found.is_empty(), "zsh or fish");
    found
}

/// Prints its directory and arguments, then waits for a line and ends (`/exit`).
const FAKE_CLAUDE: &str = r#"#!/bin/sh
printf 'fake-claude-in:%s\n' "$(pwd)"
printf 'fake-claude-args:%s:' "$#"
for a in "$@"; do printf '[%s]' "$a"; done
printf '\n'
read line
echo fake-claude-exit
"#;

#[test]
fn claude_starts_in_the_project_with_its_arguments_and_leaving_it_keeps_the_login_shell() {
    for shell in shells() {
        let dir = tempfile::tempdir().unwrap();
        let [home, bin, project] =
            ["home", "bin", "it's a #project %1"].map(|name| dir.path().join(name));
        for dir in [&home, &bin, &project] {
            std::fs::create_dir(dir).unwrap();
        }
        // Without one zsh asks a new user.
        std::fs::write(home.join(".zshrc"), "").unwrap();
        support::write_program(&bin.join("claude"), FAKE_CLAUDE);
        let project = project.canonical().unwrap();
        let prompt =
            "Kodare: read w/worklog.md (\"Current state\" first); it's $HOME `x` #1 %s ; done";
        let settings_file = dir.path().join("run dir/pty/abc-1.settings.json");
        let hooks = Hooks {
            settings: &settings_file,
            pty_id: "abc-1",
            resume: None,
        };
        let settings = ClaudeSettings {
            auto_install: false,
            ..ClaudeSettings::default()
        };
        let start = Start {
            shell: shell.clone(),
            dir: project.clone(),
            cols: 80,
            rows: 24,
        };
        let (mut spec, _, _) = session_spec_with_hooks(&settings, start, Some(prompt), Some(hooks));
        let path = format!("{}:/usr/local/bin:/usr/bin:/bin", bin.display());
        for (name, value) in [
            ("HOME", home.clone().into_os_string()),
            ("PATH", path.into()),
            ("XDG_CONFIG_HOME", home.join(".config").into()),
            ("XDG_DATA_HOME", home.join(".local/share").into()),
        ] {
            spec.env.push((name.into(), value));
        }
        spec.env_remove.push("ZDOTDIR".into());

        let manager = PtyManager::default();
        let (out, to) = sink();
        let (ask, asked) = std::sync::mpsc::channel();
        let sink = move |event| {
            // fish waits for the terminal's answer to this.
            if matches!(&event, SessionEvent::Output(b) if b.windows(3).any(|w| w == b"\x1b[c" || w == b"[0c"))
            {
                let _ = ask.send(());
            }
            to(event);
        };
        let id = manager.spawn("p", Role::Claude, spec, sink).unwrap();
        let write = |text: &str| manager.write(&id, text.as_bytes()).unwrap();
        let becomes = |want| {
            eventually("the foreground", Duration::from_secs(20), || {
                asked.try_iter().for_each(|()| write("\x1b[?62;22c"));
                manager.foreground(&id).unwrap() == want
            });
        };
        becomes(Foreground::Claude);
        let args = format!(
            "fake-claude-args:4:[--settings][{}][--][{prompt}]",
            settings_file.display()
        );
        eventually_text("its arguments", &out, |t| {
            t.contains(&format!("fake-claude-in:{}", project.display())) && t.contains(&args)
        });
        write("/exit\r");
        eventually_text("its end", &out, |t| t.contains("fake-claude-exit"));
        becomes(Foreground::Shell);
        write("echo \"after:$PWD:\"\r");
        let after = format!("after:{}:", project.display());
        eventually_text("the shell", &out, |t| t.contains(&after));
        manager.kill_all();
    }
}
