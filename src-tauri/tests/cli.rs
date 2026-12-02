//! `kodare [dir]` argument handling and delivery to the frontend (AC-M1-21, AC-M1-22).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use kodare_lib::cli::{debug_dbus_id, dirs_to_open, OpenRequests};
use tauri::ipc::{Channel, InvokeResponseBody};

fn dirs(args: &[&str], cwd: &str) -> Vec<PathBuf> {
    dirs_to_open(args.iter().copied(), Path::new(cwd))
}

#[test]
fn no_argument_opens_nothing() {
    assert!(dirs(&["kodare"], "/home/u").is_empty());
    assert!(dirs(&[], "/home/u").is_empty());
}

#[test]
fn relative_paths_resolve_against_the_invoking_cwd() {
    assert_eq!(
        dirs(&["kodare", "proj"], "/home/u"),
        [PathBuf::from("/home/u/proj")]
    );
    assert_eq!(
        dirs(&["kodare", "../x"], "/home/u/a"),
        [PathBuf::from("/home/u/a/../x")]
    );
    assert_eq!(
        dirs(&["kodare", "."], "/home/u"),
        [PathBuf::from("/home/u/.")]
    );
}

#[test]
fn absolute_paths_are_kept() {
    assert_eq!(
        dirs(&["kodare", "/srv/p"], "/home/u"),
        [PathBuf::from("/srv/p")]
    );
}

#[test]
fn options_and_empty_arguments_are_ignored_until_double_dash() {
    assert_eq!(
        dirs(&["kodare", "--verbose", "", "p"], "/c"),
        [PathBuf::from("/c/p")]
    );
    assert_eq!(
        dirs(&["kodare", "--", "-odd", "--"], "/c"),
        [PathBuf::from("/c/-odd"), PathBuf::from("/c/--")]
    );
}

#[test]
fn several_directories_are_opened_in_order() {
    assert_eq!(
        dirs(&["kodare", "a", "/b"], "/c"),
        [PathBuf::from("/c/a"), PathBuf::from("/b")]
    );
}

#[cfg(unix)]
#[test]
fn non_utf8_arguments_are_skipped_without_panicking() {
    // F-M2-Q-11: a mangled name would only fail later as a confusing "not found".
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    let args = vec![
        OsString::from("kodare"),
        OsString::from_vec(vec![b'p', 0xff]),
    ];
    let out = dirs_to_open(args, Path::new("/c"));
    assert!(out.is_empty());
}

fn recording_channel() -> (Channel<String>, Arc<Mutex<Vec<String>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            s.lock()
                .unwrap()
                .push(serde_json::from_str::<String>(&json).unwrap());
        }
        Ok(())
    });
    (channel, seen)
}

#[test]
fn directories_pushed_before_listening_are_delivered_in_order_on_listen() {
    let r = OpenRequests::default();
    r.start(&[]);
    r.push(Path::new("/a"));
    r.push(Path::new("/b"));
    let (channel, seen) = recording_channel();
    r.listen(channel);
    assert_eq!(*seen.lock().unwrap(), ["/a", "/b"]);
    r.push(Path::new("/c"));
    assert_eq!(*seen.lock().unwrap(), ["/a", "/b", "/c"]);
}

#[test]
fn a_failing_listener_keeps_directories_for_the_next_one() {
    let r = OpenRequests::default();
    r.start(&[]);
    r.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    r.push(Path::new("/a"));
    r.push(Path::new("/b"));
    let (channel, seen) = recording_channel();
    r.listen(channel);
    assert_eq!(*seen.lock().unwrap(), ["/a", "/b"]);
}

#[test]
fn a_listener_failing_during_the_drain_keeps_the_rest() {
    let r = OpenRequests::default();
    r.start(&[]);
    r.push(Path::new("/a"));
    r.push(Path::new("/b"));
    r.listen(Channel::new(|_| Err(tauri::Error::WindowNotFound)));
    let (channel, seen) = recording_channel();
    r.listen(channel);
    assert_eq!(*seen.lock().unwrap(), ["/a", "/b"]);
}

#[test]
fn first_start_folders_come_before_hand_overs_that_arrived_during_startup() {
    // F-T-M1-08-02: the plugin's D-Bus server can accept a hand-over before `setup` records the own arguments.
    let r = OpenRequests::default();
    r.push(Path::new("/second"));
    assert!(!r.started());
    r.start(&[PathBuf::from("/first")]);
    assert!(r.started());
    r.push(Path::new("/third"));
    let (channel, seen) = recording_channel();
    r.listen(channel);
    assert_eq!(*seen.lock().unwrap(), ["/first", "/second", "/third"]);
}

#[test]
fn folders_arriving_while_the_page_reloads_wait_for_the_new_page() {
    // F-T-M1-08-01: a send to the old page's channel reports success although nobody receives it.
    let r = OpenRequests::default();
    r.start(&[]);
    let (old, old_seen) = recording_channel();
    r.listen(old);
    r.page_loading();
    r.push(Path::new("/during-reload"));
    assert!(old_seen.lock().unwrap().is_empty());
    let (new, new_seen) = recording_channel();
    r.listen(new);
    assert_eq!(*new_seen.lock().unwrap(), ["/during-reload"]);
}

#[test]
fn the_single_instance_name_depends_on_the_build() {
    let id = kodare_lib::cli::dbus_id();
    if cfg!(debug_assertions) {
        assert_ne!(id, "app.kodare.Kodare");
        assert_eq!(kodare_lib::cli::legacy_dbus_id(), None);
    } else {
        assert_eq!(id, "app.kodare.Kodare");
        // TASK-000043: a release build also hands over to a running Kodare of the old identity.
        assert_eq!(kodare_lib::cli::legacy_dbus_id(), Some("se.kodare.app"));
    }
}

#[test]
fn debug_builds_accept_only_valid_dbus_names_as_override() {
    assert_eq!(debug_dbus_id(None), "app.kodare.Kodare.dev");
    assert_eq!(debug_dbus_id(Some("app.kodare.e2e_1")), "app.kodare.e2e_1");
    for bad in [
        "", "nodots", "a..b", "a.1b", "a.b-c", "a.b/c", "a.b c", ".a.b",
    ] {
        assert_eq!(debug_dbus_id(Some(bad)), "app.kodare.Kodare.dev", "{bad:?}");
    }
}

#[test]
fn version_help_and_unknown_options_are_answered_before_any_window() {
    // STAB-09.
    use kodare_lib::cli::{early_answer, HELP};
    let ask = |args: &[&str]| early_answer(args, "26.4.700");
    assert_eq!(
        ask(&["kodare", "--version"]),
        Some(("kodare 26.4.700\n".into(), 0))
    );
    assert_eq!(
        ask(&["kodare", "-V"]),
        Some(("kodare 26.4.700\n".into(), 0))
    );
    assert_eq!(ask(&["kodare", "-h"]), Some((HELP.to_owned(), 0)));
    assert_eq!(ask(&["kodare", "/p", "--help"]), Some((HELP.to_owned(), 0)));
    let (text, code) = ask(&["kodare", "--new-window", "/p"]).unwrap();
    assert_eq!(code, 2);
    assert!(text.starts_with("kodare: unknown option '--new-window'\n\nusage: kodare"));
    // Folders, the known options, and anything after `--` start Kodare.
    assert_eq!(ask(&["kodare"]), None);
    assert_eq!(ask(&["kodare", "/p", "rel"]), None);
    assert_eq!(ask(&["kodare", "--decisions", "/p"]), None);
    assert_eq!(ask(&["kodare", "--tasks"]), None);
    // T-INV-72: the rendering workaround's switch, named in the help.
    assert_eq!(ask(&["kodare", "--safe-rendering", "/p"]), None);
    assert!(HELP.contains("--safe-rendering"));
    assert_eq!(ask(&["kodare", "--", "--version", "-x"]), None);
    // A lone "-" is a folder name, not an option.
    assert_eq!(ask(&["kodare", "-"]), None);
}

#[test]
fn the_built_binary_answers_version_and_help() {
    // STAB-09, through the real entry point (the package smoke test runs the same).
    let exe = env!("CARGO_BIN_EXE_kodare");
    let run = |arg: &str| {
        std::process::Command::new(exe)
            .arg(arg)
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .output()
            .unwrap()
    };
    let v = run("--version");
    assert!(v.status.success());
    assert!(String::from_utf8_lossy(&v.stdout).starts_with("kodare "));
    let h = run("--help");
    assert!(h.status.success());
    assert!(String::from_utf8_lossy(&h.stdout).contains("usage: kodare"));
    let bad = run("--bogus");
    assert_eq!(bad.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&bad.stderr).contains("unknown option '--bogus'"));
}
