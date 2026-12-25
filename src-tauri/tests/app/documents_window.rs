//! The Documents window's hub: no message and no unsaved document is lost on the way.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use kodare_lib::documents_window::{
    DocumentsWindowEvent, DocumentsWindowHub, WindowTab, MAX_QUEUED,
};
use kodare_lib::fs::guard::RootKind;
use kodare_lib::side_page::SideProject;
use serde_json::{json, Value};
use tauri::ipc::Channel;

use crate::support;
use support::recorder;

fn project(id: &str, name: &str) -> SideProject {
    SideProject {
        id: id.into(),
        name: name.into(),
        root: format!("/home/u/{name}"),
        agent: Default::default(),
        deaf: false,
    }
}

fn window() -> (Channel<DocumentsWindowEvent>, Arc<Mutex<Vec<Value>>>) {
    recorder()
}

fn tab(id: &str, unsaved: bool) -> WindowTab {
    WindowTab {
        mode: "edit".into(),
        active: false,
        id: id.into(),
        path: Some(id.into()),
        root: RootKind::Project,
        unsaved,
        draft: Some(format!("window-1-file:project:{id}")),
    }
}

fn open_hub() -> DocumentsWindowHub {
    let hub = DocumentsWindowHub::default();
    hub.sync(
        vec![project("s1", "my-project"), project("s2", "site")],
        Some("s1".into()),
    );
    hub
}

#[test]
fn messages_for_a_window_not_listening_yet_are_kept_until_it_listens() {
    let hub = open_hub();
    hub.send_to_window("s1".into(), json!({ "kind": "open", "path": "a.md" }))
        .unwrap();
    hub.send_to_window("s2".into(), json!({ "kind": "open", "path": "b.md" }))
        .unwrap();
    // Only open projects.
    assert!(hub
        .send_to_window("gone".into(), json!({ "kind": "open" }))
        .is_err());
    let (channel, seen) = window();
    hub.listen(channel);
    hub.send_to_window("s1".into(), json!({ "kind": "show", "id": "a.md" }))
        .unwrap();
    let seen = seen.lock().unwrap();
    let kinds: Vec<_> = seen.iter().map(|e| e["kind"].clone()).collect();
    assert_eq!(kinds, ["state", "message", "message", "message"]);
    assert_eq!(seen[1]["projectId"], "s1");
    assert_eq!(seen[1]["body"]["path"], "a.md");
    assert_eq!(seen[2]["body"]["path"], "b.md");
    assert_eq!(seen[3]["body"]["kind"], "show");
}

#[test]
fn more_messages_than_can_be_kept_are_refused_and_none_is_lost() {
    let hub = open_hub();
    for i in 0..MAX_QUEUED {
        hub.send_to_window("s1".into(), json!({ "n": i })).unwrap();
    }
    let refused = hub.send_to_window("s1".into(), json!({ "n": "one more" }));
    assert_eq!(refused.unwrap_err().kind(), "Unavailable");
    let (channel, seen) = window();
    hub.listen(channel);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1 + MAX_QUEUED);
    assert_eq!(seen[1]["body"]["n"], 0);
}

#[test]
fn closing_with_unsaved_documents_asks_the_window_first() {
    let hub = open_hub();
    // Nothing unsaved: it closes.
    assert!(hub.close_requested());
    hub.set_window_tabs("s1".into(), vec![tab("a.md", true)]);
    // No page listens: it cannot ask, so it closes.
    assert!(hub.close_requested());
    let (channel, seen) = window();
    hub.listen(channel);
    assert!(!hub.close_requested());
    assert_eq!(seen.lock().unwrap().last().unwrap()["closeAsked"], 1);
    // Saved or discarded: it closes.
    hub.set_window_tabs("s1".into(), vec![tab("a.md", false)]);
    assert!(hub.close_requested());
}

#[test]
fn closing_a_project_takes_the_windows_unsaved_documents_back() {
    let hub = open_hub();
    let (channel, seen) = window();
    hub.listen(channel);
    // Nothing unsaved in that project: nothing to wait for.
    hub.set_window_tabs("s2".into(), vec![tab("b.md", false)]);
    assert!(hub.begin_return(&["s2".into()]).is_none());
    hub.set_window_tabs("s1".into(), vec![tab("a.md", true)]);
    let rx = hub.begin_return(&["s1".into()]).unwrap();
    let asked = seen.lock().unwrap().last().unwrap().clone();
    assert_eq!(asked["kind"], "return");
    assert_eq!(asked["projectIds"], json!(["s1"]));
    let seq = asked["seq"].as_u64().unwrap();
    // An answer to another request is ignored.
    assert!(!hub.finish_return(seq + 1, vec![json!({ "id": "x" })]));
    assert!(hub.finish_return(seq, vec![json!({ "id": "a.md" })]));
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(1)).unwrap(),
        vec![json!({ "id": "a.md" })]
    );

    let ask = || {
        let rx = hub.begin_return(&["s1".into()]).unwrap();
        let seq = seen.lock().unwrap().last().unwrap()["seq"].as_u64();
        (rx, seq.unwrap())
    };
    // Nobody waits any more: the window must keep them.
    let (rx, seq) = ask();
    drop(rx);
    assert!(!hub.finish_return(seq, vec![json!({ "id": "a.md" })]));
    // The window's page reloads: the wait ends with nothing.
    let (rx, _) = ask();
    hub.page_loading();
    let ended = rx.recv_timeout(Duration::from_secs(1));
    assert_eq!(ended, Err(std::sync::mpsc::RecvTimeoutError::Disconnected));
}

#[test]
fn a_document_moved_to_a_window_still_starting_is_handed_back_from_the_queue() {
    let hub = open_hub();
    let adopt = |id: &str| json!({ "kind": "adopt", "doc": { "id": id } });
    hub.send_to_window("s1".into(), adopt("a.md")).unwrap();
    hub.send_to_window("s2".into(), adopt("b.md")).unwrap();
    hub.send_to_window("s1".into(), json!({ "kind": "open", "path": "c.md" }))
        .unwrap();
    let rx = hub.begin_return(&["s1".into()]).unwrap();
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(1)).unwrap(),
        vec![json!({ "projectId": "s1", "doc": { "id": "a.md" } })]
    );
    assert!(hub.begin_return(&["s1".into()]).is_none());
    // The window does not get it as well.
    let (channel, seen) = window();
    hub.listen(channel);
    let bodies: Vec<_> = seen.lock().unwrap()[1..]
        .iter()
        .map(|e| e["body"].clone())
        .collect();
    assert_eq!(
        bodies,
        [adopt("b.md"), json!({ "kind": "open", "path": "c.md" })]
    );
}

#[test]
fn a_document_just_moved_is_asked_for_before_the_windows_tabs_show_it() {
    let hub = open_hub();
    hub.send_to_window("s1".into(), json!({ "kind": "adopt", "doc": {} }))
        .unwrap();
    let (channel, _seen) = window();
    hub.listen(channel);
    assert!(hub.begin_return(&["s2".into()]).is_none());
    assert!(hub.begin_return(&["s1".into()]).is_some());
    hub.set_window_tabs("s1".into(), vec![tab("a.md", false)]);
    assert!(hub.begin_return(&["s1".into()]).is_none());
    hub.send_to_window("s1".into(), json!({ "kind": "adopt", "doc": {} }))
        .unwrap();
    assert!(hub.begin_return(&["s1".into()]).is_some());
    hub.page_loading();
    assert!(hub.begin_return(&["s1".into()]).is_none());
}

#[test]
fn the_drafts_of_the_windows_documents_are_its_own_until_its_page_ends() {
    let hub = open_hub();
    let view = WindowTab {
        draft: None,
        ..tab("view", false)
    };
    hub.set_window_tabs("s1".into(), vec![tab("a.md", true), view]);
    assert_eq!(hub.held_drafts("s1"), ["window-1-file:project:a.md"]);
    assert!(hub.held_drafts("s2").is_empty());
    hub.page_loading();
    assert!(hub.held_drafts("s1").is_empty());
}
