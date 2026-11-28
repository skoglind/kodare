//! T-M1-01 — AC-M1-14 (atomic write), AC-M1-16 / REQ-PER-08 (corrupt or unreadable files are preserved,
//! defaults used, never silently overwritten), AC-M1-19 groundwork (user files are never renamed).

use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::Path;

use kodare_lib::persist::{
    atomic_write, load_app_state, load_user_json, read_json_file, save_versioned, Source,
    Versioned, MAX_JSON_BYTES,
};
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

// ---- atomic_write (AC-M1-14) ----

#[test]
fn atomic_write_replaces_content_and_leaves_no_temp_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    atomic_write(&path, b"first").unwrap();
    atomic_write(&path, b"second").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"second");
    assert_eq!(names(dir.path()), vec!["state.json"]);
}

#[test]
fn atomic_write_never_exposes_partial_content() {
    // Readers racing a writer must only ever observe a complete old or complete new file.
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

#[test]
fn failed_write_leaves_target_and_directory_clean() {
    let dir = tempfile::tempdir().unwrap();
    // Rename onto a non-empty directory fails after the temp file was written.
    let target = dir.path().join("state.json");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("keep"), "x").unwrap();
    let err = atomic_write(&target, b"new").unwrap_err();
    assert!(
        err.to_string().contains("state.json"),
        "error names the path: {err}"
    );
    assert_eq!(names(dir.path()), vec!["state.json"]);
    assert!(atomic_write(&dir.path().join("missing/state.json"), b"x").is_err());
}

#[test]
fn atomic_write_preserves_permission_bits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("secret.json");
    fs::write(&path, "old").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    atomic_write(&path, b"new").unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[test]
fn atomic_write_replaces_a_symlink_instead_of_writing_through_it() {
    // Documented behaviour: writes never follow a symlink at the target path.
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

// ---- app state: load_app_state / save_versioned (AC-M1-16, REQ-PER-08) ----

#[test]
fn missing_file_gives_defaults_without_notice() {
    let dir = tempfile::tempdir().unwrap();
    let loaded = load_app_state::<Doc>(&dir.path().join("none.json"), Source::Config);
    assert_eq!(loaded.value, Doc::default());
    assert!(loaded.notice.is_none());
    assert!(loaded.writable);
}

#[test]
fn defaults_saved_then_loaded_round_trip() {
    // A missing file → defaults → save → load must not be reported as unsupported.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    save_versioned(&path, &load_app_state::<Doc>(&path, Source::Config).value).unwrap();
    let again = load_app_state::<Doc>(&path, Source::Config);
    assert!(again.notice.is_none(), "{:?}", again.notice);
}

#[test]
fn saving_a_wrong_version_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    assert!(save_versioned(
        &path,
        &Doc {
            version: 0,
            name: "x".into()
        }
    )
    .is_err());
    assert!(!path.exists());
}

#[test]
fn valid_file_round_trips_and_ignores_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":1,"name":"x","future":true}"#).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    assert_eq!(
        loaded.value,
        Doc {
            version: 1,
            name: "x".into()
        }
    );
    assert!(loaded.notice.is_none());
    save_versioned(&path, &loaded.value).unwrap();
    assert_eq!(
        load_app_state::<Doc>(&path, Source::Config).value,
        loaded.value
    );
}

#[test]
fn unusable_files_are_preserved_and_defaults_used_with_notice() {
    let cases: &[(&str, &str)] = &[
        ("{ not json", "not valid JSON"),
        (r#"{"name":"x"}"#, "no version"),
        (r#"{"version":2,"name":"x"}"#, "unsupported version 2"),
        (
            r#"{"version":2,"name":{"changed":"schema"}}"#,
            "unsupported version 2",
        ),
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
        // Name format: d.json.corrupt-<unix-ms>-<8 hex>
        let suffix = kept[0].trim_start_matches("d.json.corrupt-");
        let (ms, rand) = suffix.split_once('-').unwrap();
        assert!(
            ms.chars().all(|c| c.is_ascii_digit()) && rand.len() == 8,
            "{}",
            kept[0]
        );
        assert_eq!(
            fs::read_to_string(dir.path().join(&kept[0])).unwrap(),
            *content
        );
    }
}

#[test]
fn unreadable_file_is_preserved_not_overwritten() {
    // F-T-M1-01-01: a file that cannot be read must never be replaced by defaults on the next save.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":1,"name":"precious"}"#).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    assert!(loaded
        .notice
        .as_deref()
        .unwrap()
        .contains("could not be read"));
    assert!(loaded.writable, "moved aside, so saving is safe");
    let kept = corrupt_files(dir.path());
    assert_eq!(kept.len(), 1);
    fs::set_permissions(dir.path().join(&kept[0]), fs::Permissions::from_mode(0o600)).unwrap();
    assert!(fs::read_to_string(dir.path().join(&kept[0]))
        .unwrap()
        .contains("precious"));
}

#[test]
fn file_that_cannot_be_moved_aside_is_marked_not_writable() {
    // F-T-M1-01-02: corrupt file in a read-only directory stays where it is, and callers are told not to write.
    let dir = tempfile::tempdir().unwrap();
    let sub = dir.path().join("ro");
    fs::create_dir(&sub).unwrap();
    let path = sub.join("d.json");
    fs::write(&path, "{ corrupt").unwrap();
    fs::set_permissions(&sub, fs::Permissions::from_mode(0o555)).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    fs::set_permissions(&sub, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(!loaded.writable);
    assert!(loaded
        .notice
        .as_deref()
        .unwrap()
        .contains("will not be overwritten"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ corrupt");
}

// ---- user files: load_user_json (never renamed) ----

#[test]
fn invalid_user_file_is_left_in_place_with_a_notice() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    fs::write(&path, "{ my half-edited settings").unwrap();
    let loaded = load_user_json::<serde_json::Value>(&path, Source::Config);
    assert_eq!(loaded.value, serde_json::Value::Null);
    let notice = loaded.notice.unwrap();
    assert!(
        notice.contains("settings.json") && notice.contains("is invalid"),
        "{notice}"
    );
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{ my half-edited settings"
    );
    assert_eq!(names(dir.path()), vec!["settings.json"]);
}

#[test]
fn missing_user_file_gives_defaults_without_notice() {
    let dir = tempfile::tempdir().unwrap();
    let loaded =
        load_user_json::<serde_json::Value>(&dir.path().join("settings.json"), Source::Config);
    assert!(loaded.notice.is_none());
}

// ---- bounded, type-checked reads (untrusted project files; review F-T-M1-02-01) ----

#[test]
fn reads_refuse_fifos_without_blocking() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("project.json");
    let status = std::process::Command::new("mkfifo")
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    // Would block forever if opened for reading without O_NONBLOCK.
    let err = read_json_file(&path, Source::Project).unwrap_err();
    assert!(err.to_string().contains("not a regular file"), "{err}");
    let loaded = load_user_json::<serde_json::Value>(&path, Source::Config);
    assert!(loaded.notice.unwrap().contains("not a regular file"));
}

#[test]
fn reads_refuse_devices_even_when_symlinks_are_followed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    symlink("/dev/zero", &path).unwrap();
    let err = read_json_file(&path, Source::Config).unwrap_err();
    assert!(err.to_string().contains("not a regular file"), "{err}");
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

    // App state behind a symlink in a project: the link (not its target) is moved aside, defaults are used.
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
fn reads_refuse_files_over_the_size_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big.json");
    let f = fs::File::create(&path).unwrap();
    f.set_len(MAX_JSON_BYTES + 1).unwrap();
    let err = read_json_file(&path, Source::Config).unwrap_err();
    assert!(err.to_string().contains("larger than"), "{err}");
    fs::File::create(&path)
        .unwrap()
        .set_len(MAX_JSON_BYTES)
        .unwrap();
    assert_eq!(
        read_json_file(&path, Source::Config).unwrap().len() as u64,
        MAX_JSON_BYTES
    );
}

#[test]
fn rejected_but_parseable_app_state_is_offered_for_salvage() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.json");
    fs::write(&path, r#"{"version":2,"keep":"me"}"#).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    assert_eq!(loaded.salvage.unwrap()["keep"], "me");
    fs::write(&path, "{ broken").unwrap();
    assert!(load_app_state::<Doc>(&path, Source::Config)
        .salvage
        .is_none());
}
