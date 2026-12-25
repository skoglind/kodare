//! The Decision Inbox window: closing with unsent answers and file links.

use kodare_lib::inbox::{InboxHub, InboxSnapshot};
use kodare_lib::main_window::MainWindowEvent;
use kodare_lib::side_page::SideProject;

use crate::support;
use support::{failing_channel, recorder};

fn project(id: &str, name: &str) -> SideProject {
    SideProject {
        id: id.into(),
        name: name.into(),
        root: format!("/home/u/{name}"),
        agent: Default::default(),
        deaf: false,
    }
}

#[test]
fn closing_with_unsent_answers_asks_the_page_first() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], None);
    // Nothing unsent: it closes.
    assert!(hub.close_requested(false));
    let (channel, seen) = recorder::<InboxSnapshot>();
    hub.listen(channel);
    assert!(!hub.close_requested(true), "held: the page asks");
    assert_eq!(hub.snapshot().close_asked, 1);
    assert_eq!(seen.lock().unwrap().last().unwrap()["closeAsked"], 1);
    assert!(!hub.close_requested(true));
    assert_eq!(hub.snapshot().close_asked, 2, "each close asks again");
}

#[test]
fn a_page_that_cannot_ask_does_not_keep_the_window_open() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], None);
    hub.listen(failing_channel());
    assert!(hub.close_requested(true));
}

#[test]
fn a_file_link_goes_to_the_main_window_only_inside_an_open_project() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], Some("s1".into()));
    // No main window listening yet: said, nothing lost silently.
    assert!(hub.open_file("s1", "src/main.rs", Some(3)).is_err());
    let (channel, seen) = recorder::<MainWindowEvent>();
    hub.listen_main(channel);
    hub.open_file("s1", "src/main.rs", Some(3)).unwrap();
    hub.open_file("s1", ".kodare/settings.json", Some(0))
        .unwrap();
    for bad in [
        "",
        "/etc/passwd",
        "../secret",
        "src/../../x",
        "./a",
        "a/./b",
        "a//b",
        "a\\b",
        "a\nb",
        &"a".repeat(4097),
    ] {
        assert!(hub.open_file("s1", bad, None).is_err(), "{bad:?}");
    }
    assert!(hub.open_file("gone", "src/main.rs", None).is_err());
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 3, "{seen:?}");
    assert_eq!(
        seen[1],
        serde_json::json!({ "kind": "openFile", "projectId": "s1", "path": "src/main.rs", "line": 3 })
    );
    assert_eq!(seen[2]["line"], serde_json::Value::Null, "line 0 is none");
}
