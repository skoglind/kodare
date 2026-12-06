//! T-M1-03 — `app.json` (AC-M1-18 backend part).

use std::fs;

use std::path::Path;

use kodare_lib::app_state::{
    AppSession, AppState, AppStateLoaded, AppStateStore, WindowState, MAX_RECENT,
};
use kodare_lib::error::AppError;
use kodare_lib::window::next_geometry;

mod support;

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
        },
        // The Tasks window (T-TASK-e).
        "tasksWindow": {
            "width": 1400.0, "height": 800.0, "x": 1920, "y": 40, "monitor": "DP-2",
            "maximized": true, "open": false, "reopen": true, "alwaysOnTop": false
        },
        // The Documents window (TASK-000090).
        "documentsWindow": {
            "width": 1000.0, "height": 700.0, "x": 0, "y": 0, "monitor": "DP-1",
            "maximized": false, "open": true, "reopen": false, "alwaysOnTop": true
        },
        // The Documents window's terminal pane (TASK-000100).
        "documentsTerminal": { "visible": true, "split": 0.25 },
        // The setup guide was finished or skipped (TASK-000087).
        "guideSeen": true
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
#[cfg(unix)] // a read-only folder by its mode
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
    kodare_core::platform::os::set_mode(dir.path(), 0o555).unwrap();
    let loaded = store.load(Some(dir.path()));
    kodare_core::platform::os::set_mode(dir.path(), 0o755).unwrap();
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
#[cfg(unix)] // a read-only folder by its mode
fn a_session_saved_before_any_load_still_respects_an_unpreservable_file() {
    // The store loads (and checks the file) on demand, so a save can never skip the REQ-PER-08 protection.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, "{ corrupt").unwrap();
    kodare_core::platform::os::set_mode(dir.path(), 0o555).unwrap();
    let store = AppStateStore::default();
    let result = store.save_session(dir.path(), session(AppState::default()));
    kodare_core::platform::os::set_mode(dir.path(), 0o755).unwrap();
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

fn monitor(width: u32, height: u32, scale: f64) -> kodare_lib::inbox::MonitorArea {
    kodare_lib::inbox::MonitorArea {
        name: Some("eDP-1".into()),
        x: 0,
        y: 0,
        width,
        height,
        scale,
    }
}

fn geometry(width: f64, height: f64, maximize: bool) -> kodare_lib::window::FirstGeometry {
    kodare_lib::window::FirstGeometry {
        width,
        height,
        maximize,
    }
}

// T-INV-57 (UX-20), TASK-000126: a size saved on a large monitor that does not fit the one the window opens on opens
// maximized (the window system gives it the work area), with a normal size that fits.
#[test]
fn restored_size_that_does_not_fit_opens_maximized() {
    use kodare_lib::window::{first_geometry, FRAME_ALLOWANCE};
    let saved = WindowState {
        width: 2400.0,
        height: 1300.0,
        maximized: false,
        fullscreen: false,
    };
    assert_eq!(FRAME_ALLOWANCE, (32.0, 96.0));
    // 2880×1720 physical at 2× is 1440×860 logical: maximized, normal size with room for the frame and a panel.
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2880, 1720, 2.0))),
        geometry(1408.0, 764.0, true)
    );
    // At 1× it fits as saved (a saved size needs no room to spare: the user chose it there).
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2880, 1720, 1.0))),
        geometry(2400.0, 1300.0, false)
    );
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2400, 1300, 1.0))),
        geometry(2400.0, 1300.0, false)
    );
    // One dimension too large is enough; the other keeps its size when it fits with the room.
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2880, 1290, 1.0))),
        geometry(2400.0, 1194.0, true)
    );
    // A fractional scale rounds down to whole logical pixels.
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2880, 1720, 1.5))),
        geometry(1888.0, 1050.0, true)
    );
    // Saved maximized: stays maximized, fitting or not.
    let maximized = WindowState {
        maximized: true,
        ..saved.clone()
    };
    assert_eq!(
        first_geometry(&maximized, Some(&monitor(2880, 1720, 1.0))),
        geometry(2400.0, 1300.0, true)
    );
    // Unknown monitor, or a nonsense scale: as saved.
    assert_eq!(
        first_geometry(&saved, None),
        geometry(2400.0, 1300.0, false)
    );
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2880, 1720, 0.0))),
        geometry(2400.0, 1300.0, false)
    );
    assert_eq!(
        first_geometry(&saved, Some(&monitor(2880, 1720, f64::NAN))),
        geometry(2400.0, 1300.0, false)
    );
    // A work area smaller than the minimum is not trusted.
    assert_eq!(
        first_geometry(&saved, Some(&monitor(100, 100, 1.0))),
        geometry(2400.0, 1300.0, false)
    );
    // A tiny but trusted area: the normal size never below WINDOW_MIN.
    assert_eq!(
        first_geometry(&saved, Some(&monitor(220, 220, 1.0))),
        geometry(200.0, 200.0, true)
    );
}

// TASK-000126: the first start (the default 1400×900) on a small screen opens maximized: KWin neither fits nor moves a
// window larger than the work area, and GTK on Wayland reports the whole monitor as the work area, so the default size
// must fit with room for the title bar and a panel.
#[test]
fn the_default_size_opens_maximized_unless_it_fits_with_room_to_spare() {
    use kodare_lib::window::first_geometry;
    let first = WindowState::default();
    assert_eq!((first.width, first.height), (1400.0, 900.0));
    // The openSUSE Plasma VM's 1280×800 (TASK-000126).
    assert_eq!(
        first_geometry(&first, Some(&monitor(1280, 800, 1.0))),
        geometry(1248.0, 704.0, true)
    );
    // A 1366×768 laptop, a 1440×900 one (900 high: no room for the frame), a 2560×1600 one at 2×.
    assert_eq!(
        first_geometry(&first, Some(&monitor(1366, 768, 1.0))),
        geometry(1334.0, 672.0, true)
    );
    assert_eq!(
        first_geometry(&first, Some(&monitor(1440, 900, 1.0))),
        geometry(1400.0, 804.0, true)
    );
    assert_eq!(
        first_geometry(&first, Some(&monitor(2560, 1600, 2.0))),
        geometry(1248.0, 704.0, true)
    );
    // Fits with the room: as before (the E2E display is 1600×1000; a 1920×1080 or 1680×1050 screen).
    for (w, h) in [(1600, 1000), (1920, 1080), (1680, 1050), (3840, 2160)] {
        assert_eq!(
            first_geometry(&first, Some(&monitor(w, h, 1.0))),
            geometry(1400.0, 900.0, false),
            "{w}×{h}"
        );
    }
    // No monitor known: the default as it is.
    assert_eq!(first_geometry(&first, None), geometry(1400.0, 900.0, false));
}

// T-INV-57 (UX-07): the home folder for the terminal header's `~`, as HOME names it and canonical.
#[test]
fn home_folders_lists_home_and_its_canonical_path() {
    use kodare_lib::app_state::home_folders;
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("var-home").join("u");
    fs::create_dir_all(&real).unwrap();
    let link = dir.path().join("home");
    kodare_core::platform::os::symlink(dir.path().join("var-home"), &link).unwrap();
    let canonical = kodare_core::platform::os::canonicalize(&real).unwrap();
    let via_link = link.join("u");
    assert_eq!(
        home_folders(Some(&via_link)),
        vec![
            via_link.to_str().unwrap().to_owned(),
            canonical.to_str().unwrap().to_owned()
        ]
    );
    // Already canonical (and a trailing slash dropped): once.
    let with_slash = format!("{}/", canonical.display());
    assert_eq!(
        home_folders(Some(Path::new(&with_slash))),
        vec![canonical.to_str().unwrap().to_owned()]
    );
    // A missing home is still named as given.
    let missing = support::abs("/nonexistent/kodare-home");
    assert_eq!(
        home_folders(Some(&missing)),
        vec![missing.to_str().unwrap().to_owned()]
    );
    // None, relative or `/`: nothing (every path would become `~`).
    assert!(home_folders(None).is_empty());
    assert!(home_folders(Some(Path::new("relative/home"))).is_empty());
    assert!(home_folders(Some(Path::new("/"))).is_empty());
}

// T-INV-57 (UX-03): the recent folders and whether each still exists; only the backend's own list is checked.
#[test]
fn recent_projects_report_missing_folders() {
    use kodare_lib::app_state::{recent_status, RecentProject};
    let dir = tempfile::tempdir().unwrap();
    let here = dir.path().join("here");
    fs::create_dir(&here).unwrap();
    let file = dir.path().join("file");
    fs::write(&file, "").unwrap();
    let gone = dir.path().join("gone");
    let roots: Vec<String> = [&here, &gone, &file]
        .iter()
        .map(|p| p.to_str().unwrap().to_owned())
        .chain(["relative".to_owned()])
        .collect();
    let status = |root: &str, exists: bool| RecentProject {
        root: root.into(),
        exists,
    };
    assert_eq!(
        recent_status(&roots),
        vec![
            status(&roots[0], true),
            status(&roots[1], false),
            status(&roots[2], false),
            status("relative", false),
        ]
    );
    // At most MAX_RECENT are checked.
    let many = vec![roots[0].clone(); MAX_RECENT + 5];
    assert_eq!(recent_status(&many).len(), MAX_RECENT);

    // The store answers with the list the frontend saved last (none before the load).
    let config = tempfile::tempdir().unwrap();
    let store = AppStateStore::default();
    assert!(store.recent().is_empty());
    store.load(Some(config.path()));
    store
        .save_session(
            config.path(),
            AppSession {
                projects: vec![],
                active: None,
                recent: vec![roots[1].clone(), roots[0].clone()],
            },
        )
        .unwrap();
    assert_eq!(store.recent(), vec![roots[1].clone(), roots[0].clone()]);
}

/// TASK-000087: the setup guide is offered by itself only at a first start.
#[test]
fn the_setup_guide_is_offered_only_at_a_first_start() {
    use kodare_lib::app_state::offers_guide;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    // No app.json and no settings.json: a first start.
    let store = AppStateStore::default();
    assert!(!store.guide_seen(Some(dir.path())));
    assert!(offers_guide(false, Some(dir.path())));
    // Finished or skipped: written, and not offered again.
    store.set_guide_seen(dir.path()).unwrap();
    assert_eq!(read_json(&path)["guideSeen"], true);
    assert!(AppStateStore::default().guide_seen(Some(dir.path())));
    // An app.json of an earlier Kodare (no field): set up before, not asked.
    fs::write(&path, r#"{"version":1,"projects":[],"recent":[]}"#).unwrap();
    assert!(AppStateStore::default().guide_seen(Some(dir.path())));
    // A global settings file without app.json: set up some other way, not asked; nor without a config folder.
    fs::write(dir.path().join("settings.json"), "{}").unwrap();
    assert!(!offers_guide(false, Some(dir.path())));
    assert!(!offers_guide(false, None));
}
