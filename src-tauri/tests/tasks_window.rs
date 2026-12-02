//! The Tasks window (T-TASK-e): the hub that tells it the projects and open requests, `--tasks` on the command line
//! and its hand-over, a card's "open the task" for the main window, and its state in app.json.

use std::path::Path;
use std::sync::{Arc, Mutex};

use kodare_lib::app_state::{AppState, InboxWindowState};
use kodare_lib::cli::{inbox_request, tasks_window_request};
use kodare_lib::inbox::{InboxMainEvent, InboxProject, OpenNow};
use kodare_lib::tasks_window::{wants_tasks_window, TasksWindowHub, TasksWindowSnapshot, TITLE};
use tauri::ipc::{Channel, InvokeResponseBody};

fn project(id: &str, name: &str) -> InboxProject {
    InboxProject {
        id: id.into(),
        name: name.into(),
        root: format!("/home/u/{name}"),
    }
}

fn snapshots() -> (
    Channel<TasksWindowSnapshot>,
    Arc<Mutex<Vec<serde_json::Value>>>,
) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&seen);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            into.lock()
                .unwrap()
                .push(serde_json::from_str::<serde_json::Value>(&json).unwrap());
        }
        Ok(())
    });
    (channel, seen)
}

fn args(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| (*s).to_owned()).collect()
}

// ---- The hub ------------------------------------------------------------------------------------------------------

#[test]
fn listening_gets_the_current_snapshot_at_once_and_every_change() {
    let hub = TasksWindowHub::default();
    hub.sync(vec![project("s1", "my-project")], Some("s1".into()));
    let (channel, seen) = snapshots();
    hub.listen(channel);
    hub.sync(
        vec![project("s1", "my-project"), project("s2", "site")],
        Some("s2".into()),
    );
    hub.set_options(true, false);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    assert_eq!(seen[0]["active"], "s1");
    assert_eq!(seen[1]["active"], "s2");
    assert_eq!(seen[1]["projects"][1]["root"], "/home/u/site");
    assert_eq!(seen[2]["alwaysOnTop"], true);
    assert_eq!(seen[2]["reopenAtStart"], false);
}

#[test]
fn an_active_project_that_is_not_open_counts_as_none() {
    let hub = TasksWindowHub::default();
    hub.sync(vec![project("s1", "a")], Some("gone".into()));
    assert_eq!(hub.snapshot().active, None);
}

#[test]
fn open_requests_are_numbered_and_open_at_start_once_when_early() {
    let hub = TasksWindowHub::default();
    assert_eq!(hub.request_open(Some("s1".into()), None), OpenNow::AtStart);
    assert!(hub.start(), "the early request opens the window at start");
    assert!(!hub.start(), "once");
    assert_eq!(hub.request_open(None, Some("/p".into())), OpenNow::Now);
    let request = hub.snapshot().request.unwrap();
    assert_eq!(request.seq, 2);
    assert_eq!(request.project_id, None);
    assert_eq!(request.root.as_deref(), Some("/p"));
}

#[test]
fn without_a_request_nothing_opens_at_start() {
    assert!(!TasksWindowHub::default().start());
}

#[test]
fn a_reloading_page_gets_nothing_until_it_listens_again_and_a_failing_channel_is_dropped() {
    let hub = TasksWindowHub::default();
    let (channel, seen) = snapshots();
    hub.listen(channel);
    hub.page_loading();
    hub.sync(vec![project("s1", "a")], None);
    assert_eq!(seen.lock().unwrap().len(), 1, "only the snapshot at listen");
    hub.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    // The failed send dropped it: the next sync does not fail either.
    hub.sync(vec![], None);
}

#[test]
fn the_title_is_kodares_not_the_projects() {
    // TASK-000053: the user wants "Kodare" in the header, not the project folder's name.
    assert_eq!(TITLE, "Tasks — Kodare");
}

#[test]
fn a_card_opens_its_task_only_in_an_open_project_with_a_task_id() {
    let hub = TasksWindowHub::default();
    hub.sync(vec![project("s1", "a")], Some("s1".into()));
    let event = hub.open_task_event("s1", "TASK-000012").unwrap();
    assert_eq!(
        event,
        InboxMainEvent::OpenTask {
            project_id: "s1".into(),
            task_id: "TASK-000012".into(),
        }
    );
    let json = serde_json::to_value(&event).unwrap();
    assert_eq!(json["kind"], "openTask");
    assert_eq!(json["taskId"], "TASK-000012");
    assert!(
        hub.open_task_event("s2", "TASK-000012").is_err(),
        "not open"
    );
    for bad in [
        "TASK-000000",
        "TASK-12",
        "../TASK-000001",
        "task-000001",
        "TASK-0000012",
        "",
    ] {
        assert!(hub.open_task_event("s1", bad).is_err(), "{bad:?}");
    }
}

// ---- The command line ---------------------------------------------------------------------------------------------

#[test]
fn tasks_on_the_command_line_asks_for_the_tasks_window() {
    assert!(wants_tasks_window(&args(&["kodare", "--tasks"])));
    assert!(wants_tasks_window(&args(&["kodare", "p", "--tasks"])));
    assert!(
        !wants_tasks_window(&args(&["kodare", "--", "--tasks"])),
        "after -- it is a folder name"
    );
    assert!(
        !wants_tasks_window(&args(&["--tasks"])),
        "the program name is not an option"
    );
    assert!(!wants_tasks_window(&args(&["kodare", "--decisions"])));
}

#[test]
fn the_forwarded_request_names_the_first_folder_or_the_active_project() {
    let cwd = Path::new("/home/u");
    assert_eq!(
        tasks_window_request(&args(&["kodare", "--tasks"]), cwd),
        Some(None)
    );
    assert_eq!(
        tasks_window_request(&args(&["kodare", "--tasks", "proj", "other"]), cwd),
        Some(Some("/home/u/proj".into()))
    );
    assert_eq!(tasks_window_request(&args(&["kodare", "proj"]), cwd), None);
    // Both windows may be asked for on one command line.
    let both = args(&["kodare", "--decisions", "--tasks", "proj"]);
    assert!(inbox_request(&both, cwd).is_some());
    assert!(tasks_window_request(&both, cwd).is_some());
}

// ---- Its state in app.json ----------------------------------------------------------------------------------------

#[test]
fn the_tasks_window_state_is_read_with_defaults_and_kept_plausible() {
    let old: AppState = serde_json::from_str(r#"{"version":1}"#).unwrap();
    assert_eq!(old.tasks_window, InboxWindowState::default());
    let odd = AppState {
        tasks_window: InboxWindowState {
            width: f64::INFINITY,
            height: 10.0,
            x: Some(5),
            y: None,
            monitor: Some("x".repeat(300)),
            ..Default::default()
        },
        ..AppState::default()
    }
    .normalized();
    let d = InboxWindowState::default();
    assert_eq!(
        (odd.tasks_window.width, odd.tasks_window.height),
        (d.width, d.height)
    );
    assert_eq!((odd.tasks_window.x, odd.tasks_window.y), (None, None));
    assert_eq!(odd.tasks_window.monitor, None);
    let json = serde_json::to_value(AppState::default()).unwrap();
    assert!(json.get("tasksWindow").is_some(), "camelCase key");
}
