//! The app identity `app.kodare.Kodare` (TASK-000043): one id in the Tauri config, the desktop entries and the code;
//! the move of the old WebKit data folder; the notification's desktop entry.

use std::ffi::OsStr;
use std::path::Path;

use kodare_lib::identity::{
    desktop_entry, move_web_data, plan_data_move, DataMove, APP_ID, LEGACY_APP_ID,
};

fn manifest_file(rel: &str) -> String {
    std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(rel)).unwrap()
}

#[test]
fn the_tauri_identifier_is_the_app_id() {
    let conf: serde_json::Value = serde_json::from_str(&manifest_file("tauri.conf.json")).unwrap();
    assert_eq!(conf["identifier"], APP_ID);
    assert_eq!(APP_ID, "app.kodare.Kodare");
}

#[test]
fn every_desktop_entry_matches_the_windows_app_id() {
    // GNOME and KDE find the entry of a window by its app id: the RPM's and the .deb's entry is named after it
    // (TASK-000125, build/release.sh), and every entry names the id as StartupWMClass — the AppImage's is still
    // Kodare.desktop (the bundler's name), and the snap's is made from the Flatpak's.
    for entry in [
        "desktop/kodare.desktop",
        "../flatpak/app.kodare.Kodare.desktop",
    ] {
        let text = manifest_file(entry);
        assert!(
            text.lines()
                .any(|l| l == format!("StartupWMClass={APP_ID}")),
            "{entry}"
        );
    }
    let local = manifest_file("../build/install-local.sh");
    assert!(local.contains(&format!("StartupWMClass={APP_ID}")));
    // The Flatpak owns names under its own id without --own-name: the old name is gone from the manifest.
    assert!(!manifest_file("../flatpak/app.kodare.Kodare.yml").contains(LEGACY_APP_ID));
}

#[test]
fn the_old_data_folder_moves_only_when_it_alone_exists_and_is_not_in_use() {
    let unused = || false;
    assert_eq!(
        plan_data_move(false, false, unused),
        DataMove::NothingToMove
    );
    assert_eq!(plan_data_move(false, true, unused), DataMove::NothingToMove);
    assert_eq!(plan_data_move(true, true, unused), DataMove::NewExists);
    assert_eq!(plan_data_move(true, false, || true), DataMove::OldInUse);
    assert_eq!(plan_data_move(true, false, unused), DataMove::Move);
    // Whether an old Kodare runs (D-Bus calls) is asked only when a move is otherwise due.
    assert_eq!(
        plan_data_move(true, true, || panic!("asked")),
        DataMove::NewExists
    );
    assert_eq!(
        plan_data_move(false, false, || panic!("asked")),
        DataMove::NothingToMove
    );
}

#[test]
fn the_old_data_folder_is_renamed_with_its_contents() {
    let t = tempfile::tempdir().unwrap();
    let old = t.path().join(LEGACY_APP_ID);
    let new = t.path().join(APP_ID);
    std::fs::create_dir_all(old.join("storage")).unwrap();
    std::fs::write(old.join("storage/salt"), "salt").unwrap();

    let done = move_web_data(&new, || false).unwrap().unwrap();
    assert!(done.contains("moved"), "{done}");
    assert!(!old.exists());
    assert_eq!(
        std::fs::read_to_string(new.join("storage/salt")).unwrap(),
        "salt"
    );
    // The next start: nothing to say.
    assert_eq!(move_web_data(&new, || false), None);
}

#[test]
fn existing_new_data_is_never_overwritten() {
    let t = tempfile::tempdir().unwrap();
    let old = t.path().join(LEGACY_APP_ID);
    let new = t.path().join(APP_ID);
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("a"), "old").unwrap();
    std::fs::create_dir_all(&new).unwrap();
    std::fs::write(new.join("a"), "new").unwrap();
    assert_eq!(move_web_data(&new, || false), None);
    assert_eq!(std::fs::read_to_string(new.join("a")).unwrap(), "new");
    assert_eq!(std::fs::read_to_string(old.join("a")).unwrap(), "old");

    // A dangling link in the new folder's place counts as there too.
    let t = tempfile::tempdir().unwrap();
    let old = t.path().join(LEGACY_APP_ID);
    let new = t.path().join(APP_ID);
    std::fs::create_dir_all(&old).unwrap();
    kodare_core::platform::os::symlink(t.path().join("nowhere"), &new).unwrap();
    assert_eq!(move_web_data(&new, || false), None);
    assert!(old.is_dir());
}

#[test]
fn data_in_use_by_an_old_kodare_stays_where_it_is() {
    let t = tempfile::tempdir().unwrap();
    let old = t.path().join(LEGACY_APP_ID);
    let new = t.path().join(APP_ID);
    std::fs::create_dir_all(&old).unwrap();
    let why = move_web_data(&new, || true).unwrap().unwrap_err();
    assert!(why.contains("in use"), "{why}");
    assert!(old.is_dir());
    assert!(!new.exists());
    // Nothing old: nothing to say, and nobody is asked.
    let t = tempfile::tempdir().unwrap();
    assert_eq!(
        move_web_data(&t.path().join(APP_ID), || panic!("asked")),
        None
    );
}

#[test]
fn a_notification_names_the_desktop_entry_kodare_was_started_from() {
    let launched = |p: &str| desktop_entry(Some(OsStr::new(p)), None);
    assert_eq!(launched("/usr/share/applications/Kodare.desktop"), "Kodare");
    assert_eq!(
        launched("/home/u/.local/share/applications/kodare.desktop"),
        "kodare"
    );
    assert_eq!(
        desktop_entry(
            Some(OsStr::new("/a/app.kodare.Kodare.desktop")),
            Some("app.kodare.Kodare")
        ),
        "app.kodare.Kodare"
    );
    // The Flatpak without a launcher's word; the packages' entry otherwise (named after the app id, TASK-000125).
    assert_eq!(
        desktop_entry(None, Some("app.kodare.Kodare")),
        "app.kodare.Kodare"
    );
    assert_eq!(desktop_entry(None, None), "app.kodare.Kodare");
    // Not a desktop file, or empty: the fallback.
    assert_eq!(launched("/usr/bin/kodare"), "app.kodare.Kodare");
    assert_eq!(launched(".desktop"), "app.kodare.Kodare");
    assert_eq!(desktop_entry(None, Some("")), "app.kodare.Kodare");
}
