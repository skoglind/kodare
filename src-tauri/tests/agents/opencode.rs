//! opencode, with its own server on 127.0.0.1.

use kodare_core::platform::os::process_alive;
use kodare_core::time::now_ms;
use kodare_lib::agent::AgentId;
use kodare_lib::claude_hooks::ClaudeState;
use kodare_lib::pty::claude_input::typing::Given;
use kodare_lib::pty::interrupted::Choice;
use serde_json::Value;

use super::fake::{terminals, Fake, Running, World, LINE, REST, SOON, TELL, WORKLOG};
use super::support::term::{eventually, eventually_text};

static OPENCODE: Fake = Fake {
    agent: AgentId::Opencode,
    home: ("FAKE_DATA", "data"),
};

/// Whose servers behave in this way.
fn with_server(how: &str) -> World {
    let mut world = OPENCODE.world();
    world.vars.push(("FAKE_SERVER", how.into()));
    world
}

impl World {
    /// What the fake has written down, one a line.
    fn noted(&self, name: &str) -> Vec<Value> {
        let lines = self.lines(name).into_iter();
        lines.map(|l| serde_json::from_str(&l).unwrap()).collect()
    }

    /// The path below the session, and the text, of all that was said to it.
    fn given(&self) -> Vec<(String, String)> {
        let calls = self.noted("calls").into_iter();
        let given = calls.filter_map(|call| {
            let what = call["path"].as_str()?.rsplit('/').next()?.to_owned();
            Some((what, call["body"]["text"].as_str()?.to_owned()))
        });
        given.collect()
    }

    /// Its last server or window ends.
    fn ends(&self, name: &str) {
        let pid = self.noted(name).pop().unwrap()["pid"].as_u64().unwrap();
        eventually(name, SOON, || !process_alive(pid as u32));
    }
}

impl Running<'_> {
    /// Its window is there.
    fn shown(self) -> Self {
        eventually_text("the window", &self.out, |t| t.contains("window "));
        self
    }

    /// The session its window was opened with.
    fn session(&self) -> String {
        let window = self.world.noted("windows").pop().unwrap();
        window["args"][3].as_str().unwrap().to_owned()
    }
}

#[test]
fn it_gets_a_server_of_its_own_whose_password_no_argument_tells() {
    let world = OPENCODE.world();
    let _opencode = world.start(Some("make it"), None).shown();
    let (server, window) = (&world.noted("servers")[0], &world.noted("windows")[0]);
    let password = server["password"].as_str().unwrap();
    assert_eq!(
        (password.len(), window["password"].as_str()),
        (64, Some(password))
    );
    let args = format!("{}{}", server["args"], window["args"]);
    assert!(
        args.contains("http://127.0.0.1:") && !args.contains(password),
        "{args}"
    );
    assert_eq!(world.given(), [("prompt".into(), "make it".into())]);
}

#[test]
fn a_server_that_does_not_want_to_end_is_ended_with_its_terminal() {
    let world = with_server("stubborn");
    let opencode = world.start(None, None).shown();
    opencode.terminals.kill(opencode.id()).unwrap();
    world.ends("servers");
}

#[test]
fn a_project_closed_while_the_server_starts_leaves_none_behind() {
    let world = OPENCODE.world();
    let started = world.start_in(terminals(), None, None, &|| false);
    assert!(started.is_err());
    world.ends("servers");
}

#[test]
fn without_trust_the_projects_configuration_and_the_worklogs_line_are_left_out() {
    let mut world = OPENCODE.world();
    world.trust(false);
    let opencode = world.start(None, None).shown();
    let env = &world.noted("servers")[0]["env"];
    assert_eq!(env["OPENCODE_DISABLE_PROJECT_CONFIG"], "1");
    assert!(world.given().is_empty());
    assert_eq!(opencode.started.resume_withheld.as_deref(), Some(WORKLOG));
}

/// It cannot be told to leave the project's configuration out.
#[test]
fn version_1_is_not_started_without_trust() {
    let mut part = kodare_testkit::part("opencode::part_with_version_1");
    kodare_testkit::assert_part_passed(&part.env("FAKE_VERSION", "1.19.6").output().unwrap());
}

#[test]
#[ignore = "run by the test above"]
fn part_with_version_1() {
    let mut world = OPENCODE.world();
    world.trust(false);
    let shell = world.start(Some("make it"), None);
    eventually_text("why", &shell.out, |t| t.contains("opencode is not started"));
    assert!(world.noted("servers").is_empty() && world.noted("windows").is_empty());
}

#[test]
fn after_a_lost_connection_the_state_is_asked_for() {
    let world = OPENCODE.world();
    let opencode = world.start(Some("make it"), None).shown();
    opencode.is(ClaudeState::Busy, "UserPromptSubmit");
    // It asks while nobody hears.
    opencode.does("hide asks");
    assert_eq!(opencode.status().state, ClaudeState::Busy);
    opencode.does("cut");
    opencode.is(ClaudeState::Asking, "PermissionRequest");
}

#[test]
fn a_prompt_without_an_answer_is_sent_again_as_the_same_one() {
    for (server, told_of) in [("lose 1", false), ("lose 2", true)] {
        let world = with_server(server);
        let opencode = world.start(Some("make it"), None).shown();
        let said = opencode.started.notice.as_deref().unwrap_or_default();
        assert_eq!(
            said.contains("may not have got its first line"),
            told_of,
            "{said}"
        );
        let calls = world.noted("calls").split_off(1);
        let ids: Vec<&Value> = calls.iter().map(|c| &c["body"]["id"]).collect();
        assert!(ids.len() == 2 && ids[0] == ids[1], "{ids:?}");
        assert!(ids[0].as_str().unwrap().starts_with("msg_"), "{ids:?}");
    }
}

#[test]
fn a_session_whose_server_died_waits_for_the_users_choice() {
    let world = OPENCODE.world();
    let opencode = world.start(Some("make it"), None).shown();
    let session = opencode.session();
    opencode.is(ClaudeState::Busy, "UserPromptSubmit");
    opencode.does("die");
    opencode.is(ClaudeState::Ended, "");
    // Its window would go on calling a port that anyone can take.
    world.ends("windows");
    opencode.terminals.close(true);
    drop(opencode);
    let given = world.given().len();

    let shell = world.start(None, None);
    assert!(shell.started.interrupted.unwrap().working);
    assert_eq!(world.noted("servers").len(), 1);
    drop(shell);
    let again = world.start(None, Some(Choice::GoOn)).shown();
    assert!(again.started.resumed);
    assert_eq!(again.session(), session);
    eventually("it is told", SOON, || world.given().len() == given + 2);
    let told = &world.given()[given..];
    assert!(
        told[0].1.contains("was killed in the middle of its work"),
        "{told:?}"
    );
    assert!(told[1].1.contains("go on with the work"), "{told:?}");
}

/// Two would write in it.
#[test]
fn a_session_in_work_elsewhere_is_not_opened() {
    let world = OPENCODE.world();
    let opencode = world.start(Some("make it"), None).shown();
    let session = opencode.session();
    opencode.is(ClaudeState::Busy, "UserPromptSubmit");
    opencode.does("done");
    opencode.is(ClaudeState::Idle, "Stop");
    opencode.terminals.close(true);
    drop(opencode);
    // As another opencode writes it to the database they share.
    let path = world.path("data").join(format!("{session}.json"));
    let mut kept: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    kept["time"]["busy"] = (now_ms() + 60_000).into();
    std::fs::write(&path, kept.to_string()).unwrap();

    let again = world.start(None, None).shown();
    let notice = again.started.notice.as_deref().unwrap_or_default();
    assert!(
        notice.contains("to be in work in another opencode"),
        "{notice}"
    );
    assert_ne!(again.session(), session);
}

#[test]
fn it_is_told_over_the_connection_beside_what_the_user_writes_but_not_while_it_asks() {
    let world = OPENCODE.world();
    let opencode = world.start(Some("make it"), None).shown();
    opencode.is(ClaudeState::Busy, "UserPromptSubmit");
    assert!(opencode.give("Kodare: x", REST).why.is_some());
    opencode.does("asks");
    opencode.is(ClaudeState::Asking, "PermissionRequest");
    assert!(opencode.give("Kodare: y", TELL).why.is_some());
    opencode.does("allowed");
    opencode.does("done");
    opencode.is(ClaudeState::Idle, "Stop");
    opencode.types("half");
    assert_eq!(opencode.give(LINE, REST), Given::default());
    opencode.is(ClaudeState::Busy, "UserPromptSubmit");
    assert_eq!(world.given()[1..], [("synthetic".into(), LINE.into())]);
    assert_eq!(world.noted("keys"), ["half"]);
}
