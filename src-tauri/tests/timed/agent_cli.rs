//! What the launchers of the agents run, with fake programs: `/bin/sh` scripts.
#![cfg(unix)]

use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use kodare_core::settings::ClaudeSettings;
use kodare_lib::agent::AgentId;
use kodare_lib::agent_cli;
use kodare_lib::proc;
use kodare_lib::pty::shell::Start;

use crate::support;

fn fake(dir: &Path, name: &str, body: &str) -> PathBuf {
    support::write_script(&dir.join(name), body)
}

fn new_dir(root: &Path, name: &str) -> PathBuf {
    let dir = root.join(name);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// What the command line of the terminal's shell prints, with nothing of the system's: a real agent may be there.
fn started(
    (agent, trusted): (AgentId, bool),
    prompt: &str,
    path: &std::ffi::OsStr,
    home: &Path,
    project: &Path,
) -> String {
    let start = Start {
        shell: "/bin/bash".into(),
        dir: project.into(),
        cols: 80,
        rows: 24,
    };
    let settings = ClaudeSettings::default();
    let (spec, ..) =
        kodare_lib::agent::session_spec((agent, trusted), &settings, start, Some(prompt), None);
    let command = spec.args.last().unwrap().to_str().unwrap();
    let command = command.strip_suffix("; exec '/bin/bash' -i").unwrap();
    let out = std::process::Command::new("/bin/bash")
        .args(["-c", command])
        .current_dir(project)
        .env_clear()
        .env("PATH", path)
        .env("HOME", home)
        .envs(spec.env.iter().map(|(k, v)| (k, v)))
        .output()
        .unwrap();
    String::from_utf8(out.stdout).unwrap()
}

/// Whole: nothing in the prompt is the shell's or an option. Nothing is run that the project planted.
#[test]
fn each_agent_is_started_with_its_first_prompt_whole() {
    use AgentId::{Antigravity, Codex, Copilot, Opencode, Qwen};

    const PROMPT: &str = "-it's \"quoted\" $HOME `x`\nand more";
    let tmp = tempfile::tempdir().unwrap();
    let [bin, home, project] = ["bin", "home", "project"].map(|name| new_dir(tmp.path(), name));
    let path = format!(":.:{}", bin.display());
    let ran = |agent, trusted| started((agent, trusted), PROMPT, path.as_ref(), &home, &project);
    let after = |word: &str| format!("off=\n{word}[{PROMPT}]");
    // `knows`: the options in its help.
    for (agent, command, knows, trusted, want) in [
        (
            Codex,
            "codex",
            "--no-daemon",
            true,
            after("[--no-daemon][--]"),
        ),
        (Codex, "codex", "--model", true, after("[--]")),
        (Copilot, "copilot", "", false, after("[-i]")),
        (Opencode, "opencode", "--standalone", true, "off=\n".into()),
        (
            Opencode,
            "opencode",
            "--standalone",
            false,
            "off=1\n[--standalone]".into(),
        ),
        // One that cannot be held back from the project's own programs.
        (
            Opencode,
            "opencode",
            "--model",
            false,
            "opencode is not started".into(),
        ),
        (Qwen, "qwen", "", true, after("[-i]")),
        (Antigravity, "agy", "", true, after("[-i]")),
    ] {
        fake(&project, command, "echo planted");
        let missing = ran(agent, trusted);
        assert!(missing.contains("is not installed"), "{missing}");
        let body = format!(
            r#"[ "$1" != --help ] || {{ echo "usage: {knows}"; exit; }}
echo "off=$OPENCODE_DISABLE_PROJECT_CONFIG"
for a in "$@"; do printf '[%s]' "$a"; done"#
        );
        fake(&bin, command, &body);
        let said = ran(agent, trusted);
        assert!(said.starts_with(&want), "{agent:?} {knows}: {said}");
        std::fs::remove_file(bin.join(command)).unwrap();
    }
}

/// VS Code's `copilot` offers to install Copilot CLI. It lies in a folder of its own, which a link leads to on Linux and
/// which its terminals have on their `PATH`.
#[test]
fn what_only_offers_to_install_an_agent_is_not_that_agent() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = |name: &str| new_dir(tmp.path(), name);
    let (home, usr, real) = (dir("home"), dir("usr bin"), dir("real"));
    let (shim, own) = (dir("code/bin/copilot-shim"), dir("storage/copilotCli"));
    for folder in [&shim, &own] {
        fake(folder, "copilot", "echo offers");
    }
    symlink(shim.join("copilot"), usr.join("copilot")).unwrap();
    // The launcher's own tool.
    let tools = dir("tools");
    let readlink = proc::find_on_path("readlink").unwrap();
    symlink(readlink, tools.join("readlink")).unwrap();
    let path = std::env::join_paths([&own, &shim, &usr, &real, &tools]).unwrap();
    let found = || agent_cli::installed_in(&path, Some(&home)).contains(&AgentId::Copilot);
    let ran = || started((AgentId::Copilot, true), "hi", &path, &home, &home);
    assert!(!found());
    assert!(ran().contains("Copilot CLI is not installed"));

    // Behind them on the `PATH`, as npm links it.
    let package = dir("lib/node_modules/@github/copilot");
    fake(&package, "npm-loader.js", r#"echo "real $*""#);
    symlink(package.join("npm-loader.js"), real.join("copilot")).unwrap();
    assert!(found());
    assert_eq!(ran(), "real -i hi\n");
}
