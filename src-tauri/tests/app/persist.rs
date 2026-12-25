use kodare_core::platform::os::symlink;
use std::fs;
use std::path::Path;

#[cfg(unix)]
use crate::support;

use kodare_lib::persist::{
    atomic_write, load_app_state, read_json_file, save_versioned, save_versioned_private, Source,
    Versioned,
};
#[cfg(unix)]
use kodare_lib::persist::{atomic_write_owner_only, load_user_json};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Doc {
    version: u32,
    #[serde(default)]
    name: String,
}
impl Default for Doc {
    fn default() -> Self {
        Doc {
            version: 1,
            name: String::new(),
        }
    }
}
impl Versioned for Doc {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

fn corrupt_files(dir: &Path) -> Vec<String> {
    names(dir)
        .into_iter()
        .filter(|n| n.starts_with("d.json.corrupt-"))
        .collect()
}

#[test]
fn atomic_write_never_exposes_partial_content() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    let a = vec![b'a'; 256 * 1024];
    let b = vec![b'b'; 256 * 1024];
    atomic_write(&path, &a).unwrap();
    let reader_path = path.clone();
    let (a2, b2) = (a.clone(), b.clone());
    let reader = std::thread::spawn(move || {
        for _ in 0..2000 {
            let got = fs::read(&reader_path).unwrap();
            assert!(
                got == a2 || got == b2,
                "observed partial file of {} bytes",
                got.len()
            );
        }
    });
    for i in 0..200 {
        atomic_write(&path, if i % 2 == 0 { &b } else { &a }).unwrap();
    }
    reader.join().unwrap();
}

#[cfg(unix)]
#[test]
fn owner_only_write_is_0600_also_over_a_looser_file_and_leaves_no_temp() {
    let dir = tempfile::tempdir().unwrap();
    let mode = |p: &Path| kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777;
    let f = dir.path().join("marker.json");
    atomic_write_owner_only(&f, b"1").unwrap();
    assert_eq!(mode(&f), 0o600);
    kodare_core::platform::os::set_mode(&f, 0o644).unwrap();
    atomic_write_owner_only(&f, b"2").unwrap();
    assert_eq!(mode(&f), 0o600);
    assert_eq!(fs::read(&f).unwrap(), b"2");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn atomic_write_replaces_a_symlink_instead_of_writing_through_it() {
    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside.txt");
    fs::write(&outside, "untouched").unwrap();
    let link = dir.path().join("state.json");
    symlink(&outside, &link).unwrap();
    atomic_write(&link, b"new").unwrap();
    assert_eq!(fs::read_to_string(&outside).unwrap(), "untouched");
    assert!(!fs::symlink_metadata(&link)
        .unwrap()
        .file_type()
        .is_symlink());
}

#[test]
fn unusable_files_are_preserved_and_defaults_used_with_notice() {
    let cases: &[(&str, &str)] = &[
        ("{ not json", "not valid JSON"),
        (r#"{"name":"x"}"#, "no version"),
        // An older version without a migration; a newer one is kept in place (below).
        (r#"{"version":0,"name":"x"}"#, "unsupported version 0"),
        (r#"{"version":1,"name":42}"#, "does not match"),
    ];
    for (content, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        fs::write(&path, content).unwrap();
        let loaded = load_app_state::<Doc>(&path, Source::Config);
        assert_eq!(loaded.value, Doc::default());
        assert!(loaded.writable);
        let notice = loaded.notice.unwrap();
        assert!(notice.contains(expected), "{content}: {notice}");
        assert!(!path.exists());
        let kept = corrupt_files(dir.path());
        assert_eq!(kept.len(), 1);
        assert_eq!(
            fs::read_to_string(dir.path().join(&kept[0])).unwrap(),
            *content
        );
    }
}
#[test]
#[cfg(unix)] // unreadable by its mode
fn unreadable_file_stays_in_place_and_is_not_writable() {
    if !support::need_not_root() {
        return;
    }
    // A transient read error (permissions, EIO, EMFILE) is not corruption: nothing is moved aside.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":1,"name":"precious"}"#).unwrap();
    kodare_core::platform::os::set_mode(&path, 0o000).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    kodare_core::platform::os::set_mode(&path, 0o600).unwrap();
    assert!(loaded
        .notice
        .as_deref()
        .unwrap()
        .contains("could not be read"));
    assert!(!loaded.writable);
    assert_eq!(names(dir.path()), vec!["d.json"], "nothing moved aside");
    assert!(fs::read_to_string(&path).unwrap().contains("precious"));
}

#[cfg(unix)] // a FIFO (Windows has none in its file system)
#[test]
fn reads_refuse_fifos_without_blocking() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("project.json");
    kodare_testkit::fifo(&path);
    // Would block forever if opened for reading without O_NONBLOCK.
    let err = read_json_file(&path, Source::Project).unwrap_err();
    assert!(err.to_string().contains("not a regular file"), "{err}");
    let loaded = load_user_json::<serde_json::Value>(&path, Source::Config);
    assert!(loaded.notice.unwrap().contains("not a regular file"));
}

#[test]
fn project_reads_do_not_follow_symlinks_but_config_reads_do() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("real.json");
    fs::write(&target, r#"{"version":1,"name":"x"}"#).unwrap();
    let link = dir.path().join("link.json");
    symlink(&target, &link).unwrap();
    assert!(read_json_file(&link, Source::Config).is_ok());
    let err = read_json_file(&link, Source::Project).unwrap_err();
    assert!(err.to_string().contains("symbolic link"), "{err}");

    // The link, not its target, is moved aside.
    let loaded = load_app_state::<Doc>(&link, Source::Project);
    assert_eq!(loaded.value, Doc::default());
    assert!(loaded.writable);
    assert!(!link.exists() && fs::symlink_metadata(&link).is_err());
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        r#"{"version":1,"name":"x"}"#
    );
}

#[test]
fn a_newer_file_is_kept_in_place_and_never_overwritten() {
    for content in [
        r#"{"version":2,"name":"x"}"#,
        r#"{"version":2,"name":{"changed":"schema"}}"#,
        r#"{"version":99}"#,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        fs::write(&path, content).unwrap();
        let loaded = load_app_state::<Doc>(&path, Source::Config);
        // Not READ_NEWER.
        assert_eq!(loaded.value, Doc::default());
        assert!(!loaded.writable, "{content}");
        let notice = loaded.notice.unwrap();
        assert!(notice.contains("newer Kodare"), "{content}: {notice}");
        assert!(notice.contains("kept"), "{content}: {notice}");
        assert!(loaded.salvage.is_some());
        // Also of a current value, by a caller that did not look.
        for save in [save_versioned::<Doc>, save_versioned_private::<Doc>] {
            let err = save(&path, &Doc::default()).unwrap_err();
            assert!(err.to_string().contains("newer Kodare"), "{err}");
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        assert_eq!(names(dir.path()), vec!["d.json"], "nothing moved aside");
    }
}
