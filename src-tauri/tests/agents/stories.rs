//! What Kodare does alike for Codex, Copilot CLI and Antigravity CLI, whose hooks tell of them.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use kodare_lib::agent::AgentId;
use kodare_lib::claude_hooks::ClaudeState;
use kodare_lib::pty::claude_input::saving::{before_close, Worklog};
use kodare_lib::pty::claude_input::typing::Given;
use kodare_lib::pty::interrupted::Choice;
use serde_json::Value;

use super::fake::{home, Fake, World, LINE, SOON, TELL};
use super::support::term::eventually;

static CODEX: Fake = Fake {
    agent: AgentId::Codex,
    home: ("CODEX_HOME", "codex"),
};
static COPILOT: Fake = Fake {
    agent: AgentId::Copilot,
    home: ("COPILOT_HOME", "copilot"),
};
static AGY: Fake = Fake {
    agent: AgentId::Antigravity,
    home: ("FAKE_HOME", "gemini"),
};

/// The user has trusted Codex's hooks before.
fn world(fake: &'static Fake) -> World {
    let world = fake.world();
    if fake.agent == AgentId::Codex {
        let hooks = kodare_lib::agent::codex::hook_args();
        let hooks = hooks.iter().filter(|a| *a != "-c");
        let lines: String = hooks.map(|hook| format!("{hook}\n")).collect();
        std::fs::write(world.path("codex/trusted"), lines).unwrap();
    }
    world
}

fn at_once<T: Send>(each: impl IntoIterator<Item = T>, test: impl Fn(T) + Sync) {
    let test = &test;
    std::thread::scope(|s| {
        each.into_iter()
            .for_each(|one| drop(s.spawn(move || test(one))))
    });
}

/// Enter would be a yes.
#[test]
fn one_that_asks_is_told_nothing() {
    at_once([&CODEX, &COPILOT, &AGY], |fake| {
        let world = world(fake);
        let agent = world.start(Some("make it"), None).begun();
        agent.does("ask");
        agent.is(ClaudeState::Asking, "PermissionRequest");
        agent.refuses_all();
        agent.does("yes");
        agent.does("escape");
        agent.is(ClaudeState::Unknown, "Interrupt");
        assert_eq!(agent.give(LINE, TELL), Given::default());
        eventually("the line", SOON, || world.lines("prompts").len() == 2);
        agent.unharmed();
    });
}

#[test]
fn a_question_about_the_folder_is_not_answered() {
    for (fake, state, event) in [
        // It says that it rests.
        (&COPILOT, ClaudeState::Idle, "SessionStart"),
        (&AGY, ClaudeState::Asking, "PermissionRequest"),
    ] {
        let world = world(fake);
        std::fs::write(world.path("p/.fake/untrusted"), "").unwrap();
        let agent = world.start(Some("make it"), None);
        agent.is(state, event);
        agent.refuses_all();
        assert_eq!(world.lines("input"), [""; 0]);
        agent.unharmed();
    }
}

#[test]
fn one_that_was_killed_is_offered_and_goes_on_with_its_work() {
    let each = [
        (
            &CODEX,
            "resume SESSION",
            "/hookSpecificOutput/additionalContext",
        ),
        (&COPILOT, "--session-id SESSION -i", "/additionalContext"),
        (
            &AGY,
            "--conversation SESSION -i",
            "/injectSteps/0/systemMessage/systemMessage",
        ),
    ];
    at_once(each, |(fake, goes_on, said)| {
        let world = world(fake);
        let agent = world.start(Some("make it"), None).begun();
        let session = agent.status().session_id.unwrap();
        agent.kill();
        assert!(agent.status().interrupted.unwrap().working);
        drop(agent);
        // Only a shell, until the user has chosen.
        let shell = world.start(None, None);
        assert!(shell.started.interrupted.is_some_and(|i| i.working));
        assert_eq!(world.lines("started").len(), 1);
        drop(shell);
        let agent = world.start(None, Some(Choice::GoOn));
        assert!(agent.started.resumed);
        agent.is(ClaudeState::Busy, "UserPromptSubmit");
        let started = &world.lines("started")[1];
        let goes_on = goes_on.replace("SESSION", &session);
        let ends = format!(" {goes_on} Kodare: go on with the work that was interrupted.");
        assert!(started.ends_with(&ends), "{started}");
        eventually("it is told what happened", SOON, || {
            !agent.heard().is_empty()
        });
        let heard = agent.heard()[0].pointer(said).unwrap().to_string();
        assert!(
            heard.contains("was killed in the middle of its work"),
            "{heard}"
        );
    });
}

#[test]
fn codex_without_the_users_yes_to_the_hooks_is_told_nothing() {
    let world = CODEX.world();
    let codex = world.start(Some("make it"), None);
    codex.is(ClaudeState::Asking, "PermissionRequest");
    assert!(codex.give(LINE, TELL).why.is_some());
    codex.types("n");
    codex.is(ClaudeState::Busy, "UserPromptSubmit");
    eventually("they are silent", SOON, || codex.status().unhooked);
    codex.does("ask");
    codex.is(ClaudeState::Asking, "PermissionRequest");
    assert!(codex.give(LINE, TELL).why.is_some());
    // Nor is a close kept waiting for it.
    let root = world.path("p");
    let worklogs = [Worklog {
        project: "p",
        root: &root,
        folder: "w",
        fingerprint: &|| Some("same".into()),
    }];
    let never = AtomicBool::new(false);
    assert!(before_close(&*codex.terminals, &worklogs, &never, &|_| ()).is_empty());
    let typed = std::fs::read_to_string(world.path("p/.fake/input"));
    assert_eq!(typed.unwrap(), "n");
}

/// Antigravity CLI's folder of hooks is part of its workspace, where it may write without a question. And the checks of new
/// versions start both with the hooks that Kodare does.
#[test]
fn an_agent_cannot_change_its_hooks_and_the_compat_checks_have_the_same() {
    use std::os::unix::fs::PermissionsExt;
    let (agy, copilot) = (AGY.world(), COPILOT.world());
    let _agy = agy.start(Some("make it"), None).begun();
    let _copilot = copilot.start(Some("make it"), None).begun();
    let kodares = |name: &str| home().join("kodare").join(name);
    for (path, mode) in [
        ("antigravity-hooks", 0o500),
        ("antigravity-hooks/.agents", 0o500),
        ("antigravity-hooks/.agents/hooks.json", 0o400),
    ] {
        let has = std::fs::metadata(kodares(path)).unwrap().permissions();
        assert_eq!(has.mode() & 0o777, mode, "{path}");
    }
    let read =
        |path: PathBuf| -> Value { serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap() };
    let checks = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests");
    for (theirs, ours) in [
        (
            "antigravity-compat/hooks.json",
            "antigravity-hooks/.agents/hooks.json",
        ),
        (
            "copilot-compat/plugin/hooks.json",
            "copilot-plugin/hooks.json",
        ),
    ] {
        assert_eq!(read(checks.join(theirs)), read(kodares(ours)), "{theirs}");
    }
}
