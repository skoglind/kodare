//! The Decision Inbox window (T-M7-06): the hub that tells it the projects and open requests, `--decisions` on the
//! command line and its single-instance hand-over, where it is placed, its state in app.json, and the decisions
//! channel per webview (a second window must not take the main window's updates).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use kodare_lib::app_state::{AppState, InboxWindowState};
use kodare_lib::cli::inbox_request;
use kodare_lib::decisions::Listeners;
use kodare_lib::inbox::{
    is_decision_id, is_project_path, placement, wants_inbox, InboxDraft, InboxHub, InboxMainEvent,
    InboxProject, InboxSnapshot, MonitorArea, OpenNow, MAX_DRAFTS, TITLE,
};
use tauri::ipc::{Channel, InvokeResponseBody};

fn project(id: &str, name: &str) -> InboxProject {
    InboxProject {
        id: id.into(),
        name: name.into(),
        root: format!("/home/u/{name}"),
    }
}

/// A channel recording what it carries (as JSON).
fn recording() -> (
    Channel<serde_json::Value>,
    Arc<Mutex<Vec<serde_json::Value>>>,
) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&seen);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            into.lock()
                .unwrap()
                .push(serde_json::from_str(&json).unwrap());
        }
        Ok(())
    });
    (channel, seen)
}

fn snapshots() -> (Channel<InboxSnapshot>, Arc<Mutex<Vec<serde_json::Value>>>) {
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

// ---- The hub ------------------------------------------------------------------------------------------------------

#[test]
fn listening_gets_the_current_snapshot_at_once_and_every_change() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "my-project")], Some("s1".into()));
    let (channel, seen) = snapshots();
    hub.listen(channel);
    hub.sync(
        vec![project("s1", "my-project"), project("s2", "site")],
        Some("s2".into()),
    );
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0]["active"], "s1");
    assert_eq!(seen[1]["active"], "s2");
    assert_eq!(seen[1]["projects"][1]["name"], "site");
    assert_eq!(seen[1]["projects"][1]["root"], "/home/u/site");
}

#[test]
fn an_active_project_that_is_not_open_counts_as_none() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], Some("gone".into()));
    assert_eq!(hub.snapshot().active, None);
}

#[test]
fn open_requests_are_numbered_and_carry_the_project_or_root() {
    let hub = InboxHub::default();
    hub.start();
    assert_eq!(hub.request_open(Some("s1".into()), None), OpenNow::Now);
    let first = hub.snapshot().request.unwrap();
    assert_eq!((first.seq, first.project_id.as_deref()), (1, Some("s1")));
    hub.request_open(None, Some("/srv/p".into()));
    let second = hub.snapshot().request.unwrap();
    assert_eq!(second.seq, 2);
    assert_eq!(second.root.as_deref(), Some("/srv/p"));
    assert_eq!(second.project_id, None);
}

#[test]
fn a_request_before_kodare_has_started_opens_the_window_at_start_once() {
    let hub = InboxHub::default();
    assert_eq!(hub.request_open(None, None), OpenNow::AtStart);
    assert!(hub.start(), "setup opens the window");
    assert!(!hub.start(), "only once");
    assert_eq!(hub.request_open(None, None), OpenNow::Now);
}

#[test]
fn without_a_request_nothing_opens_at_start() {
    assert!(!InboxHub::default().start());
}

#[test]
fn a_reloading_page_gets_nothing_until_it_listens_again() {
    let hub = InboxHub::default();
    let (channel, seen) = snapshots();
    hub.listen(channel);
    hub.page_loading();
    hub.sync(vec![project("s1", "a")], None);
    assert_eq!(seen.lock().unwrap().len(), 1, "only the snapshot at listen");
    let (again, seen_again) = snapshots();
    hub.listen(again);
    assert_eq!(seen_again.lock().unwrap()[0]["projects"][0]["id"], "s1");
}

#[test]
fn a_failing_channel_is_dropped() {
    let hub = InboxHub::default();
    hub.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    // No panic, and the next listener works.
    hub.sync(vec![], None);
    let (channel, seen) = snapshots();
    hub.listen(channel);
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[test]
fn options_reach_the_window() {
    let hub = InboxHub::default();
    hub.set_options(true, true);
    let s = hub.snapshot();
    assert!(s.always_on_top && s.reopen_at_start);
}

#[test]
fn the_title_is_kodares_not_the_projects() {
    // TASK-000053: the user wants "Kodare" in the header, not the project folder's name.
    assert_eq!(TITLE, "Decisions — Kodare");
}

// ---- Unsent answers and file links (T-M7-07) ----------------------------------------------------------------------

fn draft(project: &str, id: &str, title: &str) -> InboxDraft {
    InboxDraft {
        project_id: project.into(),
        decision_id: id.into(),
        title: title.into(),
    }
}

/// A channel for the main window's side, recording what it carries.
fn main_events() -> (Channel<InboxMainEvent>, Arc<Mutex<Vec<serde_json::Value>>>) {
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

#[test]
fn unsent_answers_reach_the_main_window_cleaned_and_only_for_open_projects() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], Some("s1".into()));
    let (channel, seen) = main_events();
    hub.listen_main(channel);
    hub.set_drafts(vec![
        draft("s1", "DEC-000003", "Pick\u{7} a\ncolour"),
        draft("s1", "not-an-id", "x"),
        draft("s1", "DEC-000000", "x"),
        draft("gone", "DEC-000004", "x"),
    ]);
    assert_eq!(hub.drafts(), [draft("s1", "DEC-000003", "Pick acolour")]);
    // The same list again sends nothing.
    hub.set_drafts(vec![draft("s1", "DEC-000003", "Pick acolour")]);
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2, "at listen, then once: {seen:?}");
    assert_eq!(
        seen[0],
        serde_json::json!({ "kind": "drafts", "drafts": [] })
    );
    assert_eq!(seen[1]["drafts"][0]["decisionId"], "DEC-000003");
    assert_eq!(seen[1]["drafts"][0]["projectId"], "s1");
    // A closed project's answers go; so do all of them when the window's page goes.
    hub.sync(vec![project("s2", "b")], None);
    assert!(hub.drafts().is_empty());
    hub.sync(vec![project("s1", "a")], None);
    hub.set_drafts(vec![draft("s1", "DEC-000003", "x")]);
    hub.page_loading();
    assert!(hub.drafts().is_empty());
}

#[test]
fn at_most_max_drafts_unsent_answers_are_kept() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], None);
    let many = (1..=MAX_DRAFTS + 50)
        .map(|n| draft("s1", &format!("DEC-{n:06}"), "x"))
        .collect();
    hub.set_drafts(many);
    assert_eq!(hub.drafts().len(), MAX_DRAFTS);
}

#[test]
fn closing_with_unsent_answers_asks_the_page_first() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], None);
    // Nothing unsent: it closes.
    assert!(hub.close_requested());
    let (channel, seen) = snapshots();
    hub.listen(channel);
    hub.set_drafts(vec![draft("s1", "DEC-000003", "x")]);
    assert!(!hub.close_requested(), "held: the page asks");
    assert_eq!(hub.snapshot().close_asked, 1);
    assert_eq!(seen.lock().unwrap().last().unwrap()["closeAsked"], 1);
    assert!(!hub.close_requested());
    assert_eq!(hub.snapshot().close_asked, 2, "each close asks again");
    // "Discard and close": none reported, then the close goes through.
    hub.set_drafts(vec![]);
    assert!(hub.close_requested());
}

#[test]
fn a_page_that_cannot_ask_does_not_keep_the_window_open() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], None);
    hub.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    hub.set_drafts(vec![draft("s1", "DEC-000003", "x")]);
    assert!(hub.close_requested());
}

#[test]
fn a_request_may_select_a_decision() {
    let hub = InboxHub::default();
    hub.start();
    hub.request_decision(Some("s1".into()), None, Some("DEC-000003".into()));
    assert_eq!(
        hub.snapshot().request.unwrap().decision_id.as_deref(),
        Some("DEC-000003")
    );
    hub.request_decision(Some("s1".into()), None, Some("../x".into()));
    assert_eq!(hub.snapshot().request.unwrap().decision_id, None);
}

#[test]
fn a_file_link_goes_to_the_main_window_only_inside_an_open_project() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], Some("s1".into()));
    // No main window listening yet: said, nothing lost silently.
    assert!(hub.open_file("s1", "src/main.rs", Some(3)).is_err());
    let (channel, seen) = main_events();
    hub.listen_main(channel);
    hub.open_file("s1", "src/main.rs", Some(3)).unwrap();
    hub.open_file("s1", "README.md", Some(0)).unwrap();
    for bad in [
        "",
        "/etc/passwd",
        "../secret",
        "src/../../x",
        "./a",
        "a//b",
        "a\\b",
        "a\nb",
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

#[test]
fn the_auto_mode_chip_opens_settings_in_the_main_window_for_an_open_project_only() {
    let hub = InboxHub::default();
    hub.sync(vec![project("s1", "a")], Some("s1".into()));
    // No main window listening yet: said.
    assert!(hub.open_settings("s1").is_err());
    let (channel, seen) = main_events();
    hub.listen_main(channel);
    hub.open_settings("s1").unwrap();
    assert!(hub.open_settings("gone").is_err());
    assert!(hub.open_settings("").is_err());
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2, "{seen:?}");
    assert_eq!(
        seen[1],
        serde_json::json!({ "kind": "openSettings", "projectId": "s1" })
    );
}

#[test]
fn project_paths_and_decision_ids_are_checked_lexically() {
    assert!(is_project_path("a/b.rs"));
    assert!(is_project_path(".kodare/settings.json"));
    assert!(!is_project_path("a/./b"));
    assert!(!is_project_path(&"a".repeat(4097)));
    assert!(is_decision_id("DEC-000001"));
    assert!(!is_decision_id("DEC-00001"));
    assert!(!is_decision_id("DEC-0000001"));
    assert!(!is_decision_id("dec-000001"));
}

// ---- The command line and its hand-over ---------------------------------------------------------------------------

fn args(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

#[test]
fn decisions_on_the_command_line_asks_for_the_inbox() {
    assert!(wants_inbox(&args(&["kodare", "--decisions"])));
    assert!(wants_inbox(&args(&["kodare", "p", "--decisions"])));
    assert!(!wants_inbox(&args(&["kodare"])));
    assert!(!wants_inbox(&args(&["kodare", "p"])));
    assert!(
        !wants_inbox(&args(&["kodare", "--", "--decisions"])),
        "after -- it is a folder"
    );
    assert!(
        !wants_inbox(&args(&["--decisions"])),
        "args[0] is the program"
    );
}

#[test]
fn the_forwarded_request_names_the_first_folder_or_the_active_project() {
    let cwd = Path::new("/home/u");
    assert_eq!(
        inbox_request(&args(&["kodare", "--decisions"]), cwd),
        Some(None)
    );
    assert_eq!(
        inbox_request(&args(&["kodare", "--decisions", "proj"]), cwd),
        Some(Some(PathBuf::from("/home/u/proj")))
    );
    assert_eq!(
        inbox_request(&args(&["kodare", "/srv/a", "--decisions", "b"]), cwd),
        Some(Some(PathBuf::from("/srv/a")))
    );
    assert_eq!(inbox_request(&args(&["kodare", "proj"]), cwd), None);
}

/// The hand-over end to end without a window: a second `kodare --decisions` while the first is still starting is
/// queued for `setup`; once started it opens at once, with the numbered request the window acts on.
#[test]
fn a_second_instance_forwards_decisions_to_the_running_kodare() {
    let hub = InboxHub::default();
    let argv = args(&["kodare", "--decisions", "proj"]);
    let request = inbox_request(&argv, Path::new("/home/u")).unwrap();
    let root = request.map(|p| p.to_string_lossy().into_owned());
    assert_eq!(hub.request_open(None, root.clone()), OpenNow::AtStart);
    assert!(hub.start());
    assert_eq!(hub.request_open(None, root), OpenNow::Now);
    let want = Path::new("/home/u").join("proj");
    assert_eq!(
        hub.snapshot().request.unwrap().root.as_deref(),
        want.to_str()
    );
}

// ---- Placement ----------------------------------------------------------------------------------------------------

fn monitor(name: &str, x: i32, y: i32, w: u32, h: u32, scale: f64) -> MonitorArea {
    MonitorArea {
        name: Some(name.into()),
        x,
        y,
        width: w,
        height: h,
        scale,
    }
}

fn saved(x: i32, y: i32, on: &str) -> InboxWindowState {
    InboxWindowState {
        width: 1000.0,
        height: 600.0,
        x: Some(x),
        y: Some(y),
        monitor: Some(on.into()),
        ..Default::default()
    }
}

#[test]
fn the_saved_position_is_kept_on_its_monitor_also_a_second_screen() {
    let left = monitor("eDP-1", 0, 0, 1920, 1080, 1.0);
    let right = monitor("DP-1", 1920, 0, 2560, 1440, 1.0);
    let s = saved(2100, 100, "DP-1");
    assert_eq!(
        placement(&s, &[left.clone(), right], Some(&left)),
        Some((2100, 100))
    );
}

#[test]
fn a_monitor_that_is_gone_falls_back_to_the_main_windows_monitor_centered() {
    let left = monitor("eDP-1", 0, 0, 1920, 1080, 1.0);
    let s = saved(2100, 100, "DP-1");
    assert_eq!(
        placement(&s, std::slice::from_ref(&left), Some(&left)),
        Some((460, 240))
    );
    // Scaled: the logical size in physical pixels.
    let hidpi = monitor("eDP-1", 0, 0, 3840, 2160, 2.0);
    assert_eq!(
        placement(&s, std::slice::from_ref(&hidpi), Some(&hidpi)),
        Some((920, 480))
    );
}

#[test]
fn a_position_off_its_monitor_falls_back() {
    let left = monitor("eDP-1", 0, 0, 1920, 1080, 1.0);
    // Named eDP-1, but its corner is beyond the right edge (the monitor got smaller).
    let s = saved(1900, 100, "eDP-1");
    assert_eq!(
        placement(&s, std::slice::from_ref(&left), Some(&left)),
        Some((460, 240))
    );
}

#[test]
fn without_a_saved_position_or_any_monitor_the_window_system_decides() {
    let none = InboxWindowState::default();
    assert_eq!(placement(&none, &[], None), None);
    let left = monitor("eDP-1", 0, 0, 1920, 1080, 1.0);
    // No saved position: centered on the main window's monitor (1100 × 720 by default).
    assert_eq!(
        placement(&none, std::slice::from_ref(&left), Some(&left)),
        Some((410, 180))
    );
}

#[test]
fn a_window_larger_than_the_monitor_starts_at_its_corner() {
    let small = monitor("eDP-1", 100, 50, 800, 500, 1.0);
    let s = saved(9999, 9999, "gone");
    assert_eq!(
        placement(&s, std::slice::from_ref(&small), Some(&small)),
        Some((100, 50))
    );
}

// ---- app.json -----------------------------------------------------------------------------------------------------

#[test]
fn the_inbox_state_is_read_with_defaults_and_kept_plausible() {
    let old: AppState = serde_json::from_str(r#"{"version":1}"#).unwrap();
    assert_eq!(old.inbox, InboxWindowState::default());
    let odd = AppState {
        inbox: InboxWindowState {
            width: f64::NAN,
            height: 10.0,
            x: Some(5),
            y: None,
            monitor: Some(String::new()),
            ..Default::default()
        },
        ..AppState::default()
    }
    .normalized();
    let d = InboxWindowState::default();
    assert_eq!((odd.inbox.width, odd.inbox.height), (d.width, d.height));
    assert_eq!((odd.inbox.x, odd.inbox.y), (None, None), "both or neither");
    assert_eq!(odd.inbox.monitor, None);
    let far = AppState {
        inbox: InboxWindowState {
            x: Some(i32::MAX),
            y: Some(0),
            ..Default::default()
        },
        ..AppState::default()
    }
    .normalized();
    assert_eq!(far.inbox.x, None);
}

#[test]
fn the_inbox_state_round_trips_in_camel_case() {
    let s = InboxWindowState {
        x: Some(-1200),
        y: Some(30),
        monitor: Some("HDMI-A-1".into()),
        always_on_top: true,
        reopen: true,
        open: true,
        ..Default::default()
    };
    let json = serde_json::to_value(&s).unwrap();
    assert_eq!(json["alwaysOnTop"], true);
    assert_eq!(serde_json::from_value::<InboxWindowState>(json).unwrap(), s);
}

// ---- One decisions channel per webview (T-M7-01's finding) --------------------------------------------------------

#[test]
fn each_webview_has_its_own_decisions_channel() {
    let listeners: Listeners<serde_json::Value> = Listeners::default();
    let (main, main_seen) = recording();
    let (inbox, inbox_seen) = recording();
    listeners.listen("main", main);
    listeners.listen("decisions", inbox);
    listeners.send(&serde_json::json!({ "n": 1 }));
    assert_eq!(main_seen.lock().unwrap().len(), 1);
    assert_eq!(
        inbox_seen.lock().unwrap().len(),
        1,
        "the second window does not take the first one's channel"
    );
    assert_eq!(listeners.labels(), ["decisions", "main"]);
}

#[test]
fn a_page_load_clears_only_that_webviews_channel() {
    let listeners: Listeners<serde_json::Value> = Listeners::default();
    let (main, main_seen) = recording();
    let (inbox, inbox_seen) = recording();
    listeners.listen("main", main);
    listeners.listen("decisions", inbox);
    listeners.page_loading("decisions");
    listeners.send(&serde_json::json!({ "n": 1 }));
    assert_eq!(
        main_seen.lock().unwrap().len(),
        1,
        "the main window still hears"
    );
    assert_eq!(inbox_seen.lock().unwrap().len(), 0);
    listeners.page_loading("main");
    assert!(listeners.labels().is_empty());
}

#[test]
fn listening_again_replaces_the_pages_channel_and_a_failing_one_is_dropped() {
    let listeners: Listeners<serde_json::Value> = Listeners::default();
    let (first, first_seen) = recording();
    let (second, second_seen) = recording();
    listeners.listen("main", first);
    listeners.listen("main", second);
    listeners.listen(
        "decisions",
        Channel::new(|_| Err(tauri::Error::WindowNotFound)),
    );
    listeners.send(&serde_json::json!({ "n": 1 }));
    assert_eq!(first_seen.lock().unwrap().len(), 0);
    assert_eq!(second_seen.lock().unwrap().len(), 1);
    assert_eq!(listeners.labels(), ["main"]);
}
