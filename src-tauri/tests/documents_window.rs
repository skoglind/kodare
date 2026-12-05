//! The Documents window (TASK-000090): the hub that tells it where it is and relays the two pages' messages, the
//! tab reports both ways, the close question, the hand-back before a project or Kodare closes, `--documents` on the
//! command line, and its state in app.json.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use kodare_lib::app_state::{AppState, DocumentsTerminal, InboxWindowState};
use kodare_lib::documents_window::{
    wants_documents_window, DocumentsMainEvent, DocumentsWindowEvent, DocumentsWindowHub,
    WindowTab, MAX_QUEUED, TITLE,
};
use kodare_lib::fs::guard::RootKind;
use kodare_lib::inbox::{InboxProject, OpenNow};
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody};

fn project(id: &str, name: &str) -> InboxProject {
    InboxProject {
        id: id.into(),
        name: name.into(),
        root: format!("/home/u/{name}"),
    }
}

fn recorder<T: serde::Serialize + Clone>() -> (Channel<T>, Arc<Mutex<Vec<Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&seen);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            into.lock()
                .unwrap()
                .push(serde_json::from_str::<Value>(&json).unwrap());
        }
        Ok(())
    });
    (channel, seen)
}

fn window() -> (Channel<DocumentsWindowEvent>, Arc<Mutex<Vec<Value>>>) {
    recorder()
}

fn main_window() -> (Channel<DocumentsMainEvent>, Arc<Mutex<Vec<Value>>>) {
    recorder()
}

fn tab(id: &str, unsaved: bool) -> WindowTab {
    WindowTab {
        id: id.into(),
        path: Some(id.into()),
        root: RootKind::Project,
        unsaved,
    }
}

fn args(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| (*s).to_owned()).collect()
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
fn the_window_gets_its_state_at_once_and_follows_the_active_project() {
    let hub = open_hub();
    let (channel, seen) = window();
    hub.listen(channel);
    hub.sync(
        vec![project("s1", "my-project"), project("s2", "site")],
        Some("s2".into()),
    );
    hub.set_options(true, true);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    assert_eq!(seen[0]["kind"], "state");
    assert_eq!(seen[0]["active"], "s1");
    assert_eq!(seen[1]["active"], "s2");
    assert_eq!(seen[2]["alwaysOnTop"], true);
    assert_eq!(seen[2]["reopenAtStart"], true);
    assert_eq!(seen[2]["closeAsked"], 0);
}

#[test]
fn a_closed_projects_tab_lists_are_dropped() {
    let hub = open_hub();
    hub.set_window_tabs("s2".into(), vec![tab("b.md", true)]);
    hub.sync(vec![project("s1", "my-project")], Some("s1".into()));
    assert!(hub.window_tabs("s2").is_empty());
    // Nothing unsaved is left to ask about.
    let (channel, _seen) = window();
    hub.listen(channel);
    assert!(hub.close_requested(false));
}

#[test]
fn the_title_names_the_active_project() {
    let hub = DocumentsWindowHub::default();
    assert_eq!(hub.title(), TITLE);
    hub.sync(vec![project("s1", "my-project")], Some("s1".into()));
    assert_eq!(hub.title(), "Documents — my-project — Kodare");
    // An active id that is not open counts as none.
    hub.sync(vec![project("s1", "my-project")], Some("gone".into()));
    assert_eq!(hub.title(), TITLE);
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
fn the_kept_messages_are_bounded_the_oldest_dropped() {
    let hub = open_hub();
    for i in 0..MAX_QUEUED + 3 {
        hub.send_to_window("s1".into(), json!({ "n": i })).unwrap();
    }
    let (channel, seen) = window();
    hub.listen(channel);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1 + MAX_QUEUED);
    assert_eq!(seen[1]["body"]["n"], 3);
}

#[test]
fn the_panel_tabs_reach_the_window_and_only_on_a_change() {
    let hub = open_hub();
    let (channel, seen) = window();
    hub.listen(channel);
    hub.set_panel_tabs("s1".into(), vec!["a.md".into()]);
    hub.set_panel_tabs("s1".into(), vec!["a.md".into()]);
    hub.set_panel_tabs("gone".into(), vec!["x".into()]);
    hub.set_panel_tabs("s1".into(), vec![]);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    assert_eq!(seen[1]["panelTabs"]["s1"], json!(["a.md"]));
    assert_eq!(seen[2]["panelTabs"], json!({}));
}

#[test]
fn the_window_tabs_reach_the_main_window_also_when_it_listens_later() {
    let hub = open_hub();
    hub.set_window_tabs("s1".into(), vec![tab("a.md", true)]);
    // A project that is not open is ignored.
    hub.set_window_tabs("gone".into(), vec![tab("x", false)]);
    let (channel, seen) = main_window();
    hub.listen_main(channel);
    hub.set_window_tabs("s2".into(), vec![tab("b.md", false)]);
    {
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0]["kind"], "tabs");
        assert_eq!(seen[0]["projectId"], "s1");
        assert_eq!(seen[0]["tabs"][0]["unsaved"], true);
        assert_eq!(seen[1]["tabs"][0]["path"], "b.md");
    }
    assert_eq!(hub.window_tabs("s1"), vec![tab("a.md", true)]);
    // The window's page reloads: its tabs are gone, and the main window is told.
    hub.page_loading();
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 4);
    assert_eq!(seen[2]["tabs"], json!([]));
    assert_eq!(seen[3]["tabs"], json!([]));
    assert!(hub.window_tabs("s1").is_empty());
}

#[test]
fn a_message_for_the_main_window_needs_an_open_project_and_a_listener() {
    let hub = open_hub();
    assert!(hub.send_to_main("s1".into(), json!({})).is_err());
    let (channel, seen) = main_window();
    hub.listen_main(channel);
    assert!(hub.send_to_main("gone".into(), json!({})).is_err());
    hub.send_to_main("s1".into(), json!({ "kind": "adopt" }))
        .unwrap();
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0]["kind"], "message");
    assert_eq!(seen[0]["body"]["kind"], "adopt");
}

#[test]
fn closing_with_unsaved_documents_asks_the_window_first() {
    let hub = open_hub();
    // Nothing unsaved: it closes.
    assert!(hub.close_requested(false));
    hub.set_window_tabs("s1".into(), vec![tab("a.md", true)]);
    // No page listens: it cannot ask, so it closes.
    assert!(hub.close_requested(false));
    let (channel, seen) = window();
    hub.listen(channel);
    assert!(!hub.close_requested(false));
    assert_eq!(seen.lock().unwrap().last().unwrap()["closeAsked"], 1);
    // Saved or discarded: it closes.
    hub.set_window_tabs("s1".into(), vec![tab("a.md", false)]);
    assert!(hub.close_requested(false));
}

#[test]
fn closing_while_a_command_runs_in_its_terminal_asks_the_window_first() {
    // TASK-000117: as with unsaved documents, the page asks (its close question for running jobs).
    let hub = open_hub();
    // No page listens: it cannot ask, so it closes.
    assert!(hub.close_requested(true));
    let (channel, seen) = window();
    hub.listen(channel);
    assert!(!hub.close_requested(true));
    assert_eq!(seen.lock().unwrap().last().unwrap()["closeAsked"], 1);
    // The command ended: it closes.
    assert!(hub.close_requested(false));
    // Close anyway: the next request closes although the command still runs, once only.
    hub.confirm_jobs();
    assert!(hub.close_requested(true));
    assert!(!hub.close_requested(true));
    // A confirmation not used by a close does not outlive it.
    hub.confirm_jobs();
    assert!(hub.close_requested(false));
    assert!(!hub.close_requested(true));
    // Nor a reload of the page.
    hub.confirm_jobs();
    hub.page_loading();
    let (channel, _seen) = window();
    hub.listen(channel);
    assert!(!hub.close_requested(true));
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
    hub.finish_return(seq + 1, vec![json!({ "id": "x" })]);
    hub.finish_return(seq, vec![json!({ "id": "a.md" })]);
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(1)).unwrap(),
        vec![json!({ "id": "a.md" })]
    );
}

#[test]
fn a_window_that_reloads_ends_a_hand_back_with_nothing() {
    let hub = open_hub();
    let (channel, _seen) = window();
    hub.listen(channel);
    hub.set_window_tabs("s1".into(), vec![tab("a.md", true)]);
    let rx = hub.begin_return(&["s1".into()]).unwrap();
    hub.page_loading();
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
}

#[test]
fn a_request_before_the_start_opens_the_window_at_the_start() {
    let hub = DocumentsWindowHub::default();
    assert_eq!(hub.request_open(), OpenNow::AtStart);
    assert!(hub.start());
    assert!(!hub.start());
    assert_eq!(hub.request_open(), OpenNow::Now);
}

#[test]
fn the_main_page_reloading_drops_the_panels_tab_lists() {
    let hub = open_hub();
    hub.set_panel_tabs("s1".into(), vec!["a.md".into()]);
    let (channel, seen) = window();
    hub.listen(channel);
    hub.main_loading();
    let seen = seen.lock().unwrap();
    assert_eq!(seen.last().unwrap()["panelTabs"], json!({}));
}

#[test]
fn documents_on_the_command_line_asks_for_the_documents_window() {
    assert!(wants_documents_window(&args(&["kodare", "--documents"])));
    assert!(wants_documents_window(&args(&[
        "kodare",
        "p",
        "--documents"
    ])));
    assert!(!wants_documents_window(&args(&[
        "kodare",
        "--",
        "--documents"
    ])));
    assert!(!wants_documents_window(&args(&["--documents"])));
    assert!(!wants_documents_window(&args(&["kodare", "--tasks"])));
    assert!(kodare_lib::cli::early_answer(&args(&["kodare", "--documents"]), "1").is_none());
    assert!(kodare_lib::cli::HELP.contains("--documents"));
}

#[test]
fn the_documents_window_state_is_read_with_defaults_and_kept_plausible() {
    let old: AppState = serde_json::from_value(json!({ "version": 1 })).unwrap();
    assert_eq!(old.documents_window, InboxWindowState::default());
    let odd = AppState {
        documents_window: InboxWindowState {
            width: 1.0,
            height: f64::NAN,
            open: true,
            ..Default::default()
        },
        ..AppState::default()
    }
    .normalized();
    let d = InboxWindowState::default();
    assert_eq!(
        (odd.documents_window.width, odd.documents_window.height),
        (d.width, d.height)
    );
    assert!(odd.documents_window.open);
    let json = serde_json::to_value(AppState::default()).unwrap();
    assert!(json.get("documentsWindow").is_some(), "camelCase key");
}

#[test]
fn the_terminal_pane_is_kept_in_app_json_hidden_by_default_and_in_bounds() {
    // TASK-000100: shown or not and its share of the height; an older file has none.
    let old: AppState = serde_json::from_value(json!({ "version": 1 })).unwrap();
    assert_eq!(old.documents_terminal, DocumentsTerminal::default());
    assert!(!old.documents_terminal.visible);
    let odd = AppState {
        documents_terminal: DocumentsTerminal {
            visible: true,
            split: 7.0,
        },
        ..AppState::default()
    }
    .normalized();
    assert_eq!(odd.documents_terminal.split, DocumentsTerminal::SPLIT_MAX);
    let nan = DocumentsTerminal {
        visible: false,
        split: f64::NAN,
    }
    .normalized();
    assert_eq!(nan.split, DocumentsTerminal::SPLIT_DEFAULT);
    let json = serde_json::to_value(AppState::default()).unwrap();
    assert_eq!(
        json["documentsTerminal"],
        json!({ "visible": false, "split": 0.35 })
    );
}

#[test]
fn the_window_gets_its_terminal_pane_with_its_state() {
    // TASK-000100: loaded at the start (sent), set by its page (kept, not sent back).
    let hub = open_hub();
    let (channel, seen) = window();
    hub.listen(channel);
    hub.set_terminal(
        DocumentsTerminal {
            visible: true,
            split: 0.5,
        },
        true,
    );
    hub.set_terminal(
        DocumentsTerminal {
            visible: false,
            split: 0.01,
        },
        false,
    );
    hub.sync(vec![project("s1", "my-project")], Some("s1".into()));
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3, "{seen:?}");
    assert_eq!(
        seen[1]["terminal"],
        json!({ "visible": true, "split": 0.5 })
    );
    assert_eq!(
        seen[2]["terminal"],
        json!({ "visible": false, "split": 0.1 })
    );
}
