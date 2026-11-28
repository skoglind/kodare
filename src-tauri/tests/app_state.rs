//! T-M1-03 — `app.json` (AC-M1-18 backend part).

use std::fs;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use kodare_lib::app_state::{
    AppSession, AppState, AppStateLoaded, AppStateStore, WindowState, MAX_RECENT,
};
use kodare_lib::error::AppError;
use kodare_lib::window::next_geometry;

// `path` is always `<config dir>/app.json`.
fn load(path: &Path) -> AppStateLoaded {
    AppStateStore::default().load(path.parent())
}

fn session(state: AppState) -> AppSession {
    AppSession {
        projects: state.projects,
        active: state.active,
        recent: state.recent,
    }
}

/// Saves `state` the way the app does: window geometry tracked by the backend, the rest from the frontend.
fn save(path: &Path, state: AppState) -> Result<(), AppError> {
    let dir = path.parent().unwrap();
    let store = AppStateStore::default();
    store.load(Some(dir));
    store.set_window(state.window.clone());
    store.save_session(dir, session(state))
}

fn read_json(path: &Path) -> serde_json::Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[test]
fn missing_file_yields_defaults_without_notice() {
    let dir = tempfile::tempdir().unwrap();
    let loaded = load(&dir.path().join("app.json"));
    assert_eq!(loaded.state, AppState::default());
    assert!(loaded.notices.is_empty());
}

#[test]
fn every_field_round_trips_in_the_documented_format() {
    // AC-M1-18: roots in tab order, active tab, window size/maximized/fullscreen, recent roots.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    let doc = serde_json::json!({
        "version": 1,
        "projects": ["/home/u/b", "/home/u/a", "/home/u/c"],
        "active": 2,
        "window": { "width": 1280.0, "height": 720.0, "maximized": true, "fullscreen": false },
        "recent": ["/home/u/c", "/home/u/a"],
        "inbox": {
            "width": 900.0, "height": 640.0, "x": -1280, "y": 0, "monitor": "HDMI-A-1",
            "maximized": false, "open": true, "reopen": true, "alwaysOnTop": true
        }
    });
    fs::write(&path, doc.to_string()).unwrap();

    let loaded = load(&path);
    assert!(loaded.notices.is_empty());
    let s = &loaded.state;
    assert_eq!(s.projects, vec!["/home/u/b", "/home/u/a", "/home/u/c"]);
    assert_eq!(s.active, Some(2));
    assert_eq!(
        s.window,
        WindowState {
            width: 1280.0,
            height: 720.0,
            maximized: true,
            fullscreen: false
        }
    );
    assert_eq!(s.recent, vec!["/home/u/c", "/home/u/a"]);

    save(&path, loaded.state).unwrap();
    let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(written, doc);
}

#[test]
fn unknown_fields_are_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(
        &path,
        r#"{"version":1,"projects":["/x"],"active":0,"later":42}"#,
    )
    .unwrap();
    let loaded = load(&path);
    assert!(loaded.notices.is_empty());
    assert_eq!(loaded.state.projects, vec!["/x"]);
}

#[test]
fn recent_list_is_capped_at_ten_on_save_and_load() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    let twelve: Vec<String> = (0..12).map(|i| format!("/p{i}")).collect();
    let state = AppState {
        recent: twelve.clone(),
        ..AppState::default()
    };
    save(&path, state).unwrap();
    let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(written["recent"].as_array().unwrap().len(), 10);
    assert_eq!(written["recent"][9], "/p9");

    fs::write(
        &path,
        serde_json::json!({ "version": 1, "recent": twelve }).to_string(),
    )
    .unwrap();
    assert_eq!(load(&path).state.recent.len(), MAX_RECENT);
}

#[test]
fn active_index_outside_the_project_list_is_dropped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, r#"{"version":1,"projects":["/a"],"active":1}"#).unwrap();
    assert_eq!(load(&path).state.active, None);
}

#[test]
fn corrupt_file_is_preserved_and_defaults_used_with_notice() {
    // REQ-PER-08
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, "{ nope").unwrap();
    let loaded = load(&path);
    assert_eq!(loaded.state, AppState::default());
    assert_eq!(loaded.notices.len(), 1);
    assert!(loaded.notices[0].contains("app.json"));
    let kept = fs::read_dir(dir.path())
        .unwrap()
        .filter(|e| {
            e.as_ref()
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("app.json.corrupt-")
        })
        .count();
    assert_eq!(kept, 1);
}

#[test]
fn duplicates_are_removed_and_active_follows_its_root() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(
        &path,
        r#"{"version":1,"projects":["/a","/b","/a","/c"],"active":3,"recent":["/x","/y","/x"]}"#,
    )
    .unwrap();
    let s = load(&path).state;
    assert_eq!(s.projects, vec!["/a", "/b", "/c"]);
    assert_eq!(s.active, Some(2)); // still "/c"
    assert_eq!(s.recent, vec!["/x", "/y"]);
}

#[test]
fn implausible_window_sizes_fall_back_per_dimension() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    let defaults = WindowState::default();
    for (w, h, want_w, want_h) in [
        (0.0, 700.0, defaults.width, 700.0),
        (-5.0, 1e300, defaults.width, defaults.height),
        (1024.0, 199.0, 1024.0, defaults.height),
        (200.0, 32768.0, 200.0, 32768.0),
    ] {
        fs::write(
            &path,
            serde_json::json!({ "version": 1, "window": { "width": w, "height": h } }).to_string(),
        )
        .unwrap();
        let win = load(&path).state.window;
        assert_eq!((win.width, win.height), (want_w, want_h), "{w}x{h}");
    }
}

#[test]
fn no_config_directory_gives_defaults_with_a_notice() {
    let loaded = AppStateStore::default().load(None);
    assert_eq!(loaded.state, AppState::default());
    assert_eq!(loaded.notices.len(), 1);
}

#[test]
fn a_file_that_could_not_be_preserved_is_never_overwritten_later() {
    // REQ-PER-08, review F-T-M1-03-02: the rename fails while the directory is read-only; a save after the
    // directory becomes writable again must still be refused.
    // SAFETY: geteuid has no preconditions.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, "{ corrupt").unwrap();
    let store = AppStateStore::default();
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o555)).unwrap();
    let loaded = store.load(Some(dir.path()));
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(loaded.notices[0].contains("will not be overwritten"));
    assert!(matches!(
        store.save_session(dir.path(), session(AppState::default())),
        Err(AppError::NotWritable(_))
    ));
    assert!(matches!(
        store.save(dir.path()),
        Err(AppError::NotWritable(_))
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ corrupt");
}

#[test]
fn the_file_is_read_once_and_notices_are_handed_out_once() {
    // T-M1-07: setup reads app.json before showing the window; the frontend's later load gets the same state and
    // the load notices (exactly once), even though the corrupt file has been moved aside in between.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, "{ corrupt").unwrap();
    let store = AppStateStore::default();
    let first = store.load(Some(dir.path()));
    assert_eq!(first.notices.len(), 1);
    fs::write(
        &path,
        r#"{"version":1,"projects":["/elsewhere"],"active":0}"#,
    )
    .unwrap();
    let second = store.load(Some(dir.path()));
    assert_eq!(second.state, first.state);
    assert!(second.notices.is_empty());
}

#[test]
fn a_session_save_keeps_the_tracked_window_and_later_loads_return_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(
        &path,
        r#"{"version":1,"projects":["/a"],"active":0,"window":{"width":1000,"height":700},"recent":["/a"]}"#,
    )
    .unwrap();
    let store = AppStateStore::default();
    store.load(Some(dir.path()));
    let window = WindowState {
        width: 1500.0,
        height: 950.0,
        maximized: true,
        fullscreen: false,
    };
    store.set_window(window.clone());
    store
        .save_session(
            dir.path(),
            AppSession {
                projects: vec!["/b".into(), "/a".into()],
                active: Some(1),
                recent: vec!["/b".into(), "/a".into()],
            },
        )
        .unwrap();
    let written = read_json(&path);
    assert_eq!(written["projects"], serde_json::json!(["/b", "/a"]));
    assert_eq!(written["active"], 1);
    assert_eq!(written["window"]["width"], 1500.0);
    assert_eq!(written["window"]["maximized"], true);
    let again = store.load(Some(dir.path())).state;
    assert_eq!(again.projects, vec!["/b", "/a"]);
    assert_eq!(again.window, window);
}

#[test]
fn an_exit_save_writes_the_window_geometry_with_the_last_session() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    let store = AppStateStore::default();
    store.load(Some(dir.path()));
    store
        .save_session(
            dir.path(),
            AppSession {
                projects: vec!["/a".into()],
                active: Some(0),
                recent: vec![],
            },
        )
        .unwrap();
    store.set_window(WindowState {
        fullscreen: true,
        ..WindowState::default()
    });
    store.save(dir.path()).unwrap();
    let written = read_json(&path);
    assert_eq!(written["projects"], serde_json::json!(["/a"]));
    assert_eq!(written["window"]["fullscreen"], true);
}

#[test]
fn a_session_saved_before_any_load_still_respects_an_unpreservable_file() {
    // The store loads (and checks the file) on demand, so a save can never skip the REQ-PER-08 protection.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, "{ corrupt").unwrap();
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o555)).unwrap();
    let store = AppStateStore::default();
    let result = store.save_session(dir.path(), session(AppState::default()));
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(result, Err(AppError::NotWritable(_))));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ corrupt");
}

#[test]
fn window_geometry_before_load_is_ignored() {
    let store = AppStateStore::default();
    store.set_window(WindowState::default());
    assert_eq!(store.window(), None);
}

#[test]
fn the_normal_size_is_recorded_only_while_neither_maximized_nor_fullscreen() {
    let normal = WindowState {
        width: 1200.0,
        height: 800.0,
        maximized: false,
        fullscreen: false,
    };
    let resized = next_geometry(&normal, false, false, Some((1300.0, 850.0)));
    assert_eq!((resized.width, resized.height), (1300.0, 850.0));

    let maximized = next_geometry(&resized, true, false, Some((2560.0, 1400.0)));
    assert!(maximized.maximized);
    assert_eq!((maximized.width, maximized.height), (1300.0, 850.0));

    let fullscreen = next_geometry(&maximized, true, true, Some((2560.0, 1600.0)));
    assert!(fullscreen.fullscreen);
    assert_eq!((fullscreen.width, fullscreen.height), (1300.0, 850.0));

    let restored = next_geometry(&fullscreen, false, false, Some((1300.0, 850.0)));
    assert!(!restored.maximized && !restored.fullscreen);

    let unknown_size = next_geometry(&normal, false, false, None);
    assert_eq!(unknown_size, normal);
}
